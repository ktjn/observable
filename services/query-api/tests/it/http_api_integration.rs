use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
    middleware as axum_middleware,
    routing::{get, post},
};
use clickhouse::Client as ChClient;
use http_body_util::BodyExt;
use observable_storage_contracts::{LogRow, MetricPointRow, MetricSeriesRow, SpanRow};
use query_api::{
    discovery, llm_adapter, logs, metrics, middleware::auth::TenantContext,
    middleware::auth::require_tenant, observability, planner::QueryPlanner, reliability, traces,
};
use serde_json::Value;
use std::{path::Path, sync::Arc};
use testcontainers::{ImageExt, runners::AsyncRunner};
use testcontainers_modules::clickhouse::ClickHouse;
use tower::ServiceExt;
use uuid::Uuid;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path},
};

// ── Dev credentials (must match seed data in migrations) ────────────────────
// Migration 017 moves dev-key to the dev-tenant at ...0002.
// Tenant ...0001 is the 'observable' self-ingestion tenant.

const DEV_TENANT_ID: &str = "00000000-0000-0000-0000-000000000002";
const DEV_API_KEY: &str = "dev-api-key-0000";

// ── Container helpers ────────────────────────────────────────────────────────

async fn start_clickhouse() -> (ChClient, testcontainers::ContainerAsync<ClickHouse>) {
    let container = ClickHouse::default()
        .with_tag("26.11")
        .with_env_var("CLICKHOUSE_USER", "default")
        .with_env_var("CLICKHOUSE_PASSWORD", "test")
        .start()
        .await
        .expect("clickhouse container started");
    let port = container.get_host_port_ipv4(8123).await.unwrap();
    let base_url = format!("http://127.0.0.1:{port}");
    let ch = apply_ch_migrations(&base_url, "default", "test").await;
    (ch, container)
}

async fn apply_ch_migrations(base_url: &str, user: &str, password: &str) -> ChClient {
    let root = ChClient::default()
        .with_url(base_url)
        .with_user(user)
        .with_password(password);

    root.query("CREATE DATABASE IF NOT EXISTS observable")
        .execute()
        .await
        .expect("create database");

    let migrations_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("migrations/clickhouse");

    let mut entries: Vec<_> = std::fs::read_dir(&migrations_dir)
        .expect("migrations/clickhouse must exist")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "sql"))
        .collect();
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let sql = std::fs::read_to_string(entry.path()).expect("readable migration");
        for stmt in sql.split(';') {
            let stmt = stmt.trim();
            if !stmt.is_empty() {
                root.query(stmt).execute().await.expect("migration applied");
            }
        }
    }

    ChClient::default()
        .with_url(base_url)
        .with_user(user)
        .with_password(password)
        .with_database("observable")
        .with_compression(clickhouse::Compression::None)
}

// ── App builder ──────────────────────────────────────────────────────────────

/// Starts a wiremock server that stubs auth-service's `/internal/validate`
/// endpoint to accept `DEV_API_KEY` and resolve it to `DEV_TENANT_ID` with the
/// `tenant_admin` role. Most tests in this file authenticate with the dev API
/// key via `require_tenant`, which (since the audit-gap fix) now calls out to
/// auth-service over HTTP rather than querying Postgres directly — this mock
/// stands in for that call. The returned `MockServer` must be kept alive for
/// as long as the app built against its URI is used.
async fn start_dev_auth_mock() -> MockServer {
    let mock_server = MockServer::start().await;
    let tenant_id = Uuid::parse_str(DEV_TENANT_ID).unwrap();

    Mock::given(method("POST"))
        .and(path("/internal/validate"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "tenant_id": tenant_id,
            "role": "tenant_admin",
            "environment": "prod",
        })))
        .mount(&mock_server)
        .await;

    mock_server
}

/// Most callers in this file don't hold on to the returned `MockServer`, so
/// leak it for the (short) lifetime of the test process rather than
/// threading an extra return value through every call site.
async fn build_app(ch: ChClient) -> Router {
    let mock_server = Box::leak(Box::new(start_dev_auth_mock().await));
    build_app_at(ch, mock_server.uri())
}

/// Like `build_app`, but also points discovery.rs/reliability.rs's
/// internal calls at caller-supplied mocks, for tests that need to control the
/// alerting-enrichment/deployment-enrichment (or -correlation) responses.
async fn build_app_and_internal_mocks(
    ch: ChClient,
    admin_service_url: String,
    alert_evaluator_url: String,
) -> Router {
    let mock_server = Box::leak(Box::new(start_dev_auth_mock().await));
    build_app_at_with_internal(
        ch,
        mock_server.uri(),
        admin_service_url,
        alert_evaluator_url,
    )
}

fn build_app_at(ch: ChClient, auth_service_url: String) -> Router {
    build_app_at_with_internal(
        ch,
        auth_service_url,
        "http://admin-service:4324".into(),
        "http://alert-evaluator:4322".into(),
    )
}

