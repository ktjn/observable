use alert_evaluator::{AppState, readyz};
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
    routing::get,
};
use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;
use tower::ServiceExt;

fn test_app(state: AppState) -> Router {
    Router::new()
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(readyz::readyz))
        .with_state(state)
}

fn disconnected_state(ch_url: &str) -> AppState {
    AppState {
        db: sqlx::PgPool::connect_lazy("postgres://localhost/test").expect("lazy pool"),
        ch: clickhouse::Client::default().with_url(ch_url),
        auth_service_url: "http://auth-service:4319".into(),
        http_client: reqwest::Client::new(),
        metrics: Arc::new(alert_evaluator::observability::AlertEvaluatorMetrics::new()),
        producer: None,
    }
}

#[tokio::test]
async fn alert_evaluator_readyz_returns_503_when_clickhouse_unavailable() {
    let app = test_app(disconnected_state("http://127.0.0.1:1"));

    let response = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/readyz")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responded");

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
#[ignore]
async fn alert_evaluator_readyz_returns_200_when_dependencies_reachable() {
    use std::path::Path;
    use testcontainers::{ImageExt, runners::AsyncRunner};
    use testcontainers_modules::{clickhouse::ClickHouse, postgres::Postgres};

    let pg = Postgres::default()
        .with_tag("19")
        .start()
        .await
        .expect("postgres started");
    let pg_port = pg.get_host_port_ipv4(5432).await.unwrap();
    let pg_url = observable_config::with_search_path(&format!(
        "postgres://postgres:postgres@127.0.0.1:{pg_port}/postgres"
    ));

    let ch = ClickHouse::default()
        .with_tag("26.11")
        .start()
        .await
        .expect("clickhouse started");
    let ch_port = ch.get_host_port_ipv4(8123).await.unwrap();

    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&pg_url)
        .await
        .expect("connect pg");

    let migrations_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("migrations/postgres");
    let mut entries: Vec<_> = std::fs::read_dir(&migrations_dir)
        .expect("migrations dir exists")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "sql"))
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let sql = std::fs::read_to_string(entry.path()).expect("readable migration");
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&pool)
            .await
            .expect("migration applied");
    }

    let state = AppState {
        db: pool,
        ch: clickhouse::Client::default()
            .with_url(format!("http://127.0.0.1:{ch_port}"))
            .with_compression(clickhouse::Compression::None),
        auth_service_url: "http://auth-service:4319".into(),
        http_client: reqwest::Client::new(),
        metrics: Arc::new(alert_evaluator::observability::AlertEvaluatorMetrics::new()),
        producer: None,
    };

    let response = test_app(state)
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/readyz")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responded");

    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn alert_evaluator_metrics_endpoint_exposes_prometheus_text() {
    let state = disconnected_state("http://127.0.0.1:1");
    state
        .metrics
        .evaluations_total
        .with_label_values(&["ok"])
        .inc();
    let app = Router::new()
        .route("/metrics", get(alert_evaluator::observability::metrics))
        .with_state(state);

    let response = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/metrics")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("router responded");

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["content-type"],
        "text/plain; version=0.0.4; charset=utf-8"
    );
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let body = String::from_utf8(bytes.to_vec()).expect("utf-8");
    assert!(body.contains("alert_evaluator_evaluations_total"), "{body}");
    assert!(
        body.contains("alert_evaluator_http_in_flight_requests"),
        "{body}"
    );
}
