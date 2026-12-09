//! End-to-end proof that a provider event published to a real Apache Iggy
//! broker reaches an open SSE subscription (PUSH-018), using the same
//! shared Iggy test-support scaffolding as the provider-side publish tests
//! (`health-service/tests/health_transition_publish_integration.rs`).
//!
//! The in-process fan-out itself is covered by the much faster
//! `tests/it/subscriptions_integration.rs`; what is only verifiable here is the
//! consumer wiring: topic subscription, payload parsing against the real wire
//! contract, and hand-off into the per-connection stream.

use std::sync::Arc;
use std::time::Duration;

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
    routing::get,
};
use domain::DeploymentMarkerEvent;
use observable_queue::{QueueClient, QueueProducer, TopicSpec};
use query_api::{
    middleware::auth::require_tenant,
    planner::QueryPlanner,
    review::ReviewProviders,
    subscriptions::{
        events::ProviderTopic,
        hub::{SubscriptionConfig, SubscriptionHub},
    },
    traces::AppState,
};
use serde_json::json;
use tokio_stream::StreamExt;
use tower::ServiceExt;
use uuid::Uuid;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path},
};

struct Broker {
    queue_url: String,
    client: QueueClient,
    topic: String,
}

impl Broker {
    async fn start() -> Self {
        let queue_url = test_support::iggy::shared_url().await.to_string();
        let client = QueueClient::connect_url(&queue_url, None)
            .await
            .expect("queue connected");
        let topic = format!("deployment-markers-sse-test-{}", Uuid::new_v4());
        client
            .ensure_topic(&TopicSpec::replicated(&topic, 1))
            .await
            .expect("topic created");
        Self {
            queue_url,
            client,
            topic,
        }
    }

    async fn producer(&self) -> QueueProducer {
        self.client
            .producer(&self.topic)
            .await
            .expect("producer created")
    }
}

/// Publishes a `deployment.markers.v1` message exactly as admin-service's
/// `DeploymentEventProducer` does: the shared `domain` contract as JSON, keyed by
/// tenant so a tenant's events stay ordered on one partition.
async fn publish(producer: &QueueProducer, event: &DeploymentMarkerEvent) {
    let payload = serde_json::to_vec(event).expect("event serializes");
    let key = event.tenant_id.to_string();
    producer
        .send(&key, &payload)
        .await
        .expect("message delivered to broker");
}

