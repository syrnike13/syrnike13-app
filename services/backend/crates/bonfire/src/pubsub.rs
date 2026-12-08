//! Process-wide Redis PubSub fan-out.
//!
//! Every gateway connection used to open its own Fred subscriber client, so N
//! connected users cost N Redis connections. This module keeps a single
//! subscriber per process and multiplexes its topics onto per-connection
//! queues, which is reference counted so a topic is subscribed on Redis only
//! while at least one connection needs it.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use async_std::sync::Mutex;
use fred::{
    clients::SubscriberClient,
    error::RedisErrorKind,
    interfaces::{ClientLike, EventInterface, PubsubInterface},
    types::{Message, ReconnectPolicy, RedisConfig},
};
use once_cell::sync::{Lazy, OnceCell};
use redis_kiss::REDIS_URI;
use syrnike_config::report_internal_error;
use tokio::sync::broadcast::error::RecvError;

/// Events queued for a connection that has not read them yet. A connection this
/// far behind is disconnected, as Fred would do once its own buffer lags.
pub const EVENT_QUEUE_CAPACITY: usize = 4096;

static NEXT_CONNECTION_ID: AtomicU64 = AtomicU64::new(1);
static MULTIPLEXER: OnceCell<Arc<EventMultiplexer>> = OnceCell::new();
static INIT_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[derive(Default)]
struct Inner {
    /// Queue sender for every connection that is still attached. Dropping the
    /// last sender closes the queue, which is how a connection is told to stop.
    connections: HashMap<u64, async_channel::Sender<Message>>,
    /// Connections currently subscribed to each Redis topic.
    topics: HashMap<String, Vec<u64>>,
    /// Set once the shared subscriber is gone; every connection is dropped.
    dead: bool,
}

/// A queue of events for one gateway connection.
pub struct Connection {
    pub id: u64,
    pub messages: async_channel::Receiver<Message>,
}

pub struct EventMultiplexer {
    subscriber: SubscriberClient,
    inner: Arc<Mutex<Inner>>,
}

/// The process-wide multiplexer, connecting on first use.
pub async fn global() -> Option<Arc<EventMultiplexer>> {
    if let Some(existing) = MULTIPLEXER.get() {
        return Some(existing.clone());
    }

    let _init = INIT_LOCK.lock().await;

    if let Some(existing) = MULTIPLEXER.get() {
        return Some(existing.clone());
    }

    let multiplexer = Arc::new(EventMultiplexer::build().await?);
    let _ = MULTIPLEXER.set(multiplexer);

    MULTIPLEXER.get().cloned()
}

impl EventMultiplexer {
    async fn build() -> Option<Self> {
        let config = syrnike_config::config().await;
        let url = config
            .database
            .redis_pubsub
            .unwrap_or_else(|| REDIS_URI.to_string());

        let redis_config = RedisConfig::from_url(&url).unwrap();
        let mut builder = fred::types::Builder::from_config(redis_config);
        builder.set_policy(ReconnectPolicy::new_exponential(8, 100, 30_000, 2));
        let subscriber = report_internal_error!(builder.build_subscriber_client()).ok()?;

        if report_internal_error!(subscriber.init().await).is_err() {
            return None;
        }

        // Let Fred automatically re-subscribe to tracked channels on reconnect.
        subscriber.manage_subscriptions();

        let inner = Arc::new(Mutex::new(Inner::default()));

        let error_inner = inner.clone();
        subscriber.on_error(move |err| {
            warn!("Shared Redis subscriber error: {err:?}");

            if let RedisErrorKind::Canceled = err.kind() {
                let inner = error_inner.clone();
                async_std::task::spawn(async move { shutdown(&inner).await });
            }

            // Transient errors (IO, timeout) are handled by the reconnect policy.
            Ok(())
        });

        spawn_dispatcher(subscriber.clone(), inner.clone());

        info!("Shared Redis PubSub multiplexer ready");

        Some(Self { subscriber, inner })
    }

    /// Attach a new connection and return its event queue.
    pub async fn attach(&self) -> Connection {
        let id = NEXT_CONNECTION_ID.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = async_channel::bounded(EVENT_QUEUE_CAPACITY);

        {
            let mut guard = self.inner.lock().await;
            if guard.dead {
                drop(sender);
            } else {
                guard.connections.insert(id, sender);
            }
        }

        Connection {
            id,
            messages: receiver,
        }
    }

