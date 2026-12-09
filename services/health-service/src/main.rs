use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use health_service::ports::{CatalogInputs, Credentials, Decider, Evidence, ServiceReads};
use health_service::{DEFAULT_PORT, HealthState, app};
use observable_auth::authz::HttpAccessDecider;
use sqlx::PgPool;
use uuid::Uuid;

/// Worker credentials from the secret store: a JSON object of tenant id -> `ohw_` token.
/// Without the file the worker evaluates nothing and reads disclose `evaluation_unavailable`.
fn worker_credentials() -> anyhow::Result<HashMap<Uuid, String>> {
    let Ok(path) = std::env::var("HEALTH_WORKER_CREDENTIALS_FILE") else {
        return Ok(HashMap::new());
    };
    let raw = std::fs::read_to_string(&path)?;
    let map: HashMap<Uuid, String> = serde_json::from_str(&raw).map_err(|_| {
        anyhow::anyhow!("HEALTH_WORKER_CREDENTIALS_FILE must map tenant ids to tokens")
    })?;
    if map.values().any(|t| !t.starts_with("ohw_")) {
        anyhow::bail!("HEALTH_WORKER_CREDENTIALS_FILE holds a token without the ohw_ prefix");
    }
    Ok(map)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _telemetry = observable_telemetry::init_self_observability_telemetry("health-service")?;

    let db_url = observable_config::require_env("HEALTH_DATABASE_URL")?;
    let db = PgPool::connect_lazy(&db_url)?;

    let port: u16 = match std::env::var("HEALTH_SERVICE_PORT") {
        Ok(v) => v.parse()?,
        Err(_) => DEFAULT_PORT,
    };

    let auth_url = observable_config::require_env("AUTH_SERVICE_URL")?;
    let catalog_url = observable_config::require_env("CATALOG_URL")?;
    let admin_url = observable_config::require_env("ADMIN_SERVICE_URL")?;
    let internal_token = observable_config::require_env("INTERNAL_SERVICE_TOKEN")?;
    if internal_token.trim().is_empty() {
        anyhow::bail!("INTERNAL_SERVICE_TOKEN must be set for decide-access and catalog inputs");
    }
    let ch = clickhouse::Client::default()
        .with_url(observable_config::require_env("CLICKHOUSE_URL")?)
        .with_user(observable_config::require_env("CLICKHOUSE_USER")?)
        .with_password(observable_config::require_env_or("CLICKHOUSE_PASSWORD", ""))
        .with_database("observable")
        // clickhouse-rs 0.15 cannot decode ClickHouse 26.9 compressed framing; see
        // docs/agent-context.md.
        .with_compression(clickhouse::Compression::None);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()?;

    let inputs = CatalogInputs::Http {
        base_url: Arc::new(catalog_url.clone()),
        internal_token: Arc::new(internal_token.clone()),
        workers: Arc::new(worker_credentials()?),
        client: client.clone(),
    };
    let evidence = Evidence::clickhouse(ch);
    let iggy_stream = std::env::var("IGGY_STREAM").ok();
    let producer = match (
        std::env::var("QUEUE_URL").ok(),
        std::env::var("HEALTH_TRANSITIONS_TOPIC").ok(),
    ) {
        (Some(queue_url), Some(topic))
            if !queue_url.trim().is_empty() && !topic.trim().is_empty() =>
        {
            Some(Arc::new(
                health_service::queue::HealthEventProducer::connect(
                    &queue_url,
                    iggy_stream.as_deref(),
                    &topic,
                )
                .await?,
            ))
        }
        _ => None,
    };
    let mut state = HealthState::new(db.clone())
        .with_ports(
            Credentials::Http {
                auth_url: Arc::new(auth_url.clone()),
                client: client.clone(),
            },
            Decider::Http(HttpAccessDecider::new(
                &auth_url,
                &internal_token,
                client.clone(),
            )),
            ServiceReads::Http {
                base_url: Arc::new(catalog_url),
                client: client.clone(),
            },
            inputs.clone(),
            evidence.clone(),
        )
        .with_internal_token(&internal_token);
    if let Some(producer) = producer.clone() {
        state = state.with_producer(producer);
    }

    // Tenant purge requests are pulled from observable-control (it cannot call this component).
    let purge_secs = std::env::var("TENANT_PURGE_INTERVAL_SECONDS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|s| *s > 0)
        .unwrap_or(60);
    tokio::spawn(health_service::tenant_purge::start_purge_worker(
        db.clone(),
        health_service::tenant_purge::PurgeFeed::new(&admin_url, &internal_token, client),
        std::time::Duration::from_secs(purge_secs),
    ));

    let interval = std::env::var("HEALTH_EVALUATION_INTERVAL_SECONDS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|s| *s > 0)
        .unwrap_or(60);
    let retention_days = std::env::var("HEALTH_HISTORY_RETENTION_DAYS")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|d| *d > 0)
        .unwrap_or(400);
    // W5b (OBS-13-07): approved status report schedules, one snapshot per completed period.
    tokio::spawn(health_service::reports::start_report_worker(
        db.clone(),
        inputs.clone(),
        Duration::from_secs(3600),
    ));
    tokio::spawn(health_service::assessment::start_evaluation_worker(
        db,
        inputs,
        evidence,
        Duration::from_secs(interval),
        chrono::Duration::days(retention_days),
        state.worker.clone(),
        producer,
    ));

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(port, "health-service listening");
    axum::serve(listener, app(state)).await?;
    Ok(())
}
