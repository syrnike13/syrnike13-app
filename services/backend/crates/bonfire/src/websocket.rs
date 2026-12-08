use std::{
    collections::HashSet,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};

use async_tungstenite::WebSocketStream;
use authifier::AuthifierEvent;
use fred::types::Message;
use futures::{
    channel::oneshot,
    join, pin_mut, select,
    stream::{SplitSink, SplitStream},
    FutureExt, SinkExt, StreamExt, TryStreamExt,
};
use redis_kiss::{get_connection, AsyncCommands, PayloadType, REDIS_PAYLOAD_TYPE};
use syrnike_config::report_internal_error;
use syrnike_database::{
    events::{
        client::{EventV1, GatewayErrorRequest, GatewayErrorScope, GatewayRequestKind},
        server::ClientMessage,
    },
    iso8601_timestamp::Timestamp,
    Database, User, UserHint, AMQP,
};
use syrnike_presence::{
    create_session, delete_session, has_recent_activity, touch_session, PresenceClientKind,
    SYSTEM_IDLE_AFTER_MS, SYSTEM_IDLE_CHECK_INTERVAL_MS,
};

use async_std::{
    net::TcpStream,
    sync::{Mutex, RwLock},
};
use sentry::Level;
use syrnike_result::create_error;

use crate::config::{ProtocolConfiguration, WebsocketHandshakeCallback};
use crate::pubsub;
use crate::events::state::{State, SubscriptionStateChange};
use syrnike_models::v0;

type WsReader = SplitStream<WebSocketStream<TcpStream>>;
pub(crate) type WsWriter =
    SplitSink<WebSocketStream<TcpStream>, async_tungstenite::tungstenite::Message>;