fn build_app_at_with_internal(
    ch: ChClient,
    auth_service_url: String,
    admin_service_url: String,
    alert_evaluator_url: String,
) -> Router {
    let state = traces::AppState {
        ch,
        planner: Arc::new(QueryPlanner),
        llm: None,
        auth_service_url,
        metrics: Arc::new(observability::QueryApiMetrics::new()),
        sessions: query_api::nlq_session::NlqSessionStore::default(),
        admin_service_url,
        alert_evaluator_url,
        internal_service_token: "test-internal-token".into(),
        http_client: reqwest::Client::new(),
    };
    let auth_service_url = Arc::new(state.auth_service_url.clone());
    Router::new()
        .route("/v1/traces/histogram", get(traces::trace_histogram))
        .route("/v1/logs/histogram", get(logs::log_histogram))
        .route("/v1/logs/tail", get(logs::tail_logs))
        .route("/v1/metrics", get(metrics::list_metrics))
        .route("/v1/metrics/points", get(metrics::get_metric_group_points))
        .route("/v1/nlq", post(llm_adapter::handle_nlq_query))
        .route(
            "/v1/services/summary",
            get(discovery::list_service_summaries),
        )
        .route(
            "/v1/services/{service_name}/response-time-history",
            get(discovery::get_service_response_time_history),
        )
        .route(
            "/v1/infrastructure",
            get(discovery::list_infrastructure_inventory),
        )
        .route(
            "/v1/services/{service_name}/reliability-report",
            get(reliability::handle_get_service_reliability_report),
        )
        .layer(axum_middleware::from_fn(require_tenant))
        .layer(axum::Extension(auth_service_url))
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(observability::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum_middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .with_state(state)
}

/// App used for tests where auth rejection happens before the handler is
/// reached (i.e. missing Authorization header → immediate 401).
fn fake_app(auth_url: Option<String>) -> Router {
    let ch = ChClient::default().with_url("http://127.0.0.1:19999");
    let auth_service_url = auth_url.unwrap_or_else(|| "http://auth-service:4319".into());
    let state = traces::AppState {
        ch,
        planner: Arc::new(QueryPlanner),
        llm: None,
        auth_service_url: auth_service_url.clone(),
        metrics: Arc::new(observability::QueryApiMetrics::new()),
        sessions: query_api::nlq_session::NlqSessionStore::default(),
        admin_service_url: "http://admin-service:4324".into(),
        alert_evaluator_url: "http://alert-evaluator:4322".into(),
        internal_service_token: "test-internal-token".into(),
        http_client: reqwest::Client::new(),
    };
    let auth_service_url_ext = Arc::new(auth_service_url);
    Router::new()
        .route("/v1/traces/histogram", get(traces::trace_histogram))
        .route("/v1/logs/histogram", get(logs::log_histogram))
        .route("/v1/logs/tail", get(logs::tail_logs))
        .route("/v1/metrics", get(metrics::list_metrics))
        .route("/v1/metrics/points", get(metrics::get_metric_group_points))
        .route(
            "/v1/services/{service_name}/reliability-report",
            get(reliability::handle_get_service_reliability_report),
        )
        .layer(axum_middleware::from_fn(require_tenant))
        .layer(axum::Extension(auth_service_url_ext))
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(observability::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum_middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .with_state(state)
}

fn fake_nlq_app() -> Router {
    let ch = ChClient::default().with_url("http://127.0.0.1:19999");
    let state = traces::AppState {
        ch,
        planner: Arc::new(QueryPlanner),
        llm: None,
        auth_service_url: "http://auth-service:4319".into(),
        metrics: Arc::new(observability::QueryApiMetrics::new()),
        sessions: query_api::nlq_session::NlqSessionStore::default(),
        admin_service_url: "http://admin-service:4324".into(),
        alert_evaluator_url: "http://alert-evaluator:4322".into(),
        internal_service_token: "test-internal-token".into(),
        http_client: reqwest::Client::new(),
    };
    let tenant_id = Uuid::parse_str(DEV_TENANT_ID).unwrap();
    Router::new()
        .route("/v1/nlq", post(llm_adapter::handle_nlq_query))
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(observability::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum::Extension(TenantContext {
            tenant_id,
            user_id: None,
            role: "admin".into(),
        }))
        .layer(axum_middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .with_state(state)
}

fn dev_request(method: &str, uri: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("Authorization", format!("Bearer {DEV_API_KEY}"))
        .body(Body::empty())
        .unwrap()
}

async fn response_body_json(body: axum::body::Body) -> Value {
    let bytes = body.collect().await.expect("body collected").to_bytes();
    serde_json::from_slice(&bytes).expect("valid JSON")
}

// ── Insertion helpers ────────────────────────────────────────────────────────

async fn insert_span(ch: &ChClient, row: SpanRow) {
    let mut ins = ch.insert::<SpanRow>("spans").await.expect("insert handle");
    ins.write(&row).await.expect("row written");
    ins.end().await.expect("insert committed");
}

async fn insert_log(ch: &ChClient, row: LogRow) {
    let mut ins = ch.insert::<LogRow>("logs").await.expect("insert handle");
    ins.write(&row).await.expect("log written");
    ins.end().await.expect("insert committed");
}

async fn insert_metric_series(ch: &ChClient, row: MetricSeriesRow) {
    let mut ins = ch
        .insert::<MetricSeriesRow>("metric_series")
        .await
        .expect("metric_series insert handle");
    ins.write(&row).await.expect("metric_series row written");
    ins.end().await.expect("metric_series insert committed");
}

async fn insert_metric_point(ch: &ChClient, row: MetricPointRow) {
    let mut ins = ch
        .insert::<MetricPointRow>("metric_points")
        .await
        .expect("metric_points insert handle");
    ins.write(&row).await.expect("metric_points row written");
    ins.end().await.expect("metric_points insert committed");
}

fn make_span(tenant_id: Uuid, trace_id: &str, span_id: &str, start_ns: u64) -> SpanRow {
    SpanRow {
        tenant_id,
        trace_id: trace_id.into(),
        span_id: span_id.into(),
        parent_span_id: None,
        service_name: "test-svc".into(),
        service_namespace: String::new(),
        service_version: String::new(),
        operation_name: "op".into(),
        span_kind: "INTERNAL".into(),
        start_time_unix_nano: start_ns,
        end_time_unix_nano: start_ns + 1_000_000,
        duration_ns: 1_000_000,
        status_code: "OK".into(),
        status_message: String::new(),
        attributes: "{}".into(),
        resource_attributes: "{}".into(),
        environment: "test".into(),
        host_id: "host-1".into(),
        workload: String::new(),
        deployment_id: String::new(),
    }
}

fn make_log(tenant_id: Uuid, service: &str, ts_ns: u64) -> LogRow {
    LogRow {
        tenant_id,
        log_id: Uuid::new_v4(),
        timestamp_unix_nano: ts_ns,
        observed_timestamp_unix_nano: ts_ns,
        severity_number: 9,
        severity_text: "INFO".into(),
        body: "{}".into(),
        trace_id: None,
        span_id: None,
        attributes: "{}".into(),
        resource_attributes: "{}".into(),
        service_name: service.into(),
        environment: "test".into(),
        host_id: "host-1".into(),
        fingerprint: None,
    }
}

fn make_metric_series(
    tenant_id: Uuid,
    series_id: Uuid,
    metric_name: &str,
    route: &str,
) -> MetricSeriesRow {
    MetricSeriesRow {
        tenant_id,
        metric_series_id: series_id,
        metric_name: metric_name.into(),
        description: String::new(),
        unit: "1".into(),
        metric_type: "sum".into(),
        is_monotonic: Some(1),
        aggregation_temporality: Some("delta".into()),
        attributes: format!(r#"{{"route":"{route}"}}"#),
        resource_attributes: "{}".into(),
        service_name: "checkout".into(),
        environment: "prod".into(),
    }
}

fn make_metric_point(
    tenant_id: Uuid,
    series_id: Uuid,
    metric_name: &str,
    ts_ns: u64,
    value: i64,
) -> MetricPointRow {
    MetricPointRow {
        tenant_id,
        metric_series_id: series_id,
        metric_name: metric_name.into(),
        service_name: "checkout".into(),
        time_unix_nano: ts_ns,
        start_time_unix_nano: Some(ts_ns - 1_000_000_000),
        value_double: None,
        value_int: Some(value),
        histogram_count: None,
        histogram_sum: None,
        histogram_bucket_counts: Vec::new(),
        histogram_explicit_bounds: Vec::new(),
    }
}

// ── New credential-bound auth tests ──────────────────────────────────────────

/// Missing Authorization header → 401, before any DB query.
#[tokio::test]
async fn query_api_rejects_missing_authorization_header() {
    let app = fake_app(None);
    let req = Request::builder()
        .method("GET")
        .uri("/v1/traces/histogram?buckets=10")
        // No Authorization header
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();

    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

/// Valid API key → request passes auth (handler may return any non-401/403 status).
#[tokio::test]
async fn query_api_accepts_valid_api_key() {
    let (ch, _ch_container) = start_clickhouse().await;
    let app = build_app(ch).await;

    let resp = app
        .oneshot(dev_request(
            "GET",
            "/v1/traces/histogram?from=1777819009493000000&to=1777822609493000000&buckets=10",
        ))
        .await
        .unwrap();

    let status = resp.status();
    assert!(
        status != StatusCode::UNAUTHORIZED && status != StatusCode::FORBIDDEN,
        "expected auth to pass, got {status}"
    );
}

// ── Legacy auth tests (early-rejection paths, no DB needed) ──────────────────

#[tokio::test]
async fn unknown_bearer_token_returns_401() {
    let mock_server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/internal/validate"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&mock_server)
        .await;
    Mock::given(method("POST"))
        .and(path("/internal/validate-session"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&mock_server)
        .await;

    let app = fake_app(Some(mock_server.uri()));
    let req = Request::builder()
        .method("GET")
        .uri("/v1/traces/histogram?buckets=10")
        .header("Authorization", "Bearer some-token")
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();

    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

// ── Self-observability probes ───────────────────────────────────────────────

#[tokio::test]
async fn query_api_readyz_returns_200_when_dependencies_are_up() {
    let (ch, _ch_container) = start_clickhouse().await;
    let app = build_app(ch).await;

    let req = Request::builder()
        .method("GET")
        .uri("/readyz")
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn query_api_readyz_returns_503_when_dependencies_are_unavailable() {
    let app = fake_app(None);

    let req = Request::builder()
        .method("GET")
        .uri("/readyz")
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();

    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn query_api_metrics_endpoint_exposes_prometheus_text() {
    let app = fake_app(None);
    let metrics_app = app.clone();

    let request = Request::builder()
        .method("GET")
        .uri("/v1/traces/histogram?buckets=10")
        .body(Body::empty())
        .expect("request body");
    let resp = app.oneshot(request).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let metrics_resp = metrics_app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/metrics")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(metrics_resp.status(), StatusCode::OK);
    let content_type = metrics_resp
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .expect("content type header present")
        .to_str()
        .expect("content type is utf-8");
    assert!(
        content_type.starts_with("text/plain"),
        "expected Prometheus text format, got {content_type}"
    );

    let bytes = metrics_resp
        .into_body()
        .collect()
        .await
        .expect("metrics body collected")
        .to_bytes();
    let body = String::from_utf8(bytes.to_vec()).expect("metrics body is utf-8");
    assert!(
        body.contains("query_api_http_requests_total"),
        "expected HTTP request counter in Prometheus payload"
    );
    assert!(
        body.contains("query_api_http_request_duration_seconds"),
        "expected HTTP duration histogram in Prometheus payload"
    );
    assert!(
        body.contains("method=\"GET\""),
        "expected method label in Prometheus payload"
    );
    assert!(
        body.contains("status=\"401\""),
        "expected auth failure status label in Prometheus payload"
    );
}

// ── Histogram query-string parsing (regression for nanosecond timestamps) ────

#[tokio::test]
async fn trace_histogram_accepts_nanosecond_u64_timestamps() {
    let (ch, _container) = start_clickhouse().await;
    let app = build_app(ch).await;

    let resp = app
        .oneshot(dev_request(
            "GET",
            "/v1/traces/histogram?from=1777819009493000000&to=1777822609493000000&buckets=60",
        ))
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        StatusCode::OK,
        "nanosecond u64 timestamps must deserialize without error"
    );
    let json = response_body_json(resp.into_body()).await;
    assert!(json["buckets"].is_array());
}

#[tokio::test]
async fn log_histogram_accepts_nanosecond_u64_timestamps() {
    let (ch, _container) = start_clickhouse().await;
    let app = build_app(ch).await;

    let resp = app
        .oneshot(dev_request(
            "GET",
            "/v1/logs/histogram?from=1777819009493000000&to=1777822609493000000&buckets=60",
        ))
        .await
        .unwrap();

    assert_eq!(
        resp.status(),
        StatusCode::OK,
        "nanosecond u64 timestamps must deserialize without error"
    );
    let json = response_body_json(resp.into_body()).await;
    assert!(json["buckets"].is_array());
}

// ── Histogram correctness tests ───────────────────────────────────────────────

#[tokio::test]
async fn trace_histogram_counts_inserted_spans() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let base = now_ns - 3_000_000_000;
    insert_span(&ch, make_span(dev_tenant, "trace-1", "span-1", base)).await;
    insert_span(
        &ch,
        make_span(dev_tenant, "trace-2", "span-2", base + 1_000_000_000),
    )
    .await;
    insert_span(
        &ch,
        make_span(dev_tenant, "trace-3", "span-3", base + 2_000_000_000),
    )
    .await;

    let app = build_app(ch).await;
    let from = base - 1;
    let to = base + 3_000_000_001;
    let uri = format!("/v1/traces/histogram?from={from}&to={to}&buckets=30");

    let resp = app.oneshot(dev_request("GET", &uri)).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let buckets = json["buckets"].as_array().unwrap();
    let total: u64 = buckets
        .iter()
        .map(|b| b["count"].as_u64().unwrap_or(0))
        .sum();
    assert_eq!(total, 3, "all 3 inserted spans must be counted");
}

#[tokio::test]
async fn log_histogram_counts_inserted_logs() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let base = now_ns - 3_000_000_000;
    insert_log(&ch, make_log(dev_tenant, "svc", base)).await;
    insert_log(&ch, make_log(dev_tenant, "svc", base + 1_000_000_000)).await;
    insert_log(&ch, make_log(dev_tenant, "svc", base + 2_000_000_000)).await;

    let app = build_app(ch).await;
    let from = base - 1;
    let to = base + 3_000_000_001;
    let uri = format!("/v1/logs/histogram?from={from}&to={to}&buckets=30");

    let resp = app.oneshot(dev_request("GET", &uri)).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let buckets = json["buckets"].as_array().unwrap();
    let total: u64 = buckets
        .iter()
        .flat_map(|b| b["counts"].as_object())
        .flat_map(|m| m.values())
        .filter_map(|v| v.as_u64())
        .sum();
    assert_eq!(total, 3, "all 3 inserted logs must be counted");
}

#[tokio::test]
async fn trace_histogram_tenant_isolation() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    // tenant_b is a different UUID; we insert its spans but query as dev_tenant
    let tenant_b = Uuid::new_v4();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let base = now_ns - 2_000_000_000;
    insert_span(&ch, make_span(dev_tenant, "trace-a", "span-a", base)).await;
    insert_span(
        &ch,
        make_span(tenant_b, "trace-b", "span-b", base + 500_000_000),
    )
    .await;

    let app = build_app(ch).await;
    let from = base - 1;
    let to = base + 2_000_000_001;
    let uri = format!("/v1/traces/histogram?from={from}&to={to}&buckets=30");

    let resp = app.oneshot(dev_request("GET", &uri)).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let total: u64 = json["buckets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["count"].as_u64().unwrap_or(0))
        .sum();
    assert_eq!(total, 1, "dev_tenant must see only their own span");
}

#[tokio::test]
async fn log_histogram_service_filter() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let base = now_ns - 2_000_000_000;
    insert_log(&ch, make_log(dev_tenant, "svc-a", base)).await;
    insert_log(&ch, make_log(dev_tenant, "svc-b", base + 500_000_000)).await;

    let app = build_app(ch).await;
    let from = base - 1;
    let to = base + 2_000_000_001;
    let uri = format!("/v1/logs/histogram?service=svc-a&from={from}&to={to}&buckets=30");

    let resp = app.oneshot(dev_request("GET", &uri)).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let total: u64 = json["buckets"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|b| b["counts"].as_object())
        .flat_map(|m| m.values())
        .filter_map(|v| v.as_u64())
        .sum();
    assert_eq!(total, 1, "service filter must exclude svc-b");
}

// ── Metric catalog grouping ─────────────────────────────────────────────────

#[tokio::test]
async fn metric_list_groups_label_specific_series_by_metric_identity() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    insert_metric_series(
        &ch,
        make_metric_series(dev_tenant, Uuid::new_v4(), "span.calls_total", "/checkout"),
    )
    .await;
    insert_metric_series(
        &ch,
        make_metric_series(dev_tenant, Uuid::new_v4(), "span.calls_total", "/cart"),
    )
    .await;

    let app = build_app(ch).await;
    let resp = app
        .oneshot(dev_request("GET", "/v1/metrics?service=checkout"))
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let metrics = json["metrics"].as_array().expect("metrics array");
    assert_eq!(metrics.len(), 1, "one grouped metric should be returned");
    assert_eq!(metrics[0]["metric_name"], "span.calls_total");
    assert_eq!(metrics[0]["series_count"], 2);
}

#[tokio::test]
async fn metric_list_orders_by_series_count_desc_not_alphabetically() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();

    // "a.low_count" sorts first alphabetically but has only one series;
    // "b.high_count" sorts second alphabetically but has three series and
    // should surface first once ordering is by series_count DESC.
    insert_metric_series(
        &ch,
        make_metric_series(dev_tenant, Uuid::new_v4(), "a.low_count", "/checkout"),
    )
    .await;
    for _ in 0..3 {
        insert_metric_series(
            &ch,
            make_metric_series(dev_tenant, Uuid::new_v4(), "b.high_count", "/checkout"),
        )
        .await;
    }

    let app = build_app(ch).await;
    let resp = app
        .oneshot(dev_request("GET", "/v1/metrics"))
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let metrics = json["metrics"].as_array().expect("metrics array");
    assert_eq!(metrics[0]["metric_name"], "b.high_count");
    assert_eq!(metrics[0]["series_count"], 3);
    assert_eq!(metrics[1]["metric_name"], "a.low_count");
    assert_eq!(metrics[1]["series_count"], 1);
}

#[tokio::test]
async fn metric_group_points_keep_resource_series_distinct_across_merges() {
    let (ch, _container) = start_clickhouse().await;
    let tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    let name = "system.memory.usage";
    let host_a = Uuid::new_v4();
    for (owner, id, resource, value) in [
        (tenant, host_a, r#"{"host.name":"a"}"#, 2),
        (tenant, Uuid::new_v4(), r#"{"host.name":"b"}"#, 3),
        (tenant, Uuid::new_v4(), r#"{"host.name":""}"#, 5),
        (tenant, Uuid::new_v4(), "{}", 7),
        (Uuid::new_v4(), host_a, r#"{"host.name":"a"}"#, 100),
    ] {
        let mut series = make_metric_series(owner, id, name, "/");
        series.resource_attributes = resource.to_string();
        insert_metric_series(&ch, series).await;
        insert_metric_point(&ch, make_metric_point(owner, id, name, ts, value)).await;
    }
    ch.query("OPTIMIZE TABLE observable.metric_series FINAL")
        .execute()
        .await
        .unwrap();
    let mut repeated = make_metric_series(tenant, host_a, name, "/");
    repeated.resource_attributes = r#"{"host.name":"a"}"#.into();
    repeated.description = "second export".into();
    insert_metric_series(&ch, repeated).await;

    let app = build_app(ch).await;
    let uri = "/v1/metrics/points?metric_name=system.memory.usage&service=checkout&environment=prod&metric_type=sum&unit=1";
    for (suffix, expected) in [
        ("", 17.0),
        ("&resource_key=host.name&resource_value=a", 2.0),
        ("&resource_key=host.name&resource_value=b", 3.0),
        ("&resource_key=host.name&resource_value=", 5.0),
    ] {
        let request = dev_request("GET", &format!("{uri}{suffix}"));
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response_body_json(response.into_body()).await;
        let points = body["points"].as_array().unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(points[0]["value_double"], expected);
        assert!(points[0].get("resource_value").is_none());
    }
    let request = dev_request("GET", &format!("{uri}&group_by_resource=host.name"));
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response.into_body()).await;
    let points = body["points"].as_array().unwrap();
    assert_eq!(points.len(), 4);
    for (point, (resource, value)) in points.iter().zip([
        (Some(""), 5.0),
        (Some("a"), 2.0),
        (Some("b"), 3.0),
        (None, 7.0),
    ]) {
        assert_eq!(
            point.get("resource_value"),
            Some(&serde_json::json!(resource))
        );
        assert_eq!(point["value_double"], value);
    }
    for suffix in [
        "&resource_key=host.name",
        "&resource_value=a",
        "&group_by_resource=",
    ] {
        let request = dev_request("GET", &format!("{uri}{suffix}"));
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
    let request = dev_request(
        "GET",
        &format!("{uri}&resource_key=host.name&resource_value=%27%20OR%201%3D1%20--"),
    );
    let response = app.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response.into_body()).await;
    assert_eq!(body["points"], serde_json::json!([]));
}

#[tokio::test]
async fn metric_group_points_sum_label_specific_series_at_same_timestamp() {
    let (ch, _container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    let first_series = Uuid::new_v4();
    let second_series = Uuid::new_v4();
    // Use current time so the points are always within the 14-day TTL window.
    let ts_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    insert_metric_series(
        &ch,
        make_metric_series(dev_tenant, first_series, "span.calls_total", "/checkout"),
    )
    .await;
    insert_metric_series(
        &ch,
        make_metric_series(dev_tenant, second_series, "span.calls_total", "/cart"),
    )
    .await;
    insert_metric_point(
        &ch,
        make_metric_point(dev_tenant, first_series, "span.calls_total", ts_ns, 2),
    )
    .await;
    insert_metric_point(
        &ch,
        make_metric_point(dev_tenant, second_series, "span.calls_total", ts_ns, 3),
    )
    .await;

    let app = build_app(ch).await;
    let uri = "/v1/metrics/points?metric_name=span.calls_total&service=checkout&environment=prod&metric_type=sum&unit=1";
    let resp = app.oneshot(dev_request("GET", uri)).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let json = response_body_json(resp.into_body()).await;
    let points = json["points"].as_array().expect("points array");
    assert_eq!(points.len(), 1, "same timestamp should be aggregated");
    assert_eq!(points[0]["metric_name"], "span.calls_total");
    assert_eq!(points[0]["value_double"], 5.0);
}

// ── Service Catalog Health Signals (P9-S5) ──────────────────────────────────

#[tokio::test]
async fn service_summary_reports_slo_breach_alert_count_and_latest_deploy() {
    let (ch, _ch_container) = start_clickhouse().await;
    let dev_tenant: Uuid = DEV_TENANT_ID.parse().unwrap();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    let base = now_ns - 3_000_000_000;

    // checkout: low error rate with a firing SLO burn-rate alert, reported as the
    // `slo_breaching` fact. Telemetry summaries carry no health label (phase 1 C4.3).
    insert_span(
        &ch,
        SpanRow {
            service_name: "checkout".into(),
            status_code: "OK".into(),
            ..make_span(dev_tenant, "trace-checkout", "span-checkout", base)
        },
    )
    .await;

    // billing: no SLO, no alerts, no deployment — must keep the existing placeholder
    // defaults.
    insert_span(
        &ch,
        SpanRow {
            service_name: "billing".into(),
            status_code: "OK".into(),
            ..make_span(dev_tenant, "trace-billing", "span-billing", base)
        },
    )
    .await;

    // The alerting/deployment enrichment joins now live in alert-evaluator
    // and admin-service respectively (Phase 6's internal-endpoint split by
    // owner, docs/component-decomposition.md); their own tests cover the real
    // SQL joins against Postgres. This test mocks both responses to verify
    // query-api calls each service correctly and merges + applies the
    // enrichment to the ClickHouse-derived summary correctly.
    let admin_mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/deployment-enrichment"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "items": [{
                "service_name": "checkout",
                "latest_deployment": "v2.3.1"
            }]
        })))
        .mount(&admin_mock)
        .await;

    let alert_mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/alerting-enrichment"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "items": [{
                "service_name": "checkout",
                "active_alert_count": 1,
                "slo_breaching": true
            }]
        })))
        .mount(&alert_mock)
        .await;

    let app = build_app_and_internal_mocks(ch, admin_mock.uri(), alert_mock.uri()).await;

    let response = app
        .oneshot(dev_request("GET", "/v1/services/summary"))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response.into_body()).await;
    let items = body["items"].as_array().expect("items array");

    let checkout = items
        .iter()
        .find(|item| item["service_name"] == "checkout")
        .expect("checkout summary present");
    assert_eq!(checkout["slo_breaching"], true);
    assert!(checkout.get("health_state").is_none());
    assert!(checkout["active_alert_count"].as_u64().unwrap() >= 1);
    assert_eq!(checkout["latest_deployment"], "v2.3.1");

    let billing = items
        .iter()
        .find(|item| item["service_name"] == "billing")
        .expect("billing summary present");
    assert_eq!(billing["active_alert_count"], 0);
    assert!(billing["latest_deployment"].is_null());
    assert_eq!(billing["slo_breaching"], false);
    assert!(billing.get("health_state").is_none());
}

