use rocket::{serde::json::Json, State};
use syrnike_database::{
    util::{permissions::DatabasePermissionQuery, reference::Reference},
    Channel, Database, Message, MessageFilter, MessageQuery, MessageTimePeriod, User,
};
use syrnike_models::v0;
use syrnike_permissions::{calculate_channel_permissions, ChannelPermission, PermissionQuery};
use syrnike_result::{create_error, Result};
use validator::Validate;

/// Default number of messages returned when no limit is given.
const DEFAULT_LIMIT: i64 = 25;

/// Whether the requesting user may read message history in the given channel.
///
/// This is deliberately the same check the per-channel search route performs,
/// with `ViewChannel` added so that hidden channels are never searched at all.
async fn can_search_channel(db: &Database, user: &User, channel: &Channel) -> bool {
    let mut query = DatabasePermissionQuery::new(db, user).channel(channel);
    let permissions = calculate_channel_permissions(&mut query).await;

    permissions.has_channel_permission(ChannelPermission::ViewChannel)
        && permissions.has_channel_permission(ChannelPermission::ReadMessageHistory)
}

/// # Search for Messages in a Server
///
/// Search messages across every channel of the server the requesting user is
/// allowed to read. Channels the user cannot view, or cannot read history in,
/// are never searched, so this replaces fanning out one request per channel.
#[openapi(tag = "Messaging")]
#[post("/<target>/search", data = "<options>")]
pub async fn search(
    db: &State<Database>,
    user: User,
    target: Reference<'_>,
    options: Json<v0::DataServerMessageSearch>,
) -> Result<Json<v0::BulkMessageResponse>> {
    if user.bot.is_some() {
        return Err(create_error!(IsBot));
    }

    let options = options.into_inner();
    options.validate().map_err(|error| {
        create_error!(FailedValidation {
            error: error.to_string()
        })
    })?;

    // Without any predicate this would read the whole server, so require one.
    if options.query.is_none()
        && options.author.is_none()
        && options.has_attachment.is_none()
        && options.has_link.is_none()
    {
        return Err(create_error!(InvalidOperation));
    }

    let server = target.as_server(db).await?;

    // Only members may search a server; anything else must not learn it exists.
    let mut membership_query = DatabasePermissionQuery::new(db, &user).server(&server);
    if !membership_query.are_we_a_member().await {
        return Err(create_error!(NotFound));
    }
    drop(membership_query);

    let channel_ids = match options.channel.as_deref() {
        Some(channel) => {
            if !server.channels.iter().any(|id| id == channel) {
                return Err(create_error!(NotFound));
            }

            vec![channel.to_string()]
        }
        None => server.channels.clone(),
    };

    let channels = db.fetch_channels(&channel_ids).await?;

    let mut searchable = Vec::with_capacity(channels.len());
    for channel in &channels {
        if can_search_channel(db, &user, channel).await {
            searchable.push(channel.id().to_string());
        }
    }

    // An explicitly requested channel must be readable, otherwise the caller
    // would silently receive an empty page for a channel they cannot access.
    if let Some(channel) = options.channel.as_deref() {
        if !searchable.iter().any(|id| id == channel) {
            return Err(create_error!(MissingPermission {
                permission: ChannelPermission::ReadMessageHistory.to_string()
            }));
        }
    }

    let v0::DataServerMessageSearch {
        query,
        channel: _,
        author,
        has_attachment,
        has_link,
        limit,
        before,
        after,
        sort,
        include_users,
    } = options;

    Message::fetch_with_users(
        db,
        MessageQuery {
            filter: MessageFilter {
                channels: Some(searchable),
                author,
                query,
                has_attachment,
                has_link,
                ..Default::default()
            },
            time_period: MessageTimePeriod::Absolute {
                before,
                after,
                sort: Some(sort),
            },
            limit: Some(limit.unwrap_or(DEFAULT_LIMIT)),
        },
        &user,
        include_users,
        Some(&server.id),
    )
    .await
    .map(Json)
}