/// Start a new WebSocket client worker given access to the database,
/// the relevant TCP stream and the remote address of the client.
pub async fn client(db: &'static Database, amqp: AMQP, stream: TcpStream, addr: SocketAddr) {
    // Upgrade the TCP connection to a WebSocket connection.
    // In this process, we also parse any additional parameters given.
    // e.g. wss://example.com?format=json&version=1
    let (sender, receiver) = oneshot::channel();
    let Ok(ws) = async_tungstenite::accept_hdr_async_with_config(
        stream,
        WebsocketHandshakeCallback::from(sender),
        None,
    )
    .await
    else {
        return;
    };

    // Verify we've received a valid config, otherwise we should just drop the connection.
    let Ok(mut config) = receiver.await else {
        return;
    };

    info!(
        "User {addr:?} provided protocol configuration (version = {}, format = {:?})",
        config.get_protocol_version(),
        config.get_protocol_format()
    );

    // Split the socket for simultaneously read and write.
    let (mut write, mut read) = ws.split();

    // If the user has not provided authentication, request information.
    if config.get_session_token().is_none() {
        // An unauthenticated socket must not be able to flood us before it has
        // proven anything, so this loop is bounded as well.
        let mut attempts = 0usize;
        while let Ok(Some(message)) = read.try_next().await {
            attempts += 1;
            if attempts > PRE_AUTH_FRAME_LIMIT {
                warn!("User {addr:?} exceeded the pre-authentication frame limit, disconnecting.");
                return;
            }

            if let Ok(ClientMessage::Authenticate { token }) = config.decode(&message) {
                config.set_session_token(token);
                break;
            }
        }
    }

    // Try to authenticate the user.
    let Some(token) = config.get_session_token().as_ref() else {
        write
            .send(config.encode(&EventV1::Error {
                data: create_error!(InvalidSession),
                fatal: true,
                scope: GatewayErrorScope::Session,
                request: None,
            }))
            .await
            .ok();
        return;
    };

    let (user, session_id) = match User::from_token(db, token, UserHint::Any).await {
        Ok(user) => user,
        Err(err) => {
            write
                .send(config.encode(&EventV1::Error {
                    data: err,
                    fatal: true,
                    scope: GatewayErrorScope::Session,
                    request: None,
                }))
                .await
                .ok();
            return;
        }
    };

    info!("User {addr:?} authenticated as @{}", user.username);

    db.update_session_last_seen(&session_id, Timestamp::now_utc())
        .await
        .ok();

    // Create local state.
    let mut state = State::from(user, session_id);
    let user_id = state.cache.user_id.clone();
    let client_kind = config.get_client_kind();

    // Notify socket we have authenticated.
    if report_internal_error!(write.send(config.encode(&EventV1::Authenticated)).await).is_err() {
        return;
    }

    // Create presence session before Ready so system presence changes are reflected in the payload.
    let (first_session, presence_session_id) = create_session(&user_id, 0, client_kind).await;

    {
        let mut ready_user = state.clone_user();
        if let Ok(true) = ready_user
            .apply_system_activity_presence(db, client_kind)
            .await
        {
            state.cache.users.insert(user_id.clone(), ready_user);
        }
    }

    // Download required data to local cache and send Ready payload.
    let ready_payload = match report_internal_error!(
        state
            .generate_ready_payload(db, config.get_ready_payload_fields())
            .await
    ) {
        Ok(ready_payload) => ready_payload,
        Err(_) => {
            delete_session(&user_id, presence_session_id).await;
            return;
        }
    };

    // Subscribe before sending Ready so events published while a large Ready
    // payload is in flight are queued instead of lost.
    let Some(subscription) = subscribe_events(&mut state, addr).await else {
        delete_session(&user_id, presence_session_id).await;
        return;
    };

    if report_internal_error!(write.send(config.encode(&ready_payload)).await).is_err() {
        subscription.quit().await;
        delete_session(&user_id, presence_session_id).await;
        return;
    }

    let slowmodes = fetch_user_slowmodes(&user_id).await.unwrap_or_default();
    if !slowmodes.is_empty() {
        let event = EventV1::UserSlowmodes { slowmodes };
        if report_internal_error!(write.send(config.encode(&event)).await).is_err() {
            subscription.quit().await;
            delete_session(&user_id, presence_session_id).await;
            return;
        }
    }

    // If this was the first session, notify other users that we just went online.
    if first_session {
        state.broadcast_presence_change(true).await;
    }

    {
        // Setup channels and mutexes
        let write = Mutex::new(write);
        let subscribed = state.subscribed.clone();
        let active_servers = state.active_servers.clone();
        let worker_user = state.clone_user();
        let (topic_signal_s, topic_signal_r) = async_channel::unbounded();

        // TODO: this needs to be rewritten
        // Create channels through which the tasks can signal to each other they need to clean up
        let (kill_signal_1_s, kill_signal_1_r) = async_channel::bounded(1);
        let (kill_signal_2_s, kill_signal_2_r) = async_channel::bounded(1);

        // Create a PubSub connection to poll on.
        let listener = listener_with_kill_signal(
            db,
            &mut state,
            subscription,
            addr,
            &config,
            topic_signal_r,
            kill_signal_1_r,
            &write,
            kill_signal_2_s,
        );

        // Read from WebSocket stream.
        let worker = worker_with_kill_signal(
            db,
            worker_user,
            addr,
            subscribed,
            active_servers,
            user_id.clone(),
            presence_session_id,
            client_kind,
            &config,
            topic_signal_s,
            kill_signal_2_r,
            read,
            &write,
            kill_signal_1_s,
            &amqp,
        );

        join!(listener, worker);
    }
    // Clean up presence session.
    let last_session = delete_session(&user_id, presence_session_id).await;

    // If this was the last session, notify other users that we just went offline.
    if last_session {
        state.broadcast_presence_change(false).await;
    }
}

/// Frames an unauthenticated socket may send before it is dropped.
const PRE_AUTH_FRAME_LIMIT: usize = 32;

/// Frames accepted per sliding window from one authenticated connection.
const INBOUND_FRAME_LIMIT: u32 = 60;
/// Length of the sliding window.
const INBOUND_WINDOW: Duration = Duration::from_secs(10);
/// Frames dropped over the limit before the connection is closed outright.
const INBOUND_DROP_LIMIT: u32 = 120;