#[tokio::test]
async fn nlq_base_ir_invalid_regex_filter_returns_400() {
    let app = fake_nlq_app();
    let long_pattern = "a".repeat(257);

    let body = serde_json::json!({
        "mode": "execute",
        "base_ir": {
            "signals": ["logs"],
            "operation": "table",
            "time_range": {
                "from": "now-1h",
                "to": "now"
            },
            "filters": [{
                "field": "service_name",
                "op": "=~",
                "value": long_pattern
            }]
        }
    });

    let req = Request::builder()
        .method("POST")
        .uri("/v1/nlq")
        .header("Authorization", format!("Bearer {DEV_API_KEY}"))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap();

    let response = app.oneshot(req).await.unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = response_body_json(response.into_body()).await;
    assert_eq!(
        body["error"],
        "invalid filter value for field: service_name"
    );
}

#[tokio::test]
async fn nlq_metrics_base_ir_without_metric_returns_400() {
    let app = fake_nlq_app();

    let body = serde_json::json!({
        "mode": "execute",
        "base_ir": {
            "signals": ["metrics"],
            "operation": "table",
            "time_range": {
                "from": "now-1h",
                "to": "now"
            },
            "filters": []
        }
    });

    let req = Request::builder()
        .method("POST")
        .uri("/v1/nlq")
        .header("Authorization", format!("Bearer {DEV_API_KEY}"))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&body).unwrap()))
        .unwrap();

    let response = app.oneshot(req).await.unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = response_body_json(response.into_body()).await;
    assert_eq!(body["error"], "metric is required for this operation");
}

