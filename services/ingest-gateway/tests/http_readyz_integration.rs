use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
    routing::get,
};
use ingest_gateway::readyz::{IngestGatewayProbeState, readyz};
use tower::ServiceExt;

fn test_probe_app(queue_url: &str) -> Router {
    let probe_state = IngestGatewayProbeState {
        queue_url: queue_url.to_string(),
        metrics_registry: None,
    };
    Router::new()
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(readyz))
        .with_state(probe_state)
}

#[tokio::test]
async fn ingest_gateway_readyz_returns_503_when_queue_unavailable() {
    let app = test_probe_app("iggy://iggy:iggy@127.0.0.1:1");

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
async fn ingest_gateway_readyz_returns_200_when_queue_reachable() {
    let queue_url = test_support::iggy::shared_url().await;
    let app = test_probe_app(queue_url);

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

    assert_eq!(response.status(), StatusCode::OK);
}