    /// Subscribe a connection to a topic, subscribing on Redis when it is the
    /// first connection that needs it.
    pub async fn subscribe(&self, connection: u64, topic: &str) -> bool {
        let mut guard = self.inner.lock().await;
        if guard.dead || !guard.connections.contains_key(&connection) {
            return false;
        }

        let first = {
            let entry = guard.topics.entry(topic.to_string()).or_default();
            if entry.contains(&connection) {
                return true;
            }

            let first = entry.is_empty();
            entry.push(connection);
            first
        };

        if first && report_internal_error!(self.subscriber.subscribe(topic).await).is_err() {
            guard.topics.remove(topic);
            return false;
        }

        true
    }

    /// Unsubscribe a connection from a topic, unsubscribing on Redis once the
    /// last connection has left.
    pub async fn unsubscribe(&self, connection: u64, topic: &str) -> bool {
        let mut guard = self.inner.lock().await;

        let emptied = match guard.topics.get_mut(topic) {
            Some(entry) => {
                entry.retain(|id| *id != connection);
                entry.is_empty()
            }
            None => return true,
        };

        if !emptied {
            return true;
        }

        guard.topics.remove(topic);
        report_internal_error!(self.subscriber.unsubscribe(topic).await).is_ok()
    }

    /// Detach a connection and release every topic it held.
    pub async fn disconnect(&self, connection: u64) {
        detach(&self.subscriber, &self.inner, connection).await;
    }
}

/// Remove a connection and return the topics it was the last subscriber of.
async fn detach(subscriber: &SubscriberClient, inner: &Mutex<Inner>, connection: u64) {
    let emptied = {
        let mut guard = inner.lock().await;
        guard.connections.remove(&connection);

        let mut emptied = Vec::new();
        for (topic, ids) in guard.topics.iter_mut() {
            ids.retain(|id| *id != connection);

            if ids.is_empty() {
                emptied.push(topic.clone());
            }
        }

        for topic in &emptied {
            guard.topics.remove(topic);
        }

        emptied
    };

    for topic in emptied {
        if report_internal_error!(subscriber.unsubscribe(&topic).await).is_err() {
            warn!("Failed to unsubscribe shared subscriber from {topic}");
        }
    }
}

/// Drop every connection queue, which tells all listeners to stop.
async fn shutdown(inner: &Mutex<Inner>) {
    let mut guard = inner.lock().await;
    guard.dead = true;
    guard.topics.clear();
    guard.connections.clear();
}

fn spawn_dispatcher(subscriber: SubscriberClient, inner: Arc<Mutex<Inner>>) {
    let mut messages = subscriber.message_rx();

    async_std::task::spawn(async move {
        loop {
            let message = match messages.recv().await {
                Ok(message) => message,
                Err(RecvError::Lagged(missed)) => {
                    warn!("Shared Redis subscriber lagged {missed} events");
                    continue;
                }
                Err(RecvError::Closed) => break,
            };

            dispatch(&subscriber, &inner, message).await;
        }

        warn!("Shared Redis subscriber stopped; dropping every connection");
        shutdown(&inner).await;
    });
}

async fn dispatch(subscriber: &SubscriberClient, inner: &Mutex<Inner>, message: Message) {
    let channel = message.channel.to_string();
    let mut dropped: Vec<u64> = Vec::new();

    // The Redis unsubscribe is issued while the lock is held so a connection
    // subscribing to the same topic in between cannot be left without events.
    {
        let mut guard = inner.lock().await;
        if guard.dead {
            return;
        }

        let Some(subscribers) = guard.topics.get(&channel).cloned() else {
            return;
        };

        let mut live = Vec::with_capacity(subscribers.len());

        for id in subscribers {
            match guard.connections.get(&id) {
                Some(sender) => match sender.try_send(message.clone()) {
                    Ok(()) => live.push(id),
                    Err(async_channel::TrySendError::Closed(_)) => dropped.push(id),
                    Err(async_channel::TrySendError::Full(_)) => {
                        warn!(
                            "Connection {id} fell {EVENT_QUEUE_CAPACITY} events behind, disconnecting."
                        );
                        dropped.push(id);
                    }
                },
                None => dropped.push(id),
            }
        }

        if live.is_empty() {
            guard.topics.remove(&channel);

            if report_internal_error!(subscriber.unsubscribe(&channel).await).is_err() {
                warn!("Failed to unsubscribe shared subscriber from {channel}");
            }
        } else {
            guard.topics.insert(channel.clone(), live);
        }
    }

    for id in dropped {
        detach(subscriber, inner, id).await;
    }
}