#[tokio::test]
async fn test_mcp_query_rejects_unknown_filter_field() {
    let (ch_client, _ch_container) = start_clickhouse().await;
    let mock_server = start_dev_auth_mock().await;

    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .and(wiremock::matchers::path_regex(
            r"^/internal/schemas/metrics/schema/.*",
        ))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "field_name": "request_duration_ms",
                "field_type": "Float64",
                "otel_spec_version": null,
                "display_name": "Request Duration",
                "business_description": null,
                "interpretation_rule": null,
                "effective_sample_rate": null,
                "not_for_billing": false,
                "metric_type": "gauge",
                "timestamp_column": "timestamp_unix_nano",
                "unit": "ms",
                "recommended_downsampling": null,
                "schema_complete": true
            })),
        )
        .mount(&mock_server)
        .await;

    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .and(wiremock::matchers::path("/internal/schemas/metrics/fields"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!([
                {
                    "field_name": "request_duration_ms",
                    "field_type": "Float64",
                    "otel_spec_version": null,
                    "display_name": "Request Duration",
                    "business_description": null,
                    "interpretation_rule": null,
                    "effective_sample_rate": null,
                    "metric_type": "gauge",
                    "timestamp_column": "timestamp_unix_nano",
                    "unit": "ms",
                    "recommended_downsampling": null,
                    "schema_complete": true
                }
            ])),
        )
        .mount(&mock_server)
        .await;

    let state = query_api::traces::AppState {
        ch: ch_client,
        planner: Arc::new(QueryPlanner),
        llm: None,
        auth_service_url: mock_server.uri(),
        metrics: Arc::new(query_api::observability::QueryApiMetrics::new()),
        sessions: query_api::nlq_session::NlqSessionStore::default(),
        admin_service_url: mock_server.uri(),
        alert_evaluator_url: "http://alert-evaluator:4322".into(),
        internal_service_token: "test-internal-token".into(),
        http_client: reqwest::Client::new(),
    };

    let app = Router::new()
        .route(
            "/v1/mcp/query",
            post(query_api::mcp_query::handle_mcp_query),
        )
        .layer(axum_middleware::from_fn(require_tenant))
        .layer(axum::Extension(Arc::new(state.auth_service_url.clone())))
        .with_state(state);

    let ir = serde_json::json!({
        "metric": "request_duration_ms",
        "signals": ["metrics"],
        "operation": "table",
        "time_range": {
            "from": "2024-01-01T00:00:00Z",
            "to": "2024-01-02T00:00:00Z"
        },
        "filters": [{
            "field": "invalid_foo",
            "op": "=",
            "value": "bar"
        }]
    });

    let req = Request::builder()
        .method("POST")
        .uri("/v1/mcp/query")
        .header("Authorization", format!("Bearer {}", DEV_API_KEY))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&ir).unwrap()))
        .unwrap();

    let response = app.oneshot(req).await.unwrap();

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let body_bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body_str = std::str::from_utf8(&body_bytes).unwrap();
    assert!(
        body_str.contains("field 'invalid_foo' not in schema catalog"),
        "unexpected response body: {body_str}"
    );
}

