use alert_evaluator::middleware::auth::InternalServiceToken;
use alert_evaluator::{
    AppState, alerts, asset_governance, assurance, catalog_owner, catalog_sync, evaluator,
    guidance, incidents, internal, middleware, notifications, objectives, observability,
    procedures, readyz, slos,
};
use axum::{
    Extension, Router, middleware as axum_middleware,
    routing::{delete, get, patch, post, put},
};
use clickhouse::Client;
use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;
use tower_http::trace::TraceLayer;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _telemetry = observable_telemetry::init_self_observability_telemetry("alert-evaluator")?;

    let database_url = observable_config::require_alerting_database_url()?;
    let db = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url)
        .await?;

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

    let interval_secs = std::env::var("ALERT_EVAL_INTERVAL_SECONDS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(60);

    let port: u16 = std::env::var("ALERT_EVALUATOR_PORT")
        .unwrap_or_else(|_| "4322".into())
        .parse()?;

    // Used by `middleware::auth::require_tenant` to validate alert-rule CRUD
    // callers against auth-service.
    let auth_service_url = observable_config::require_env("AUTH_SERVICE_URL")?;
    let http_client = reqwest::Client::new();

    // Gates the service-to-service `/internal/*` routes below.
    let internal_service_token = observable_config::require_env("INTERNAL_SERVICE_TOKEN")?;

    // Publishes `alerting.state.v1` for the read-only SSE subscription
    // facade (PUSH-013). Best-effort -- see AppState's `producer` doc comment.
    let queue_url = observable_config::require_env("QUEUE_URL")?;
    let iggy_stream = std::env::var("IGGY_STREAM").ok();
    let alerting_state_topic = observable_config::require_env("ALERTING_STATE_TOPIC")?;
    let producer: Arc<dyn alert_evaluator::queue::AlertEventPublisher> = Arc::new(
        alert_evaluator::queue::AlertStateEventProducer::connect(
            &queue_url,
            iggy_stream.as_deref(),
            &alerting_state_topic,
        )
        .await?,
    );

    let eval_status = alert_evaluator::self_status::EvalStatus::new();
    tokio::spawn(evaluator::start_eval_worker(
        db.clone(),
        ch.clone(),
        std::time::Duration::from_secs(interval_secs),
        eval_status.clone(),
    ));

    tokio::spawn(evaluator::notification_worker(db.clone()));

    let admin_service_url = observable_config::require_env("ADMIN_SERVICE_URL")?;
    // Tenant purge requests are pulled from observable-control (it cannot call this component).
    let purge_secs = std::env::var("TENANT_PURGE_INTERVAL_SECONDS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|s| *s > 0)
        .unwrap_or(60);
    tokio::spawn(alert_evaluator::tenant_purge::start_purge_worker(
        db.clone(),
        alert_evaluator::tenant_purge::PurgeFeed::new(
            &admin_service_url,
            &internal_service_token,
            http_client.clone(),
        ),
        std::time::Duration::from_secs(purge_secs),
    ));

    // Rules and objectives are registered in the catalog asset registry (phase 1 S6). Without
    // CATALOG_URL the sync is off, e.g. a stack that runs no catalog.
    let catalog_url = std::env::var("CATALOG_URL")
        .ok()
        .filter(|u| !u.trim().is_empty());
    // Objective reads forward the caller's credential to the catalog (phase 1 C3).
    let objective_catalog = match &catalog_url {
        Some(url) => objectives::ObjectiveCatalog::Http {
            base_url: Arc::new(url.clone()),
            client: http_client.clone(),
        },
        None => objectives::ObjectiveCatalog::Disabled,
    };
    // Alert rule detail's read-only link to the catalog's actual registered owner for the
    // rule's service_name, forwarding the caller's credential. A catalog outage never fails
    // the read -- see catalog_owner.rs.
    let catalog_owner_port = match &catalog_url {
        Some(url) => catalog_owner::CatalogOwnerPort::Http {
            base_url: Arc::new(url.clone()),
            client: http_client.clone(),
        },
        None => catalog_owner::CatalogOwnerPort::Disabled,
    };
    // Guidance reads authorize catalog entities with the caller's credential; the ledger
    // pulls catalog relationships and control deployments (docs/operational-guidance-graph.md).
    let guidance_access = match &catalog_url {
        Some(url) => guidance::GuidanceAccess::Http {
            base_url: Arc::new(url.clone()),
            client: http_client.clone(),
        },
        None => guidance::GuidanceAccess::Disabled,
    };
    // Control and catalog feeds: the guidance ledger and the W5a reviews read control's
    // deployments and cost through them.
    let control_sources = guidance::GuidanceSources::Http {
        catalog_url: catalog_url
            .as_deref()
            .unwrap_or_default()
            .trim_end_matches('/')
            .to_owned(),
        control_url: admin_service_url.trim_end_matches('/').to_owned(),
        token: internal_service_token.clone(),
        client: http_client.clone(),
    };
    match &catalog_url {
        Some(_) => {
            let guidance_secs = std::env::var("GUIDANCE_SYNC_INTERVAL_SECONDS")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|s| *s > 0)
                .unwrap_or(300);
            tokio::spawn(guidance::start_sync_worker(
                db.clone(),
                ch.clone(),
                control_sources.clone(),
                std::time::Duration::from_secs(guidance_secs),
            ));
        }
        None => tracing::warn!("CATALOG_URL is not set; operational guidance sync is off"),
    }
    match catalog_url {
        Some(url) => {
            let sync_secs = std::env::var("CATALOG_SYNC_INTERVAL_SECONDS")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|s| *s > 0)
                .unwrap_or(60);
            tokio::spawn(catalog_sync::start_sync_worker(
                db.clone(),
                catalog_sync::CatalogClient::new(
                    url,
                    internal_service_token.clone(),
                    http_client.clone(),
                ),
                std::time::Duration::from_secs(sync_secs),
            ));
        }
        None => tracing::warn!("CATALOG_URL is not set; catalog asset sync is off"),
    }

    let metrics = Arc::new(observability::AlertEvaluatorMetrics::new());
    let state = AppState {
        db,
        ch,
        auth_service_url,
        http_client,
        metrics,
        producer: Some(producer),
    };

    // Alert-rule CRUD (moved from admin-service, Phase 6 "consolidate alerting",
    // docs/component-decomposition.md) is tenant-authenticated. The routes are
    // declared before the require_tenant/Extension layers so health/readyz/metrics
    // below stay open.
    let app = Router::new()
        .route("/v1/admin/alerts/rules", post(alerts::handle_create_rule))
        .route(
            "/v1/admin/alerts/rules/{rule_id}/silence",
            patch(alerts::handle_silence_rule),
        )
        .route(
            "/v1/admin/alerts/rules/{rule_id}/runbook",
            patch(alerts::handle_update_rule_runbook),
        )
        .route(
            "/v1/admin/alerts/rules/{rule_id}",
            patch(alerts::handle_update_rule),
        )
        .route(
            "/v1/admin/alerts/rules/{rule_id}/owner",
            put(alerts::handle_update_rule_owner),
        )
        .route(
            "/v1/slos/{slo_id}/owner",
            put(slos::handle_update_slo_owner),
        )
        .route("/v1/alerts/rules", get(alerts::handle_list_rules))
        .route("/v1/alerts/rules/{rule_id}", get(alerts::handle_get_rule))
        .route(
            "/v1/alerts/rules/{rule_id}/threshold",
            put(asset_governance::handle_update_threshold),
        )
        .route(
            "/v1/alerts/rules/{rule_id}/versions",
            get(asset_governance::handle_list_rule_versions),
        )
        .route(
            "/v1/alerts/rules/{rule_id}/versions/{version_number}/restore",
            post(asset_governance::handle_restore_rule_version),
        )
        .route(
            "/v1/alerts/templates",
            post(asset_governance::handle_create_template),
        )
        .route(
            "/v1/alerts/templates/{template_id}/apply",
            post(asset_governance::handle_apply_template),
        )
        .route(
            "/v1/alerts/assets/review",
            get(asset_governance::handle_quarterly_asset_review),
        )
        .route(
            "/v1/slos",
            get(slos::handle_list_slos).post(slos::handle_create_slo),
        )
        .route(
            "/v1/slos/evaluate-risk",
            post(slos::handle_evaluate_budget_risk),
        )
        .route(
            "/v1/slos/monthly-review",
            post(slos::handle_monthly_slo_review),
        )
        .route(
            "/v1/slos/effective-target",
            post(slos::handle_resolve_effective_target),
        )
        .route(
            "/v1/slos/evaluate-journey",
            post(slos::handle_evaluate_journey_slo),
        )
        .route(
            "/v1/notifications/channels",
            get(notifications::handle_list_channels).post(notifications::handle_create_channel),
        )
        .route(
            "/v1/notifications/channels/{id}",
            delete(notifications::handle_delete_channel),
        )
        .route(
            "/v1/incidents",
            get(incidents::handle_list_incidents).post(incidents::handle_create_incident),
        )
        .route(
            "/v1/incidents/{incident_id}",
            get(incidents::handle_get_incident),
        )
        .route(
            "/v1/incidents/{incident_id}/milestones",
            post(incidents::handle_record_milestone),
        )
        .route(
            "/v1/incidents/{incident_id}/acknowledge",
            post(incidents::handle_acknowledge_incident),
        )
        .route(
            "/v1/incidents/{incident_id}/escalate",
            post(incidents::handle_escalate_incident),
        )
        .route(
            "/v1/incidents/{incident_id}/status",
            post(incidents::handle_update_incident_status),
        )
        .route(
            "/v1/incidents/{incident_id}/resolve",
            post(incidents::handle_resolve_incident),
        )
        .route(
            "/v1/incidents/{incident_id}/comments",
            post(incidents::handle_add_incident_comment),
        )
        .route(
            "/v1/incidents/{incident_id}/link-deployment",
            post(incidents::handle_link_incident_deployment),
        )
        .route(
            "/v1/incidents/{incident_id}/procedures",
            get(procedures::handle_list).post(procedures::handle_start),
        )
        .route(
            "/v1/incidents/{incident_id}/procedures/{run_id}/approve",
            post(procedures::handle_approve),
        )
        .route(
            "/v1/incidents/{incident_id}/procedures/{run_id}/steps",
            post(procedures::handle_record_step),
        )
        .route(
            "/v1/incidents/{incident_id}/procedures/{run_id}/finish",
            post(procedures::handle_finish),
        )
        .route(
            "/v1/objectives",
            get(objectives::handle_list).post(objectives::handle_create),
        )
        .route("/v1/objectives/{id}", patch(objectives::handle_update))
        .route(
            "/v1/objectives/{id}/approve",
            post(objectives::handle_approve),
        )
        .route(
            "/v1/objectives/{id}/compliance",
            get(objectives::handle_compliance),
        )
        .route("/v1/objectives/{id}/export", get(objectives::handle_export))
        .route(
            "/v1/objectives/{id}/contract",
            put(objectives::handle_put_contract),
        )
        .route(
            "/v1/objectives/{id}/sla-review",
            get(objectives::handle_sla_review),
        )
        .route(
            "/v1/incidents/{incident_id}/cause",
            put(assurance::handle_put_cause),
        )
        .route(
            "/v1/incidents/{incident_id}/similar",
            get(assurance::handle_similar),
        )
        .route(
            "/v1/objectives/review-measures",
            put(assurance::handle_put_measures),
        )
        .route(
            "/v1/objectives/benefits-review",
            get(assurance::handle_benefits_review),
        )
        .route(
            "/v1/objectives/{id}/delivery-review",
            get(assurance::handle_delivery_review),
        )
        .route("/v1/guidance/entities", get(guidance::handle_lookup))
        .route(
            "/v1/guidance/entities/{entity_id}",
            get(guidance::handle_entity),
        )
        .route("/v1/guidance/graph", get(guidance::handle_graph))
        .route("/v1/guidance/context", get(guidance::handle_context))
        .route(
            "/v1/guidance/consumers/{api_key_id}",
            put(guidance::handle_put_consumer),
        )
        .route(
            "/v1/guidance/relationships/{assertion_id}/review",
            post(guidance::handle_review),
        )
        .layer(axum_middleware::from_fn(middleware::auth::require_tenant))
        .layer(Extension(guidance_access))
        .layer(Extension(control_sources))
        .layer(Extension(objective_catalog))
        .layer(Extension(catalog_owner_port))
        .layer(Extension(state.db.clone()))
        .layer(Extension(Arc::new(state.auth_service_url.clone())))
        .layer(Extension(state.http_client.clone()))
        .route("/health", get(|| async { axum::http::StatusCode::OK }))
        .route("/readyz", get(readyz::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum_middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state.clone());

    // Service-to-service only routes (Phase 6's internal.rs split by owner,
    // docs/component-decomposition.md) -- gated by a shared internal token
    // instead of require_tenant. Built as a separate sub-router so
    // require_internal_service never wraps the tenant-scoped routes above.
    let internal_router = Router::new()
        .route(
            "/internal/alerting-enrichment",
            get(internal::handle_alerting_enrichment),
        )
        .route(
            "/internal/alerting-correlation",
            get(internal::handle_alerting_correlation),
        )
        .route(
            "/internal/alerting/self-status",
            get(alert_evaluator::self_status::handle_self_status),
        )
        .route(
            "/internal/incidents",
            get(internal::handle_list_incidents_for_discovery),
        )
        .route(
            "/internal/incidents/{incident_id}",
            get(internal::handle_get_incident_for_discovery),
        )
        .layer(axum_middleware::from_fn(
            middleware::auth::require_internal_service,
        ))
        .layer(Extension(eval_status))
        .layer(Extension(InternalServiceToken(internal_service_token)))
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let app = app.merge(internal_router);

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(port, "alert-evaluator listening");
    axum::serve(listener, app).await?;
    Ok(())
}
