use admin_service::{
    AdminServiceAppState, change_assurance, change_events, config, dashboards, deployments,
    environments, internal, middleware, observability, saved_views, schemas, tenants, usage,
};
use axum::{
    Router,
    http::StatusCode,
    middleware as axum_middleware,
    routing::{delete, get, patch, post, put},
};
use clickhouse::Client;
use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;
use tower_http::trace::TraceLayer;
use tracing::Level;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _telemetry = observable_telemetry::init_self_observability_telemetry("admin-service")?;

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

    let database_url = observable_config::require_control_database_url()?;
    let db = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url)
        .await?;

    let port: u16 = std::env::var("ADMIN_SERVICE_PORT")
        .unwrap_or_else(|_| "4324".into())
        .parse()?;

    let auth_service_url = observable_config::require_env("AUTH_SERVICE_URL")?;
    let http_client = reqwest::Client::new();

    let queue_url = observable_config::require_env("QUEUE_URL")?;
    let iggy_stream = std::env::var("IGGY_STREAM").ok();
    let deployment_markers_topic = observable_config::require_env("DEPLOYMENT_MARKERS_TOPIC")?;
    let producer = Arc::new(
        admin_service::queue::DeploymentEventProducer::connect(
            &queue_url,
            iggy_stream.as_deref(),
            &deployment_markers_topic,
        )
        .await?,
    );
    let change_markers_topic = observable_config::require_env("CHANGE_MARKERS_TOPIC")?;
    let change_producer = Arc::new(
        admin_service::queue::ChangeEventProducer::connect(
            &queue_url,
            iggy_stream.as_deref(),
            &change_markers_topic,
        )
        .await?,
    );
    let internal_service_token = observable_config::require_env("INTERNAL_SERVICE_TOKEN")?;

    // observable-response (migration 085): own login, own pool.
    let response_db = PgPoolOptions::new()
        .max_connections(5)
        .connect(&observable_config::require_response_database_url()?)
        .await?;
    let response_state = admin_service::response::ResponseState {
        db: response_db.clone(),
        http: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()?,
        alerting_url: observable_config::require_env("ALERT_EVALUATOR_URL")?,
        decider: observable_auth::authz::HttpAccessDecider::new(
            &auth_service_url,
            &internal_service_token,
            reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(5))
                .build()?,
        ),
        targets: admin_service::response::net::TargetPolicy {
            allow_http: env_flag("RESPONSE_TARGETS_ALLOW_HTTP"),
            allow_private: env_flag("RESPONSE_TARGETS_ALLOW_PRIVATE"),
            ..Default::default()
        },
        directory: observable_auth::principals::HttpPrincipalDirectory::new(
            auth_service_url.as_str(),
            internal_service_token.as_str(),
            reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(5))
                .build()?,
        ),
    };

    let cost_state = admin_service::cost_governance::CostState {
        db: db.clone(),
        targets: response_state.targets.clone(),
    };

    let auth_service_url_for_keys = auth_service_url.clone();
    let state = AdminServiceAppState {
        db,
        ch,
        auth_service_url,
        http_client: http_client.clone(),
        metrics: Arc::new(observability::AdminServiceMetrics::new()),
        producer: Some(producer),
        change_producer: Some(change_producer),
    };

    let app = Router::new()
        .route("/v1/config", get(config::get_config))
        .route("/v1/config/llm", axum::routing::put(config::put_llm_config))
        .route("/v1/config/llm/models", post(config::list_llm_models))
        .route(
            "/v1/config/llm-key",
            axum::routing::put(config::put_llm_key),
        )
        .route(
            "/v1/tenants/usage-report",
            get(usage::handle_get_tenant_usage_report),
        )
        .route(
            "/v1/deployments",
            get(deployments::list_deployments).post(deployments::create_deployment),
        )
        .route(
            "/v1/deployments/{deployment_id}",
            patch(deployments::finish_deployment),
        )
        .route(
            "/v1/deployments/{deployment_id}/rollout-comparison",
            get(change_assurance::handle_rollout_comparison),
        )
        .route(
            "/v1/deployments/{deployment_id}/freeze-exception",
            post(change_assurance::handle_freeze_exception),
        )
        .route(
            "/v1/change-freezes",
            post(change_assurance::handle_create_freeze),
        )
        .route(
            "/v1/change-freezes/{freeze_id}/changes",
            get(change_assurance::handle_freeze_changes),
        )
        .route(
            "/v1/events/changes",
            get(change_events::handle_list_change_events).post(change_events::create_change_event),
        )
        .route(
            "/v1/schemas/{signal_type}/attributes",
            get(schemas::handle_list_attributes),
        )
        .route(
            "/v1/schemas/{signal_type}/attributes/{key}/annotations",
            get(schemas::handle_get_annotation)
                .put(schemas::handle_upsert_annotation)
                .patch(schemas::handle_patch_annotation)
                .delete(schemas::handle_delete_annotation),
        )
        .route(
            "/v1/saved-views",
            get(saved_views::handle_list_saved_views).post(saved_views::handle_create_saved_view),
        )
        .route(
            "/v1/saved-views/{id}",
            get(saved_views::handle_get_saved_view)
                .put(saved_views::handle_update_saved_view)
                .delete(saved_views::handle_delete_saved_view),
        )
        .route(
            "/v1/saved-views/{id}/grants",
            get(saved_views::handle_list_saved_view_grants)
                .post(saved_views::handle_add_saved_view_grant),
        )
        .route(
            "/v1/saved-views/{id}/grants/{user_id}",
            delete(saved_views::handle_revoke_saved_view_grant),
        )
        .route(
            "/v1/dashboards",
            get(dashboards::handle_list_dashboards).post(dashboards::handle_create_dashboard),
        )
        .route(
            "/v1/dashboards/{id}",
            get(dashboards::handle_get_dashboard)
                .put(dashboards::handle_update_dashboard)
                .delete(dashboards::handle_delete_dashboard),
        )
        .route(
            "/v1/dashboards/import",
            post(dashboards::handle_import_dashboard),
        )
        .route(
            "/v1/dashboards/{id}/export",
            get(dashboards::handle_get_dashboard_export),
        )
        .route(
            "/v1/dashboards/{id}/grants",
            get(dashboards::handle_list_grants).post(dashboards::handle_add_grant),
        )
        .route(
            "/v1/dashboards/{id}/grants/{user_id}",
            delete(dashboards::handle_revoke_grant),
        )
        .route(
            "/v1/tenants/{id}/config",
            get(tenants::handle_get_tenant_config).put(tenants::handle_update_tenant_config),
        )
        .route("/v1/tenants/{id}", delete(tenants::handle_purge_tenant))
        .route(
            "/v1/tenants/{id}/environment-classes",
            get(environments::handle_list_environment_classes),
        )
        .route(
            "/v1/tenants/{id}/environment-classes/{environment}",
            put(environments::handle_set_environment_class)
                .delete(environments::handle_clear_environment_class),
        )
        .merge(admin_service::response::router(response_state))
        .merge(admin_service::cost_governance::router(cost_state))
        .layer(axum::Extension(admin_service::response::ResponsePurge(
            response_db,
        )))
        .layer(axum_middleware::from_fn(middleware::auth::require_tenant))
        .layer(axum::Extension(state.db.clone()))
        .layer(axum::Extension(Arc::new(state.auth_service_url.clone())))
        .layer(axum::Extension(http_client))
        // Bootstrap endpoints — no tenant-auth required; used to populate the
        // global tenant+environment selector before a scope is chosen. Must stay
        // outside the require_tenant layer above.
        .route(
            "/v1/tenants",
            get(tenants::list_tenants).post(tenants::handle_create_tenant),
        )
        .route(
            "/v1/tenants/{id}/environments",
            get(tenants::list_tenant_environments),
        )
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(observability::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(observable_telemetry::OtelMakeSpan::new(Level::INFO)),
        )
        .with_state(state.clone());

    // Service-to-service only routes (Phase 4's "remove cross-owner SQL"
    // follow-on, docs/component-decomposition.md) -- gated by a shared
    // internal token instead of require_tenant, since there is no end-user
    // credential on these calls. Built as a separate sub-router so
    // require_internal_service never wraps the tenant-scoped routes above.
    let internal_router = Router::new()
        .route(
            "/internal/deployment-enrichment",
            get(internal::handle_deployment_enrichment),
        )
        .route(
            "/internal/deployment-correlation",
            get(internal::handle_deployment_correlation),
        )
        .route(
            "/internal/deployments",
            get(internal::handle_deployment_feed),
        )
        .route(
            "/internal/cost/totals",
            get(change_assurance::handle_internal_cost_totals),
        )
        .route("/internal/config/llm", get(internal::handle_get_llm_config))
        .route(
            "/internal/schemas/{signal_type}/fields",
            get(internal::handle_list_signal_fields),
        )
        .route(
            "/internal/schemas/metrics/schema/{metric_name}",
            get(internal::handle_get_metric_schema),
        )
        .route(
            "/internal/schemas/{signal_type}/resolve-label",
            get(internal::handle_resolve_label),
        )
        .route(
            "/internal/query-audit",
            post(internal::handle_record_query_audit),
        )
        .route(
            "/internal/tenant-purges",
            get(admin_service::tenant_purge::handle_feed),
        )
        .route(
            "/internal/tenant-purges/{tenant_id}/acks",
            post(admin_service::tenant_purge::handle_ack),
        )
        .route(
            "/internal/environment-classes",
            get(environments::handle_internal_environment_classes),
        )
        .route(
            "/internal/observability-assets",
            get(admin_service::observability_assets::handle_internal_observability_assets),
        )
        .layer(axum_middleware::from_fn(
            middleware::auth::require_internal_service,
        ))
        .layer(axum::Extension(middleware::auth::InternalServiceToken(
            internal_service_token.clone(),
        )))
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(observable_telemetry::OtelMakeSpan::new(Level::INFO)),
        )
        .with_state(state);

    let key_environments = admin_service::auth_directory::AuthDirectory::new(
        &auth_service_url_for_keys,
        &internal_service_token,
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()?,
    );
    let app = app
        .merge(internal_router)
        .layer(axum::Extension(key_environments));

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(port, "admin-service listening");
    axum::serve(listener, app).await?;
    Ok(())
}

fn env_flag(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| matches!(v.trim(), "1" | "true"))
}