#[tokio::test]
async fn test_mcp_tools_endpoints_delegate_to_admin_service() {
    let mock_server = start_dev_auth_mock().await;

    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .and(wiremock::matchers::path_regex(
            r"^/internal/schemas/metrics/schema/.*",
        ))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "field_name": "request_duration_ms",
                "field_type": "Float64",
                "otel_spec_version": null,
                "display_name": "Request Duration",
                "business_description": null,
                "interpretation_rule": null,
                "effective_sample_rate": null,
                "not_for_billing": false,
                "metric_type": "gauge",
                "timestamp_column": "timestamp_unix_nano",
                "unit": "ms",
                "recommended_downsampling": null,
                "schema_complete": true
            })),
        )
        .mount(&mock_server)
        .await;

    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .and(wiremock::matchers::path("/internal/schemas/metrics/fields"))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!([
                {
                    "field_name": "request_duration_ms",
                    "field_type": "Float64",
                    "otel_spec_version": null,
                    "display_name": "Request Duration",
                    "business_description": null,
                    "interpretation_rule": null,
                    "effective_sample_rate": null,
                    "metric_type": "gauge",
                    "timestamp_column": "timestamp_unix_nano",
                    "unit": "ms",
                    "recommended_downsampling": null,
                    "schema_complete": true
                }
            ])),
        )
        .mount(&mock_server)
        .await;

    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .and(wiremock::matchers::path(
            "/internal/schemas/metrics/resolve-label",
        ))
        .respond_with(
            wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "field_name": "request_duration_ms",
                "ambiguous": false,
                "candidates": []
            })),
        )
        .mount(&mock_server)
        .await;

    let state = query_api::traces::AppState {
        ch: ChClient::default().with_url("http://127.0.0.1:19999"),
        planner: Arc::new(QueryPlanner),
        llm: None,
        auth_service_url: mock_server.uri(),
        metrics: Arc::new(query_api::observability::QueryApiMetrics::new()),
        sessions: query_api::nlq_session::NlqSessionStore::default(),
        admin_service_url: mock_server.uri(),
        alert_evaluator_url: "http://alert-evaluator:4322".into(),
        internal_service_token: "test-internal-token".into(),
        http_client: reqwest::Client::new(),
    };

    let app = Router::new()
        .route(
            "/v1/mcp/tools/metric-schema/{metric_name}",
            get(query_api::mcp_tools::handle_get_metric_schema),
        )
        .route(
            "/v1/mcp/tools/signal-fields/{signal_type}",
            get(query_api::mcp_tools::handle_list_signal_fields),
        )
        .route(
            "/v1/mcp/tools/resolve-label/{signal_type}",
            get(query_api::mcp_tools::handle_resolve_label),
        )
        .layer(axum_middleware::from_fn(require_tenant))
        .layer(axum::Extension(Arc::new(state.auth_service_url.clone())))
        .with_state(state.clone());

    // 1. Metric schema
    let req = Request::builder()
        .method("GET")
        .uri("/v1/mcp/tools/metric-schema/request_duration_ms")
        .header("Authorization", format!("Bearer {}", DEV_API_KEY))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // 2. Signal fields
    let req = Request::builder()
        .method("GET")
        .uri("/v1/mcp/tools/signal-fields/metrics")
        .header("Authorization", format!("Bearer {}", DEV_API_KEY))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // 3. Resolve label
    let req = Request::builder()
        .method("GET")
        .uri("/v1/mcp/tools/resolve-label/metrics?label=request_duration_ms")
        .header("Authorization", format!("Bearer {}", DEV_API_KEY))
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn get_service_reliability_report_filters_service_environment_and_interval() {
    let ch = ChClient::default().with_url("http://127.0.0.1:19999");
    let service_name = "checkout";
    let from = chrono::Utc::now() - chrono::Duration::hours(6);
    let to = chrono::Utc::now();

    // The service+environment+interval correlation join (incidents/SLOs/
    // deployments) now lives in admin-service (Phase 4's "remove cross-owner
    // SQL" follow-on, docs/component-decomposition.md); its own
    // reliability_correlation_filters_service_environment_and_interval test
    // covers the real SQL filtering against Postgres with this exact
    // scenario. This test mocks that already-filtered response to verify
    // query-api calls admin-service with the right params and correctly
    // computes summaries (including MTTR) from what it gets back.
    let resolved_incident_triggered_at = from + chrono::Duration::hours(1);
    let resolved_incident_resolved_at = from + chrono::Duration::hours(2);
    let alert_mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/alerting-correlation"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "incidents": [
                {
                    "incident_id": Uuid::new_v4(),
                    "title": "Checkout prod resolved",
                    "severity": "critical",
                    "status": "resolved",
                    "triggered_at": resolved_incident_triggered_at.to_rfc3339(),
                    "resolved_at": resolved_incident_resolved_at.to_rfc3339(),
                    "triggered_by_rule_id": Uuid::new_v4(),
                },
                {
                    "incident_id": Uuid::new_v4(),
                    "title": "Checkout prod open",
                    "severity": "warning",
                    "status": "triggered",
                    "triggered_at": (from + chrono::Duration::hours(3)).to_rfc3339(),
                    "resolved_at": null,
                    "triggered_by_rule_id": Uuid::new_v4(),
                }
            ],
            "slos": [{
                "slo_id": Uuid::new_v4(),
                "service_name": service_name,
                "environment": "prod",
                "sli_type": "availability",
                "target": 0.99,
                "window_days": 30,
                "burn_rate_fast_threshold": 14.4,
                "burn_rate_slow_threshold": 1.0,
                "description": "Checkout prod SLO",
                "firing": true,
                "last_fired_at": chrono::Utc::now().to_rfc3339(),
                "created_at": chrono::Utc::now().to_rfc3339(),
                "updated_at": chrono::Utc::now().to_rfc3339(),
            }]
        })))
        .mount(&alert_mock)
        .await;

    let admin_mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/deployment-correlation"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "deployments": [{
                "deployment_id": Uuid::new_v4(),
                "tenant_id": Uuid::parse_str(DEV_TENANT_ID).unwrap(),
                "project_id": null,
                "service_name": service_name,
                "environment": "prod",
                "service_version": "2026.05.22",
                "status": "success",
                "started_at": (from + chrono::Duration::hours(4)).to_rfc3339(),
                "finished_at": (from + chrono::Duration::hours(5)).to_rfc3339(),
                "deployed_by": "ci-bot",
                "commit_sha": "abc123",
                "rollback_of": null,
                "metadata": null,
            }]
        })))
        .mount(&admin_mock)
        .await;

    let app = build_app_and_internal_mocks(ch, admin_mock.uri(), alert_mock.uri()).await;

    let uri = format!(
        "/v1/services/{service_name}/reliability-report?from={}&to={}&environment=prod",
        from.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        to.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
    );
    let response = app.oneshot(dev_request("GET", &uri)).await.unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response.into_body()).await;
    assert_eq!(body["service_name"], service_name);
    assert_eq!(body["environment"], "prod");
    assert_eq!(body["incident_summary"]["total"], 2);
    assert_eq!(body["incident_summary"]["open"], 1);
    assert_eq!(body["incident_summary"]["resolved"], 1);
    assert_eq!(body["slo_summary"]["total"], 1);
    assert_eq!(body["slo_summary"]["firing"], 1);
    assert_eq!(body["deployments"].as_array().unwrap().len(), 1);

    let mean_time = body["incident_summary"]["mean_time_to_resolve_minutes"]
        .as_f64()
        .expect("MTTR value");
    assert!(
        mean_time >= 59.0,
        "expected MTTR to reflect the resolved incident duration, got {mean_time}"
    );
}

