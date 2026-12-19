mod ai_observability;
mod assist;
mod audit;
mod business_health;
mod confidence;
mod discovery;
mod impact;
mod investigation;
mod llm_adapter;
mod llm_config;
mod logs;
mod mcp_query;
mod mcp_tools;
mod metrics;
mod middleware;
mod nlq_session;
mod observability;
mod planner;
mod reliability;
mod review;
mod setup;
mod sql_templates;
mod subscriptions;
mod traces;
mod transactions;

use axum::{
    Router, middleware as axum_middleware,
    routing::{get, post},
};
use clickhouse::Client;
use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;
use tower_http::trace::TraceLayer;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _telemetry = observable_telemetry::init_self_observability_telemetry("query-api")?;
    let ch_url = observable_config::require_env("CLICKHOUSE_URL")?;
    let ch_user = observable_config::require_env("CLICKHOUSE_USER")?;
    let ch_password = observable_config::require_env_or("CLICKHOUSE_PASSWORD", "");
    let ch = Client::default()
        .with_url(ch_url)
        .with_user(ch_user)
        .with_password(ch_password)
        .with_database("observable")
        // clickhouse-rs 0.15.2's LZ4 response decoder is incompatible with
        // ClickHouse 26.9's compressed block framing (decompression error:
        // incorrect magic number) -- see docs/agent-context.md. Remove this
        // once a clickhouse-rs release fixes it.
        .with_compression(clickhouse::Compression::None);
    let port: u16 = std::env::var("QUERY_API_PORT")
        .unwrap_or_else(|_| "8090".into())
        .parse()?;
    let llm: Option<Arc<dyn llm_adapter::LlmCaller>> = llm_adapter::OpenAiLlmCaller::from_env()
        .map(|c| Arc::new(c) as Arc<dyn llm_adapter::LlmCaller>);
    if llm.is_none() {
        tracing::info!(
            "LLM_API_KEY env var not set — NLQ will resolve config from admin-service at call time \
             (supports Ollama and other no-auth providers)"
        );
    }
    let auth_service_url = observable_config::require_env("AUTH_SERVICE_URL")?;
    let admin_service_url = observable_config::require_env("ADMIN_SERVICE_URL")?;
    let alert_evaluator_url = observable_config::require_env("ALERT_EVALUATOR_URL")?;
    let internal_service_token = observable_config::require_env("INTERNAL_SERVICE_TOKEN")?;

    // W6b D1/D2 (docs/w6a-investigation-contract.md section 6): the assist discovery worker's
    // own Postgres login (migration 097/098) and incident-read/service-lookup clients. Started
    // below once the router itself is defined, so a worker failure never prevents the HTTP
    // server from binding.
    let assist_db = PgPoolOptions::new()
        .max_connections(5)
        .connect(&observable_config::require_assist_database_url()?)
        .await?;
    let discovery_clients = assist::discovery::DiscoveryClients {
        http: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()?,
        alert_evaluator_url: alert_evaluator_url.clone(),
        catalog_url: std::env::var("CATALOG_URL")
            .ok()
            .filter(|v| !v.trim().is_empty()),
        internal_service_token: internal_service_token.clone(),
    };
    // Service review (C4) needs the catalog and health providers; without them it answers 503.
    let review_providers = match (std::env::var("CATALOG_URL"), std::env::var("HEALTH_URL")) {
        (Ok(catalog), Ok(health)) if !catalog.trim().is_empty() && !health.trim().is_empty() => {
            review::ReviewProviders::http(
                catalog,
                health,
                alert_evaluator_url.clone(),
                reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .build()?,
            )
        }
        _ => review::ReviewProviders::disabled(),
    };
    let ingest_bound = match std::env::var("INGEST_WATERMARK_BOUND_SECONDS") {
        Ok(v) => std::time::Duration::from_secs(v.parse()?),
        Err(_) => confidence::DEFAULT_INGEST_BOUND,
    };
    let platform_signals = confidence::PlatformSignals::new(
        std::env::var("HEALTH_URL").ok(),
        alert_evaluator_url.clone(),
        internal_service_token.clone(),
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()?,
        Arc::new(confidence::ClickHouseWatermark(ch.clone())),
        ingest_bound,
    );
    let admin_service_url_for_inv = admin_service_url.clone();
    let investigation_providers = match (std::env::var("CATALOG_URL"), std::env::var("HEALTH_URL"))
    {
        (Ok(catalog), Ok(health)) if !catalog.trim().is_empty() && !health.trim().is_empty() => {
            investigation::InvestigationProviders::http(
                catalog,
                health,
                alert_evaluator_url.clone(),
                admin_service_url_for_inv,
                reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .build()?,
            )
        }
        _ => investigation::InvestigationProviders::disabled(),
    };
    let baseline_source: Arc<dyn investigation::BaselineMetricsSource> =
        Arc::new(investigation::ClickHouseBaselineSource(ch.clone()));
    let tx_source: Arc<dyn transactions::TransactionLookupSource> =
        Arc::new(transactions::InMemoryTransactionSource::default());
    let tx_audit: Arc<dyn transactions::TransactionAuditSink> =
        Arc::new(transactions::InMemoryTransactionAuditSink::default());
    let impact_source: Arc<dyn impact::DependencyImpactSource> = match std::env::var("CATALOG_URL")
    {
        Ok(catalog) if !catalog.trim().is_empty() => {
            Arc::new(impact::ClickHouseDependencyImpactSource {
                ch: ch.clone(),
                catalog_url: catalog,
                internal_service_token: internal_service_token.clone(),
                http_client: reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .build()?,
            })
        }
        _ => Arc::new(impact::InMemoryDependencyImpactSource::default()),
    };
    let business_health_source: Arc<dyn business_health::BusinessHealthSource> =
        Arc::new(business_health::InMemoryBusinessHealthSource::default());
    let state = traces::AppState {
        ch: ch.clone(),
        planner: Arc::new(planner::QueryPlanner),
        llm,
        auth_service_url,
        metrics: Arc::new(observability::QueryApiMetrics::new()),
        sessions: nlq_session::NlqSessionStore::default(),
        admin_service_url,
        alert_evaluator_url,
        internal_service_token,
        http_client: reqwest::Client::new(),
    };
    // Consumes the provider change topics into a process-local fan-out for
    // read-only view subscriptions. Absent broker config, the endpoint still
    // serves authorized snapshots without push updates.
    let subscription_hub = subscriptions::hub::SubscriptionHub::from_env(
        subscriptions::hub::SubscriptionConfig::default(),
    )
    .await;
    let app = Router::new()
        .route("/v1/traces", get(traces::search_traces))
        .route("/v1/traces/histogram", get(traces::trace_histogram))
        .route("/v1/traces/{trace_id}", get(traces::get_trace))
        .route("/v1/logs", get(logs::search_logs))
        .route("/v1/logs/histogram", get(logs::log_histogram))
        .route("/v1/logs/tail", get(logs::tail_logs))
        .route("/v1/logs/{log_id}/context", get(logs::get_log_context))
        .route("/v1/metrics", get(metrics::list_metrics))
        .route("/v1/metrics/points", get(metrics::get_metric_group_points))
        .route("/v1/metrics/{series_id}", get(metrics::get_metric_points))
        .route("/v1/setup/status", get(setup::get_setup_status))
        .route("/v1/topology", get(discovery::get_topology))
        .route(
            "/v1/infrastructure",
            get(discovery::list_infrastructure_inventory),
        )
        .route(
            "/v1/infrastructure/{entity_type}/{entity_id}",
            get(discovery::get_infrastructure_detail),
        )
        .route("/v1/services", get(discovery::list_services))
        .route(
            "/v1/services/summary",
            get(discovery::list_service_summaries),
        )
        .route(
            "/v1/services/{service_name}/summary",
            get(discovery::get_service_summary),
        )
        .route(
            "/v1/services/{service_name}/response-time-history",
            get(discovery::get_service_response_time_history),
        )
        .route("/v1/environments", get(discovery::list_environments))
        .route("/v1/review/services", get(review::list_service_reviews))
        .route("/v1/review/services/{id}", get(review::get_service_review))
        .route(
            "/v1/review/shared/{id}",
            get(review::get_shared_service_review),
        )
        .route("/v1/review/leadership", get(review::get_leadership_report))
        .route("/v1/overview/services", get(review::list_service_overview))
        .route(
            "/v1/platform/confidence",
            get(confidence::get_platform_confidence),
        )
        .route(
            "/v1/services/{service_name}/reliability-report",
            get(reliability::handle_get_service_reliability_report),
        )
        .route(
            "/v1/mcp/tools/metric-schema/{metric_name}",
            get(mcp_tools::handle_get_metric_schema),
        )
        .route(
            "/v1/mcp/tools/signal-fields/{signal_type}",
            get(mcp_tools::handle_list_signal_fields),
        )
        .route(
            "/v1/mcp/tools/resolve-label/{signal_type}",
            get(mcp_tools::handle_resolve_label),
        )
        .route("/v1/mcp/query", post(mcp_query::handle_mcp_query))
        .route("/v1/nlq", post(llm_adapter::handle_nlq_query))
        .route("/v1/nlq/prepare", post(llm_adapter::handle_nlq_prepare))
        .route("/v1/nlq/complete", post(llm_adapter::handle_nlq_complete))
        .route("/v1/nlq/metadata", get(llm_adapter::handle_nlq_metadata))
        .route(
            "/v1/investigations/context",
            get(investigation::get_investigation_context),
        )
        .route(
            "/v1/investigations/causes/validate",
            post(investigation::evaluate_causes),
        )
        .route(
            "/v1/assist/investigations",
            get(assist::routes::list_investigations)
                .post(assist::routes::create_investigation_rejected),
        )
        .route(
            "/v1/assist/investigations/{id}",
            get(assist::routes::get_investigation_detail),
        )
        .route(
            "/v1/assist/investigations/{id}/pause",
            post(assist::routes::pause_investigation),
        )
        .route(
            "/v1/assist/investigations/{id}/resume",
            post(assist::routes::resume_investigation),
        )
        .route(
            "/v1/assist/investigations/{id}/cancel",
            post(assist::routes::cancel_investigation),
        )
        .route(
            "/v1/assist/investigations/{id}/takeover",
            post(assist::routes::takeover_investigation),
        )
        .route("/v1/assist/audit", get(assist::routes::list_audit))
        .route(
            "/v1/transactions/lookup",
            get(transactions::lookup_transaction),
        )
        .route(
            "/v1/transactions/audit",
            get(transactions::list_transaction_audit),
        )
        .route(
            "/v1/impact/dependencies",
            get(impact::get_dependency_exposure),
        )
        .route("/v1/impact/assess", post(impact::assess_business_impact))
        .route(
            "/v1/customer-experience/journeys",
            get(business_health::get_journey_health),
        )
        .route(
            "/v1/processes/health",
            get(business_health::get_process_health),
        )
        .route(
            "/v1/processes/scheduled",
            get(business_health::get_scheduled_process_status)
                .post(business_health::register_scheduled_process),
        )
        .merge(ai_observability::router(ch.clone()))
        .route(
            "/v1/ui/subscriptions/events",
            get(subscriptions::stream::subscribe_events),
        )
        .route(
            "/v1/ui/subscriptions/{id}/ack",
            post(subscriptions::ack::ack_view_revisions),
        )
        .layer(axum::Extension(subscription_hub))
        .layer(axum::Extension(business_health_source))
        .layer(axum::Extension(impact_source))
        .layer(axum::Extension(tx_source))
        .layer(axum::Extension(tx_audit))
        .layer(axum::Extension(investigation_providers))
        .layer(axum::Extension(baseline_source))
        .layer(axum::Extension(assist_db.clone()))
        .layer(axum::Extension(assist::routes::AssistAccessConfig {
            catalog_url: discovery_clients.catalog_url.clone(),
            client: discovery_clients.http.clone(),
        }))
        .layer(axum::Extension(review_providers))
        .layer(axum::Extension(platform_signals))
        .layer(axum_middleware::from_fn(middleware::auth::require_tenant))
        .layer(axum::Extension(Arc::new(state.auth_service_url.clone())))
        .layer(axum::Extension(reqwest::Client::new()))
        .route("/health", get(|| async { axum::http::StatusCode::OK }))
        .route("/readyz", get(observability::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum_middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let reconciliation_poll_interval = std::env::var("ASSIST_DISCOVERY_POLL_INTERVAL_SECONDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .map(std::time::Duration::from_secs)
        .unwrap_or(std::time::Duration::from_secs(30));
    tokio::spawn(assist::discovery::run_reconciliation_worker(
        assist_db.clone(),
        discovery_clients.clone(),
        reconciliation_poll_interval,
    ));

    let queue_url = observable_config::require_env("QUEUE_URL")?;
    let iggy_stream = std::env::var("IGGY_STREAM").ok();
    let alerting_state_topic = observable_config::require_env("ALERTING_STATE_TOPIC")?;
    tokio::spawn(async move {
        if let Err(e) = assist::discovery::run_stream_worker(
            assist_db,
            discovery_clients,
            queue_url,
            iggy_stream,
            alerting_state_topic,
        )
        .await
        {
            tracing::error!(error = %e, "assist discovery stream worker stopped");
        }
    });

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(port, "query-api listening");
    axum::serve(listener, app).await?;
    Ok(())
}