#[tokio::test]
async fn a_deployment_marker_published_to_the_broker_reaches_an_open_subscription() {
    let broker = Broker::start().await;
    let tenant = Uuid::new_v4();

    let auth = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/internal/validate-session"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "user_id": Uuid::new_v4().to_string(),
            "tenant_id": tenant.to_string(),
            "role": "viewer",
        })))
        .mount(&auth)
        .await;

    let providers = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/alerting-enrichment"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [{ "service_name": "checkout", "active_alert_count": 0, "slo_breaching": false }],
        })))
        .mount(&providers)
        .await;
    Mock::given(method("GET"))
        .and(path("/internal/deployment-enrichment"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [{ "service_name": "checkout", "latest_deployment": "v1.0.0" }],
        })))
        .mount(&providers)
        .await;

    let hub = SubscriptionHub::new(SubscriptionConfig::default());
    hub.spawn_consumer(
        &broker.queue_url,
        None,
        ProviderTopic::DeploymentMarkers,
        &broker.topic,
    )
    .await
    .expect("consumer subscribed to the provider topic");

    let auth_url = auth.uri();
    let app = Router::new()
        .route(
            "/v1/ui/subscriptions/events",
            get(query_api::subscriptions::stream::subscribe_events),
        )
        .layer(axum::Extension(hub))
        .layer(axum::Extension(ReviewProviders::disabled()))
        .layer(axum::middleware::from_fn(require_tenant))
        .layer(axum::Extension(Arc::new(auth_url.clone())))
        .layer(axum::Extension(reqwest::Client::new()))
        .with_state(AppState {
            ch: clickhouse::Client::default().with_url("http://127.0.0.1:19999"),
            planner: Arc::new(QueryPlanner),
            llm: None,
            auth_service_url: auth_url,
            metrics: Arc::new(query_api::observability::QueryApiMetrics::new()),
            sessions: query_api::nlq_session::NlqSessionStore::default(),
            admin_service_url: providers.uri(),
            alert_evaluator_url: providers.uri(),
            internal_service_token: "test-internal-token".into(),
            http_client: reqwest::Client::new(),
        });

    let views = r#"[{"viewId":"status","query":{"kind":"service-status"}}]"#;
    let encoded: String = views
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect();

    let response = app
        .oneshot(
            Request::builder()
                .uri(format!("/v1/ui/subscriptions/events?views={encoded}"))
                .header(header::COOKIE, "session=valid-token")
                .header(header::ACCEPT, "text/event-stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let mut stream = response.into_body().into_data_stream();
    let mut buffer = String::new();

    // Read the authorized snapshot first.
    let snapshot = read_frame(&mut stream, &mut buffer)
        .await
        .expect("a snapshot frame");
    assert!(
        snapshot.contains("event: snapshot") || snapshot.contains("event:snapshot"),
        "expected a snapshot first, got: {snapshot}"
    );

    // Consumers start at the log's end, so republish until the running consumer
    // has joined the group and observed one. Each attempt carries a newer
    // `started_at`, so the view's watermark accepts whichever arrives first.
    let producer = broker.producer().await;
    let delta = {
        let mut found = None;
        for attempt in 0..20u64 {
            publish(
                &producer,
                &DeploymentMarkerEvent {
                    deployment_id: Uuid::new_v4(),
                    tenant_id: tenant,
                    service_name: "checkout".into(),
                    environment: "production".into(),
                    service_version: "v2.0.0".into(),
                    status: "success".into(),
                    started_at_unix_nano: 1_000 + attempt,
                },
            )
            .await;
            if let Ok(Some(frame)) =
                tokio::time::timeout(Duration::from_secs(2), read_frame(&mut stream, &mut buffer))
                    .await
            {
                found = Some(frame);
                break;
            }
        }
        found.expect("a broker-published deployment marker must reach the open subscription")
    };

    assert!(
        delta.contains("event: delta"),
        "expected a pass-through delta, got: {delta}"
    );
    assert!(
        delta.contains("\"latest_deployment\":\"v2.0.0\""),
        "the delta must carry the published version: {delta}"
    );
    assert!(
        delta.contains("\"viewId\":\"status\""),
        "the delta must be tagged with its view: {delta}"
    );
}

async fn build_replica_app(
    queue_url: &str,
    topic: &str,
    auth_url: &str,
    providers_url: &str,
) -> Router {
    let hub = SubscriptionHub::new(SubscriptionConfig::default());
    hub.spawn_consumer(queue_url, None, ProviderTopic::DeploymentMarkers, topic)
        .await
        .expect("replica consumer subscribed to the provider topic");

    Router::new()
        .route(
            "/v1/ui/subscriptions/events",
            get(query_api::subscriptions::stream::subscribe_events),
        )
        .layer(axum::Extension(hub))
        .layer(axum::Extension(ReviewProviders::disabled()))
        .layer(axum::middleware::from_fn(require_tenant))
        .layer(axum::Extension(Arc::new(auth_url.to_string())))
        .layer(axum::Extension(reqwest::Client::new()))
        .with_state(AppState {
            ch: clickhouse::Client::default().with_url("http://127.0.0.1:19999"),
            planner: Arc::new(QueryPlanner),
            llm: None,
            auth_service_url: auth_url.to_string(),
            metrics: Arc::new(query_api::observability::QueryApiMetrics::new()),
            sessions: query_api::nlq_session::NlqSessionStore::default(),
            admin_service_url: providers_url.to_string(),
            alert_evaluator_url: providers_url.to_string(),
            internal_service_token: "test-internal-token".into(),
            http_client: reqwest::Client::new(),
        })
}

fn extract_frame_id(frame: &str) -> Option<String> {
    frame
        .lines()
        .find_map(|line| line.strip_prefix("id:").map(|rest| rest.trim().to_string()))
}

#[tokio::test]
async fn multi_replica_fanout_and_cross_replica_reconnect_without_sticky_sessions() {
    let broker = Broker::start().await;
    let tenant = Uuid::new_v4();

    let auth = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/internal/validate-session"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "user_id": Uuid::new_v4().to_string(),
            "tenant_id": tenant.to_string(),
            "role": "viewer",
        })))
        .mount(&auth)
        .await;

    let providers = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/alerting-enrichment"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [{ "service_name": "checkout", "active_alert_count": 0, "slo_breaching": false }],
        })))
        .mount(&providers)
        .await;
    Mock::given(method("GET"))
        .and(path("/internal/deployment-enrichment"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [{ "service_name": "checkout", "latest_deployment": "v1.0.0" }],
        })))
        .mount(&providers)
        .await;

    let replica_a = build_replica_app(
        &broker.queue_url,
        &broker.topic,
        &auth.uri(),
        &providers.uri(),
    )
    .await;
    let replica_b = build_replica_app(
        &broker.queue_url,
        &broker.topic,
        &auth.uri(),
        &providers.uri(),
    )
    .await;

    let views = r#"[{"viewId":"status","query":{"kind":"service-status"}}]"#;
    let encoded: String = views
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect();
    let uri = format!("/v1/ui/subscriptions/events?views={encoded}");

    let resp_a = replica_a
        .clone()
        .oneshot(
            Request::builder()
                .uri(&uri)
                .header(header::COOKIE, "session=valid-token")
                .header(header::ACCEPT, "text/event-stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_a.status(), StatusCode::OK);
    let mut stream_a = resp_a.into_body().into_data_stream();
    let mut buf_a = String::new();
    let snap_a = read_frame(&mut stream_a, &mut buf_a)
        .await
        .expect("replica A snapshot");
    assert!(snap_a.contains("event: snapshot"), "got: {snap_a}");

    let resp_b = replica_b
        .clone()
        .oneshot(
            Request::builder()
                .uri(&uri)
                .header(header::COOKIE, "session=valid-token")
                .header(header::ACCEPT, "text/event-stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_b.status(), StatusCode::OK);
    let mut stream_b = resp_b.into_body().into_data_stream();
    let mut buf_b = String::new();
    let snap_b = read_frame(&mut stream_b, &mut buf_b)
        .await
        .expect("replica B snapshot");
    assert!(snap_b.contains("event: snapshot"), "got: {snap_b}");

    let producer = broker.producer().await;
    let mut delta_a = None;
    let mut delta_b = None;
    for attempt in 0..25u64 {
        publish(
            &producer,
            &DeploymentMarkerEvent {
                deployment_id: Uuid::new_v4(),
                tenant_id: tenant,
                service_name: "checkout".into(),
                environment: "production".into(),
                service_version: "v2.0.0".into(),
                status: "success".into(),
                started_at_unix_nano: 2_000 + attempt,
            },
        )
        .await;
        if delta_a.is_none()
            && let Ok(Some(frame)) = tokio::time::timeout(
                Duration::from_millis(800),
                read_frame(&mut stream_a, &mut buf_a),
            )
            .await
        {
            delta_a = Some(frame);
        }
        if delta_b.is_none()
            && let Ok(Some(frame)) = tokio::time::timeout(
                Duration::from_millis(800),
                read_frame(&mut stream_b, &mut buf_b),
            )
            .await
        {
            delta_b = Some(frame);
        }
        if delta_a.is_some() && delta_b.is_some() {
            break;
        }
    }

    let delta_a = delta_a.expect("replica A must receive broker fan-out delta");
    let delta_b = delta_b.expect("replica B must receive broker fan-out delta");
    assert!(delta_a.contains("event: delta") && delta_a.contains("\"v2.0.0\""));
    assert!(delta_b.contains("event: delta") && delta_b.contains("\"v2.0.0\""));

    let last_id_from_a =
        extract_frame_id(&delta_a).expect("delta frame on replica A carries an id");
    drop(stream_a);

    // Non-sticky reconnect: client that was on replica A reconnects to replica B
    // carrying replica A's Last-Event-ID. Replica B has no shared state with A,
    // so it emits reset (cursor_unavailable) followed by a fresh authorized snapshot.
    let reconnect_resp = replica_b
        .oneshot(
            Request::builder()
                .uri(&uri)
                .header(header::COOKIE, "session=valid-token")
                .header(header::ACCEPT, "text/event-stream")
                .header("last-event-id", last_id_from_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reconnect_resp.status(), StatusCode::OK);
    let mut reconnect_stream = reconnect_resp.into_body().into_data_stream();
    let mut reconnect_buf = String::new();

    let first = read_frame(&mut reconnect_stream, &mut reconnect_buf)
        .await
        .expect("reset frame on cross-replica reconnect");
    assert!(
        first.contains("event: reset") && first.contains("cursor_unavailable"),
        "expected reset(cursor_unavailable), got: {first}"
    );

    let second = read_frame(&mut reconnect_stream, &mut reconnect_buf)
        .await
        .expect("fresh snapshot frame on cross-replica reconnect");
    assert!(
        second.contains("event: snapshot") && second.contains("\"viewId\":\"status\""),
        "expected fresh snapshot after cross-replica reset, got: {second}"
    );
}

/// Reads bytes until one complete SSE frame (terminated by a blank line) is
/// available, returning it. Heartbeat comments are skipped.
async fn read_frame(
    stream: &mut axum::body::BodyDataStream,
    buffer: &mut String,
) -> Option<String> {
    loop {
        if let Some(split) = buffer.find("\n\n") {
            let raw = buffer[..split].to_string();
            *buffer = buffer[split + 2..].to_string();
            if raw.lines().any(|l| l.starts_with("event:")) {
                return Some(raw);
            }
            continue;
        }
        match stream.next().await {
            None | Some(Err(_)) => return None,
            Some(Ok(chunk)) => buffer.push_str(&String::from_utf8_lossy(&chunk)),
        }
    }
}
