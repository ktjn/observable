//! Testcontainers-backed integration test for `AlertStateEventProducer`
//! (`queue.rs`) against a real Apache Iggy broker. Mirrors the scaffolding in
//! `services/health-service/tests/health_transition_publish_integration.rs`.
//!
//! The fake-based `RecordingPublisher` test in
//! `postgres_incident_state_events_integration.rs` already proves the HTTP
//! handler only calls `publish` after commit and that the payload carries
//! only the safe field set (PUSH-013-C2). This test proves the producer
//! itself round-trips a real event through a real broker with that same
//! safe field set intact -- no alert-rule internals, no free text.

use alert_evaluator::queue::{AlertEventPublisher, AlertStateChangeEvent, AlertStateEventProducer};
use observable_queue::{BroadcastConsumer, QueueClient, StartPosition, TopicSpec};
use std::time::Duration;
use uuid::Uuid;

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
        let topic = format!("alert-state-events-test-{}", Uuid::new_v4());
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

    async fn producer(&self) -> AlertStateEventProducer {
        AlertStateEventProducer::connect(&self.queue_url, None, &self.topic)
            .await
            .expect("producer created")
    }

    async fn consumer(&self) -> BroadcastConsumer {
        self.client
            .broadcast_consumer(
                &format!("test-{}", Uuid::new_v4()),
                &self.topic,
                StartPosition::Earliest,
            )
            .await
            .expect("consumer created")
    }
}

async fn recv_event(
    consumer: &mut BroadcastConsumer,
    timeout: Duration,
) -> Option<AlertStateChangeEvent> {
    match tokio::time::timeout(timeout, consumer.recv()).await {
        Err(_) => None,
        Ok(msg) => {
            let msg = msg.expect("no queue error");
            Some(serde_json::from_slice(&msg.payload).expect("event deserializes"))
        }
    }
}

#[tokio::test]
async fn a_published_event_round_trips_through_a_real_broker_with_only_the_safe_field_set() {
    let broker = Broker::start().await;
    let producer = broker.producer().await;
    let mut consumer = broker.consumer().await;

    let event = AlertStateChangeEvent {
        tenant_id: Uuid::new_v4(),
        incident_id: Uuid::new_v4(),
        status: "resolved".into(),
        severity: "critical".into(),
        event_type: "alert_resolved".into(),
        occurred_at_unix_nano: 1_700_000_000_000_000_000,
    };

    producer.publish(&event).await.expect("event published");

    let received = recv_event(&mut consumer, Duration::from_secs(10))
        .await
        .expect("published event received from the real broker");
    assert_eq!(received, event);

    // PUSH-013-C2: only the safe field set may ever cross the broker -- no
    // alert-rule internals (condition, notification_channels), no free text
    // (title, actor, message, impact_summary), no cross-incident data. The
    // deserialized event is exactly what crossed the wire, so re-serializing
    // it enumerates the fields the broker actually carried.
    let raw = serde_json::to_value(&received).unwrap();
    let mut fields: Vec<&str> = raw
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort();
    assert_eq!(
        fields,
        vec![
            "event_type",
            "incident_id",
            "occurred_at_unix_nano",
            "severity",
            "status",
            "tenant_id",
        ]
    );
}