/// What to do with an inbound frame.
enum InboundDecision {
    Allow,
    Drop,
    Close,
}

/// Sliding-window limiter for inbound WebSocket frames.
///
/// A gateway socket is cheap to open and expensive to flood, so a connection
/// that keeps sending past the window is disconnected instead of being served.
struct InboundRateLimiter {
    window_start: Instant,
    frames: u32,
    dropped: u32,
}

impl InboundRateLimiter {
    fn new() -> Self {
        Self {
            window_start: Instant::now(),
            frames: 0,
            dropped: 0,
        }
    }

    fn record(&mut self) -> InboundDecision {
        let now = Instant::now();

        if now.duration_since(self.window_start) >= INBOUND_WINDOW {
            self.window_start = now;
            self.frames = 0;
            self.dropped = 0;
        }

        self.frames += 1;

        if self.frames <= INBOUND_FRAME_LIMIT {
            return InboundDecision::Allow;
        }

        self.dropped += 1;

        if self.dropped > INBOUND_DROP_LIMIT {
            InboundDecision::Close
        } else {
            InboundDecision::Drop
        }
    }
}

/// This connection's view of the process-wide Redis PubSub multiplexer.
struct EventSubscription {
    connection: u64,
    messages: async_channel::Receiver<Message>,
    /// Topics this connection currently holds on the shared subscriber.
    topics: HashSet<String>,
}

impl EventSubscription {
    async fn quit(self) {
        if let Some(multiplexer) = pubsub::global().await {
            multiplexer.disconnect(self.connection).await;
        }
    }
}

/// Attach the client to the shared Redis PubSub multiplexer and subscribe it
/// to its current topics.
async fn subscribe_events(state: &mut State, addr: SocketAddr) -> Option<EventSubscription> {
    let multiplexer = pubsub::global().await?;
    let connection = multiplexer.attach().await;

    let mut subscription = EventSubscription {
        connection: connection.id,
        messages: connection.messages,
        topics: HashSet::new(),
    };

    // Subscribe before Ready is written so events published while a large
    // Ready payload is in flight are queued instead of lost.
    if !apply_subscription_changes(state, &mut subscription, addr).await {
        subscription.quit().await;
        return None;
    }

    Some(subscription)
}

/// Flush queued subscription changes to the shared multiplexer.
///
/// Only this connection's topics are touched; a reset no longer clears the
/// subscriptions of every other client on the shared subscriber.
async fn apply_subscription_changes(
    state: &mut State,
    subscription: &mut EventSubscription,
    addr: SocketAddr,
) -> bool {
    let Some(multiplexer) = pubsub::global().await else {
        return false;
    };

    match state.apply_state().await {
        SubscriptionStateChange::Reset => {
            let subscribed = state.subscribed.read().await.clone();

            for id in subscription.topics.difference(&subscribed) {
                if !multiplexer.unsubscribe(subscription.connection, id).await {
                    return false;
                }
            }

            for id in subscribed.difference(&subscription.topics) {
                if !multiplexer.subscribe(subscription.connection, id).await {
                    return false;
                }
            }

            subscription.topics = subscribed;

            #[cfg(debug_assertions)]
            info!("{addr:?} has reset their subscriptions");
        }
        SubscriptionStateChange::Change { add, remove } => {
            for id in remove {
                #[cfg(debug_assertions)]
                info!("{addr:?} unsubscribing from {id}");

                if !multiplexer.unsubscribe(subscription.connection, &id).await {
                    return false;
                }

                subscription.topics.remove(&id);
            }

            for id in add {
                #[cfg(debug_assertions)]
                info!("{addr:?} subscribing to {id}");

                if !multiplexer.subscribe(subscription.connection, &id).await {
                    return false;
                }

                subscription.topics.insert(id);
            }
        }
        SubscriptionStateChange::None => {}
    }

    true
}

