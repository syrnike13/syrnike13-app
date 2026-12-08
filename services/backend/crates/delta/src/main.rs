#[macro_use]
extern crate rocket;
#[macro_use]
extern crate revolt_rocket_okapi;
#[macro_use]
extern crate serde_json;

pub mod routes;
pub mod util;

use rocket::{Build, Rocket};
use rocket_cors::{AllowedOrigins, CorsOptions};
use rocket_prometheus::PrometheusMetrics;
use std::net::Ipv4Addr;
use std::str::FromStr;
use syrnike_config::{config, Settings};
use syrnike_database::{events::client::EventV1, AMQP};
use syrnike_ratelimits::rocket as ratelimiter;

use async_std::channel::unbounded;
use authifier::AuthifierEvent;
use rocket::data::ToByteUnit;
use syrnike_database::voice::VoiceClient;

/// Loopback origins on any port.
///
/// The Electron build serves the web client from `http://127.0.0.1:<port>` or
/// `http://localhost:<port>` on a random port, and local development does the
/// same, so these must stay allowed while everything else is explicit.
const LOOPBACK_ORIGIN_REGEX: &str = r"^https?://(localhost|127.0.0.1|[::1])(:[0-9]+)?$";

/// Reduce a configured host URL to its origin (`scheme://host[:port]`).
///
/// `hosts.api` is a base URL with a path (`http://localhost/api`), which is
/// not a valid CORS origin; `rocket_cors` rejects it outright.
fn to_origin(value: &str) -> Option<String> {
    let value = value.trim().trim_end_matches('/');
    if value.is_empty() {
        return None;
    }

    let (scheme, rest) = value.split_once("://")?;
    let authority = rest.split('/').next().unwrap_or_default();
    if authority.is_empty() {
        return None;
    }

    Some(format!("{scheme}://{authority}"))
}

/// Browser origins allowed to call the API.
///
/// `AllowedOrigins::All` lets any site read authenticated API responses with a
/// user's session token, so the list is explicit instead: the configured hosts,
/// any extra origins from `api.security.cors_allowed_origins`, and loopback.
fn allowed_origins(config: &Settings) -> AllowedOrigins {
    let mut sources: Vec<&str> = vec![config.hosts.app.as_str(), config.hosts.api.as_str()];

    if let Some(landing) = config.hosts.landing.as_deref() {
        sources.push(landing);
    }

    for origin in &config.api.security.cors_allowed_origins {
        sources.push(origin.as_str());
    }

    let mut exact: Vec<String> = sources.into_iter().filter_map(to_origin).collect();
    exact.sort();
    exact.dedup();

    if exact.is_empty() {
        log::warn!(
            "No API origins are configured; only loopback origins will be accepted. \
             Set hosts.app or api.security.cors_allowed_origins."
        );
    }

    AllowedOrigins::some(&exact, &[LOOPBACK_ORIGIN_REGEX])
}

pub async fn web() -> Rocket<Build> {
    // Get settings
    let config = config().await;

    // Ensure environment variables are present
    config.preflight_checks();

    // Setup database
    let db = syrnike_database::DatabaseInfo::Auto
        .connect()
        .await
        .unwrap();
    db.migrate_database().await.unwrap();

    // Setup Authifier event channel
    let (_, receiver) = unbounded();

    // Setup Authifier
    let authifier = db.clone().to_authifier().await;

    // Launch a listener for Authifier events
    async_std::task::spawn(async move {
        while let Ok(event) = receiver.recv().await {
            match &event {
                AuthifierEvent::CreateSession { .. } | AuthifierEvent::CreateAccount { .. } => {
                    EventV1::Auth(event).global().await
                }
                AuthifierEvent::DeleteSession { user_id, .. }
                | AuthifierEvent::DeleteAllSessions { user_id, .. } => {
                    let id = user_id.to_string();
                    EventV1::Auth(event).private(id).await
                }
            }
        }
    });

    // Configure CORS
    let cors = CorsOptions {
        allowed_origins: allowed_origins(&config),
        allowed_methods: [
            "Get", "Put", "Post", "Delete", "Options", "Head", "Trace", "Connect", "Patch",
        ]
        .iter()
        .map(|s| FromStr::from_str(s).unwrap())
        .collect(),
        expose_headers: [
            "X-Ratelimit-Limit",
            "X-Ratelimit-Bucket",
            "X-Ratelimit-Remaining",
            "X-Ratelimit-Reset-After",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect(),
        ..Default::default()
    }
    .to_cors()
    .expect("Failed to create CORS.");

    // Configure Swagger
    let swagger = revolt_rocket_okapi::swagger_ui::make_swagger_ui(
        &revolt_rocket_okapi::swagger_ui::SwaggerUIConfig {
            url: "/openapi.json".to_owned(),
            ..Default::default()
        },
    )
    .into();

    // Voice handler
    let voice_client = VoiceClient::new(config.api.livekit.nodes.clone());
    // Configure Rabbit

    let amqp = AMQP::new_auto().await;

    // Launch background task workers
    syrnike_database::tasks::start_workers(db.clone(), amqp.clone());

    // Configure Rocket
    let rocket = rocket::build();
    let prometheus = PrometheusMetrics::new();
    routes::telemetry::register_metrics(prometheus.registry())
        .expect("failed to register desktop native telemetry metrics");

    // Ratelimits
    let ratelimits = ratelimiter::RatelimitStorage::new(util::ratelimits::DeltaRatelimits);

    routes::mount(config, rocket)
        .attach(prometheus.clone())
        .mount("/metrics", prometheus)
        .mount("/", rocket_cors::catch_all_options_routes())
        .mount("/", ratelimiter::routes())
        .mount("/swagger/", swagger)
        .manage(authifier)
        .manage(db)
        .manage(amqp)
        .manage(cors.clone())
        .manage(voice_client)
        .manage(ratelimits)
        .attach(ratelimiter::RatelimitFairing)
        .attach(cors)
        .configure(rocket::Config {
            limits: rocket::data::Limits::default()
                .limit("string", 5.megabytes())
                .limit("json", 15.megabytes()),
            address: Ipv4Addr::new(0, 0, 0, 0).into(),
            port: 14702,
            ip_header: Some("X-Forwarded-For".into()),
            ..Default::default()
        })
}

#[launch]
async fn rocket() -> _ {
    // Configure logging and environment
    syrnike_config::configure!(api);

    // Start web server
    web().await
}