#[tokio::test]
async fn query_audit_is_dispatched_to_admin_service_on_query() {
    let (ch, _container) = start_clickhouse().await;
    let auth_mock = start_dev_auth_mock().await;
    let admin_mock = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/internal/query-audit"))
        .and(wiremock::matchers::header(
            "x-internal-token",
            "test-internal-token",
        ))
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&admin_mock)
        .await;

    let app = build_app_at_with_internal(
        ch,
        auth_mock.uri(),
        admin_mock.uri(),
        "http://alert-evaluator:4322".into(),
    );

    let resp = app
        .oneshot(dev_request("GET", "/v1/metrics"))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    admin_mock.verify().await;
}

#[tokio::test]
async fn response_time_history_filters_environment_and_reports_error_rate_and_infra_parent_id() {
    let (ch, _container) = start_clickhouse().await;
    let tenant_id = Uuid::parse_str(DEV_TENANT_ID).unwrap();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    let span_ts = now_ns - 30_000_000_000;

    let mut prod_ok = make_span(tenant_id, "trace-rt-1", "span-rt-1", span_ts);
    prod_ok.service_name = "checkout".into();
    prod_ok.environment = "prod".into();
    prod_ok.status_code = "OK".into();
    prod_ok.duration_ns = 20_000_000;
    prod_ok.resource_attributes =
        r#"{"k8s.cluster.name":"c1","k8s.namespace.name":"ns-a","k8s.pod.name":"pod-a"}"#.into();
    insert_span(&ch, prod_ok).await;

    let mut prod_err = make_span(tenant_id, "trace-rt-2", "span-rt-2", span_ts + 1_000_000);
    prod_err.service_name = "checkout".into();
    prod_err.environment = "prod".into();
    prod_err.status_code = "ERROR".into();
    prod_err.duration_ns = 80_000_000;
    prod_err.resource_attributes =
        r#"{"k8s.cluster.name":"c1","k8s.namespace.name":"ns-b","k8s.pod.name":"pod-b"}"#.into();
    insert_span(&ch, prod_err).await;

    let mut staging_ok = make_span(tenant_id, "trace-rt-3", "span-rt-3", span_ts + 2_000_000);
    staging_ok.service_name = "checkout".into();
    staging_ok.environment = "staging".into();
    staging_ok.status_code = "OK".into();
    insert_span(&ch, staging_ok).await;

    let app = build_app(ch).await;
    let from_iso = chrono::DateTime::from_timestamp_nanos((now_ns - 60_000_000_000) as i64)
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let to_iso = chrono::DateTime::from_timestamp_nanos(now_ns as i64)
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);

    let rt_resp = app
        .clone()
        .oneshot(dev_request(
            "GET",
            &format!(
                "/v1/services/checkout/response-time-history?environment=prod&from={from_iso}&to={to_iso}&buckets=6"
            ),
        ))
        .await
        .unwrap();
    assert_eq!(rt_resp.status(), StatusCode::OK);
    let rt_body = response_body_json(rt_resp.into_body()).await;
    let non_empty: Vec<&Value> = rt_body["buckets"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|b| b["request_rate"].as_f64().unwrap_or(0.0) > 0.0)
        .collect();
    assert_eq!(non_empty.len(), 1);
    assert!((non_empty[0]["error_rate"].as_f64().unwrap() - 0.5).abs() < 1e-6);

    let infra_resp = app
        .oneshot(dev_request(
            "GET",
            "/v1/infrastructure?entity_type=pod&parent_id=c1%2Fns-a",
        ))
        .await
        .unwrap();
    assert_eq!(infra_resp.status(), StatusCode::OK);
    let infra_body = response_body_json(infra_resp.into_body()).await;
    let items = infra_body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["display_name"], "pod-a");
}

#[tokio::test]
async fn logs_tail_filters_by_environment() {
    let (ch, _container) = start_clickhouse().await;
    let tenant_id = Uuid::parse_str(DEV_TENANT_ID).unwrap();
    let ts_base: u64 = 1_777_822_000_000_000_000;

    let mut prod_log = make_log(tenant_id, "checkout", ts_base + 1_000);
    prod_log.environment = "prod".into();
    prod_log.body = r#"{"msg":"prod tail"}"#.into();
    insert_log(&ch, prod_log).await;

    let mut staging_log = make_log(tenant_id, "checkout", ts_base + 2_000);
    staging_log.environment = "staging".into();
    staging_log.body = r#"{"msg":"staging tail"}"#.into();
    insert_log(&ch, staging_log).await;

    let app = build_app(ch).await;
    let resp = app
        .oneshot(dev_request(
            "GET",
            &format!("/v1/logs/tail?service=checkout&environment=prod&since_unix_nano={ts_base}"),
        ))
        .await
        .unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let body = response_body_json(resp.into_body()).await;
    let logs = body["logs"].as_array().unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0]["environment"], "prod");
}