#[allow(clippy::too_many_arguments)]
async fn listener_with_kill_signal(
    db: &'static Database,
    state: &mut State,
    mut subscription: EventSubscription,
    addr: SocketAddr,
    config: &ProtocolConfiguration,
    topic_signal_r: async_channel::Receiver<()>,
    kill_signal_r: async_channel::Receiver<()>,
    write: &Mutex<WsWriter>,
    kill_signal_s: async_channel::Sender<()>,
) {
    listener(
        db,
        state,
        &mut subscription,
        addr,
        config,
        topic_signal_r,
        kill_signal_r,
        write,
    )
    .await;
    subscription.quit().await;
    kill_signal_s.send(()).await.ok();
}

#[allow(clippy::too_many_arguments)]
async fn listener(
    db: &'static Database,
    state: &mut State,
    subscription: &mut EventSubscription,
    addr: SocketAddr,
    config: &ProtocolConfiguration,
    topic_signal_r: async_channel::Receiver<()>,
    kill_signal_r: async_channel::Receiver<()>,
    write: &Mutex<WsWriter>,
) {
    // During shutdown the client is first asked to reconnect, then closed once
    // it had time to move to another gateway process.
    let drain = crate::drain::register();
    let mut reconnect_at: Option<Instant> = None;
    let mut close_at: Option<Instant> = None;

    'out: loop {
        // Check for state changes for subscriptions.
        if !apply_subscription_changes(state, subscription, addr).await {
            break 'out;
        }

        let t1 = subscription.messages.recv().fuse();
        let t2 = topic_signal_r.recv().fuse();
        let t3 = kill_signal_r.recv().fuse();
        let draining = reconnect_at.is_some() || close_at.is_some();
        let t5 = async {
            if draining {
                futures::future::pending().await
            } else {
                drain.reconnect_requested().await
            }
        }
        .fuse();
        let deadline = reconnect_at.or(close_at);
        let t6 = async move {
            match deadline {
                Some(at) => {
                    async_std::task::sleep(at.saturating_duration_since(Instant::now())).await
                }
                None => futures::future::pending().await,
            }
        }
        .fuse();

        pin_mut!(t1, t2, t3, t5, t6);

        select! {
            delay = t5 => {
                reconnect_at = Some(Instant::now() + delay);
            },
            _ = t6 => {
                if reconnect_at.take().is_none() {
                    break 'out;
                }

                let result = write.lock().await.send(config.encode(&EventV1::Reconnect)).await;
                if result.is_err() {
                    break 'out;
                }
                close_at = Some(Instant::now() + crate::drain::CLOSE_AFTER_RECONNECT);
            },
            _ = t3 => {
                break 'out;
            },
            _ = t2 => {},
            message = t1 => {
                // Handle incoming events.
                // The queue closes once the Redis subscriber stops.
                let Ok(message) = message else {
                    break 'out;
                };

                let event = match *REDIS_PAYLOAD_TYPE {
                    PayloadType::Json => message
                        .value
                        .as_str()
                        .and_then(|s| report_internal_error!(serde_json::from_str::<EventV1>(s.as_ref())).ok()),
                    PayloadType::Msgpack => message
                        .value
                        .as_bytes()
                        .and_then(|b| report_internal_error!(rmp_serde::from_slice::<EventV1>(b)).ok()),
                    PayloadType::Bincode => message
                        .value
                        .as_bytes()
                        .and_then(|b| report_internal_error!(bincode::deserialize::<EventV1>(b)).ok()),
                };

                let Some(mut event) = event else {
                    let err = format!(
                        "Failed to deserialise event for {}: `{:?}`",
                        message.channel,
                        message
                            .value
                    );

                    error!("{}", err);
                    sentry::capture_message(&err, Level::Error);
                    break 'out;
                };

                if let EventV1::Auth(auth) = &event {
                    if let AuthifierEvent::DeleteSession { session_id, .. } = auth {
                        if &state.session_id == session_id {
                            event = EventV1::Logout;
                        }
                    } else if let AuthifierEvent::DeleteAllSessions {
                        exclude_session_id, ..
                    } = auth
                    {
                        if let Some(excluded) = exclude_session_id {
                            if &state.session_id != excluded {
                                event = EventV1::Logout;
                            }
                        } else {
                            event = EventV1::Logout;
                        }
                    }
                } else {
                    let should_send = state.handle_incoming_event_v1(db, &mut event).await;
                    if !should_send {
                        continue;
                    }
                }

                let result = write.lock().await.send(config.encode(&event)).await;
                if let Err(e) = result {
                    use async_tungstenite::tungstenite::Error;
                    if !matches!(e, Error::AlreadyClosed | Error::ConnectionClosed) {
                        let err = format!("Error while sending an event to {addr:?}: {e:?}");
                        warn!("{}", err);
                        sentry::capture_message(&err, Level::Warning);
                    }

                    break 'out;
                }

                if let EventV1::Logout = event {
                    info!("User {addr:?} received log out event!");
                    break 'out;
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn worker_with_kill_signal(
    db: &'static Database,
    user: User,
    addr: SocketAddr,
    subscribed: Arc<RwLock<HashSet<String>>>,
    active_servers: Arc<Mutex<lru_time_cache::LruCache<String, ()>>>,
    user_id: String,
    presence_session_id: u32,
    client_kind: PresenceClientKind,
    config: &ProtocolConfiguration,
    topic_signal_s: async_channel::Sender<()>,
    kill_signal_r: async_channel::Receiver<()>,
    read: WsReader,
    write: &Mutex<WsWriter>,
    kill_signal_s: async_channel::Sender<()>,
    amqp: &AMQP,
) {
    worker(
        db,
        user,
        addr,
        subscribed,
        active_servers,
        user_id,
        presence_session_id,
        client_kind,
        config,
        topic_signal_s,
        kill_signal_r,
        read,
        write,
        amqp,
    )
    .await;
    kill_signal_s.send(()).await.ok();
}

#[allow(clippy::too_many_arguments)]
async fn worker(
    db: &'static Database,
    user: User,
    addr: SocketAddr,
    subscribed: Arc<RwLock<HashSet<String>>>,
    active_servers: Arc<Mutex<lru_time_cache::LruCache<String, ()>>>,
    user_id: String,
    presence_session_id: u32,
    client_kind: PresenceClientKind,
    config: &ProtocolConfiguration,
    topic_signal_s: async_channel::Sender<()>,
    kill_signal_r: async_channel::Receiver<()>,
    mut read: WsReader,
    write: &Mutex<WsWriter>,
    amqp: &AMQP,
) {
    let syrnike_config = syrnike_config::config().await;
    let mut activity_limits = crate::activities::ActivityRateLimits::default();
    let idle_check_interval = Duration::from_millis(SYSTEM_IDLE_CHECK_INTERVAL_MS);
    let mut next_idle_check = Instant::now() + idle_check_interval;
    let mut inbound = InboundRateLimiter::new();

    loop {
        if Instant::now() >= next_idle_check {
            apply_system_idle_presence_if_needed(db, &user_id).await;
            next_idle_check = Instant::now() + idle_check_interval;
        }

        let t1 = read.try_next().fuse();
        let t2 = kill_signal_r.recv().fuse();
        let t3 = async_std::task::sleep(next_idle_check.saturating_duration_since(Instant::now()))
            .fuse();

        pin_mut!(t1, t2, t3);

        select! {
            _ = t2 => {
                return;
            },
            _ = t3 => {
                apply_system_idle_presence_if_needed(db, &user_id).await;
                next_idle_check = Instant::now() + idle_check_interval;
            },
            result = t1 => {
                let msg = match result {
                    Ok(Some(msg)) => msg,
                    Ok(None) => {
                        warn!("Received a None message!");
                        sentry::capture_message("Received a None message!", Level::Warning);
                        return;
                    }
                    Err(e) => {
                        use async_tungstenite::tungstenite::Error;
                        if !matches!(e, Error::AlreadyClosed | Error::ConnectionClosed) {
                            let err = format!("Error while reading an event from {addr:?}: {e:?}");
                            warn!("{}", err);
                            sentry::capture_message(&err, Level::Warning);
                        }

                        return;
                    }
                };

                // A client flooding the socket is dropped rather than served:
                // every inbound frame costs a decode and potentially a publish.
                match inbound.record() {
                    InboundDecision::Allow => {}
                    InboundDecision::Drop => {
                        warn!("User {addr:?} exceeded the inbound frame rate limit, dropping frame.");
                        continue;
                    }
                    InboundDecision::Close => {
                        warn!("User {addr:?} kept exceeding the inbound frame rate limit, disconnecting.");
                        return;
                    }
                }

                let Ok(payload) = config.decode(&msg) else {
                    continue;
                };

                match payload {
                    ClientMessage::BeginTyping { channel } => {
                        if syrnike_config.disable_events_dont_use {
                            continue;
                        }

                        if !subscribed.read().await.contains(&channel) {
                            continue;
                        }

                        EventV1::ChannelStartTyping {
                            id: channel.clone(),
                            user: user_id.clone(),
                        }
                        .p(channel.clone())
                        .await;
                    }
                    ClientMessage::EndTyping { channel } => {
                        if syrnike_config.disable_events_dont_use {
                            continue;
                        }

                        if !subscribed.read().await.contains(&channel) {
                            continue;
                        }

                        EventV1::ChannelStopTyping {
                            id: channel.clone(),
                            user: user_id.clone(),
                        }
                        .p(channel.clone())
                        .await;
                    }
                    ClientMessage::UserActivity => {
                        touch_session(&user_id, presence_session_id, client_kind).await;
                        apply_system_activity_presence(db, &user_id, client_kind).await;
                    }
                    ClientMessage::Subscribe { server_id } => {
                        let mut servers = active_servers.lock().await;
                        let has_item = servers.contains_key(&server_id);
                        servers.insert(server_id, ());

                        if !has_item {
                            // Poke the listener to adjust subscriptions
                            topic_signal_s.send(()).await.ok();
                        }
                    }
                    ClientMessage::Ping { data, responded } => {
                        if responded.is_none() {
                            write
                                .lock()
                                .await
                                .send(config.encode(&EventV1::Pong { data }))
                                .await
                                .ok();
                        }
                    }
                    ClientMessage::VoiceStateUpdate {
                        nonce,
                        channel_id,
                        self_mute,
                        self_deaf,
                        node,
                        recipients,
                        suppress_call_notifications,
                        request,
                    } => {
                        let ack_channel_id = channel_id.clone();
                        let mut error_request = GatewayErrorRequest {
                            kind: GatewayRequestKind::VoiceStateUpdate,
                            nonce: nonce.clone(),
                            operation_id: request.operation_id().map(ToString::to_string),
                            channel_id: ack_channel_id.clone(),
                            authoritative_operation_id: None,
                            authoritative_channel_id: None,
                        };
                        match crate::voice::handle_voice_state_update(
                            db,
                            crate::voice_client::get(),
                            &amqp,
                            &user,
                            request,
                            channel_id,
                            self_mute,
                            self_deaf,
                            node,
                            recipients,
                            suppress_call_notifications.unwrap_or(false),
                        )
                        .await
                        {
                            Ok(Some(event)) => {
                                crate::voice::send_voice_server_update(write, config, event).await;
                                crate::voice::send_voice_state_ack(
                                    write,
                                    config,
                                    nonce,
                                    ack_channel_id,
                                    true,
                                )
                                .await;
                            }
                            Ok(None) => {
                                crate::voice::send_voice_state_ack(
                                    write,
                                    config,
                                    nonce,
                                    ack_channel_id,
                                    true,
                                )
                                .await;
                            }
                            Err(error) => {
                                if let Ok(Some((operation_id, channel_id))) =
                                    syrnike_database::voice::get_current_voice_authority(&user.id)
                                        .await
                                {
                                    error_request.authoritative_operation_id = Some(operation_id);
                                    error_request.authoritative_channel_id = Some(channel_id);
                                }
                                crate::voice::send_voice_error(
                                    write,
                                    config,
                                    error,
                                    error_request,
                                )
                                .await;
                                crate::voice::send_voice_state_ack(
                                    write,
                                    config,
                                    nonce,
                                    ack_channel_id,
                                    false,
                                )
                                .await;
                            }
                        }
                    }
                    ClientMessage::Activity {
                        request_id,
                        request,
                    } => {
                        let event = crate::activities::handle_request(
                            db,
                            &user,
                            &mut activity_limits,
                            request_id,
                            request,
                        )
                        .await;
                        write.lock().await.send(config.encode(&event)).await.ok();
                    }
                    ClientMessage::VoiceMediaStopped { source } => {
                        match syrnike_database::voice::clear_voice_media_track(&user.id, source)
                            .await
                        {
                            Ok(Some((channel_id, state))) => {
                                syrnike_database::voice::publish_voice_state_snapshot(
                                    &channel_id,
                                    &state,
                                )
                                .await;
                            }
                            Ok(None) => {}
                            Err(error) => {
                                warn!("Failed to clear stopped voice media: {error:?}");
                            }
                        }
                    }
                    ClientMessage::VoiceWatchUpdate { watching } => {
                        match syrnike_database::voice::update_watched_screens(&user.id, watching)
                            .await
                        {
                            Ok(Some((channel_id, state))) => {
                                syrnike_database::voice::publish_voice_state_snapshot(
                                    &channel_id,
                                    &state,
                                )
                                .await;
                            }
                            Ok(None) => {}
                            Err(error) => {
                                warn!("Failed to update watched screens: {error:?}");
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
}

async fn apply_system_activity_presence(
    db: &Database,
    user_id: &str,
    client_kind: PresenceClientKind,
) {
    if let Ok(mut user) = db.fetch_user(user_id).await {
        let _ = user.apply_system_activity_presence(db, client_kind).await;
    }
}

async fn apply_system_idle_presence_if_needed(db: &Database, user_id: &str) {
    if has_recent_activity(user_id, SYSTEM_IDLE_AFTER_MS).await {
        return;
    }

    if let Ok(mut user) = db.fetch_user(user_id).await {
        let _ = user.apply_system_idle_presence(db).await;
    }
}

async fn fetch_user_slowmodes(user_id: &str) -> Option<Vec<v0::ChannelSlowmode>> {
    let mut conn = get_connection().await.ok()?.into_inner();
    let idx_key = format!("slowmode_idx:{}", user_id);

    let channel_ids: Vec<String> = conn.smembers(&idx_key).await.unwrap_or_default();
    if channel_ids.is_empty() {
        return Some(vec![]);
    }

    // Bulk fetch all TTLs in one round trip
    let mut pipe = redis_kiss::redis::pipe();
    for channel_id in &channel_ids {
        pipe.ttl(format!("slowmode:{}:{}", user_id, channel_id));
    }
    let ttls: Vec<i64> = pipe.query_async(&mut conn).await.unwrap_or_default();

    // Partition into alive/expired in one pass
    let mut slowmodes = vec![];
    let mut expired = vec![];
    for (channel_id, ttl) in channel_ids.iter().zip(ttls.iter()) {
        if *ttl > 0 {
            slowmodes.push(v0::ChannelSlowmode {
                channel_id: channel_id.clone(),
                duration: *ttl as u64,
                retry_after: *ttl as u64,
            });
        } else {
            expired.push(channel_id.as_str());
        }
    }

    // Bulk remove all expired members in one SREM call
    if !expired.is_empty() {
        conn.srem::<_, _, ()>(&idx_key, expired).await.ok();
    }

    Some(slowmodes)
}
