//! PUSH-012: the health provider must publish a `health.transitions.v1` change event only
//! after a health-state transition is query-visible (committed to `health.transitions` by
//! `assessment::persist`), and the event must never carry data gated behind a per-condition
//! `health.evidence`/`health.rule` authorization check that the subscription manager has not
//! itself re-checked.

mod common;

use chrono::Duration as ChronoDuration;
use common::{Harness, inputs_for, ns_ago, view};
use health_service::ports::{EvidenceTimes, TelemetryIdentity};
use health_service::queue::{HealthEventProducer, HealthTransitionEvent};
use observable_queue::{BroadcastConsumer, QueueClient, StartPosition, TopicSpec};
use std::sync::Arc;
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
        let topic = format!("health-transitions-test-{}", Uuid::new_v4());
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

    async fn producer(&self) -> HealthEventProducer {
        HealthEventProducer::connect(&self.queue_url, None, &self.topic)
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

fn identity(name: &str, env: &str) -> TelemetryIdentity {
    TelemetryIdentity {
        service_name: name.into(),
        environment: env.into(),
    }
}

async fn recv_event(
    consumer: &mut BroadcastConsumer,
    timeout: Duration,
) -> Option<HealthTransitionEvent> {
    match tokio::time::timeout(timeout, consumer.recv()).await {
        Err(_) => None,
        Ok(msg) => {
            let msg = msg.expect("no queue error");
            Some(serde_json::from_slice(&msg.payload).expect("event deserializes"))
        }
    }
}

#[tokio::test]
async fn a_superseded_evaluation_never_publishes_an_event() {
    let broker = Broker::start().await;
    let mut h = Harness::start().await;
    h.state.producer = Some(Arc::new(broker.producer().await));
    let mut consumer = broker.consumer().await;

    // Seed one successful transition first so the second, older evaluation is superseded
    // (not stored), which must not publish anything either.
    let id = Uuid::new_v4();
    h.services.put(h.tenant, view(id, "live", "internal"));
    h.evidence.record(
        h.tenant,
        &identity("checkout", "prod"),
        EvidenceTimes {
            traces: Some(ns_ago(10)),
            ..Default::default()
        },
    );
    h.inputs
        .set(h.tenant, vec![inputs_for(id, "checkout", "live")]);
    let first = health_service::assessment::evaluate_all(
        &h.state.db,
        &h.inputs,
        &h.evidence,
        h.state.producer.as_deref(),
    )
    .await;
    assert_eq!(first.stored, 2, "both environment classes evaluate");
    // Drain the two events the successful pass legitimately published, so the superseded
    // pass below is observed against an empty topic.
    for _ in 0..2 {
        assert!(
            recv_event(&mut consumer, Duration::from_secs(10))
                .await
                .is_some(),
            "expected the seeding pass's own events to arrive"
        );
    }

    // Re-run with an evaluation timestamp from the past: `persist` rejects it as stale
    // (`evaluated_at` older than what is stored), so nothing commits and nothing publishes.
    let rule = health_service::assessment::current_rule(&h.state.db, h.tenant)
        .await
        .unwrap()
        .unwrap();
    let ids = vec![identity("checkout", "prod")];
    let stale_snapshot = health_service::assessment::Snapshot {
        tenant_id: h.tenant,
        service_id: id,
        environment_class: health_service::ports::EnvironmentClass::Production,
        rule_id: rule.rule_id.clone(),
        rule_revision: rule.revision,
        scope_key: health_service::assessment::scope_key(&ids),
        identities: ids,
        conditions: vec![health_service::assessment::ConditionEvidence::presence(
            "any",
            "internal",
            Some(chrono::Utc::now() - ChronoDuration::seconds(600)),
        )],
        freshness_seconds: rule.freshness_seconds,
        evaluated_at: chrono::Utc::now() - ChronoDuration::seconds(600),
    };
    let stored = health_service::assessment::persist(&h.state.db, &stale_snapshot)
        .await
        .unwrap();
    assert!(
        !stored,
        "an older evaluated_at must not overwrite a newer one"
    );

    assert!(
        recv_event(&mut consumer, Duration::from_secs(3))
            .await
            .is_none(),
        "a write that never commits (superseded) must never publish an event"
    );
    consumer.shutdown().await.expect("shutdown");
}

#[tokio::test]
async fn a_committed_transition_publishes_the_query_visible_state_and_nothing_restricted() {
    let broker = Broker::start().await;
    let mut h = Harness::start().await;
    h.state.producer = Some(Arc::new(broker.producer().await));
    let mut consumer = broker.consumer().await;

    let id = Uuid::new_v4();
    h.services.put(h.tenant, view(id, "live", "internal"));
    h.evidence.record(
        h.tenant,
        &identity("checkout", "prod"),
        EvidenceTimes {
            traces: Some(ns_ago(10)),
            ..Default::default()
        },
    );
    h.inputs
        .set(h.tenant, vec![inputs_for(id, "checkout", "live")]);

    let summary = h.evaluate().await;
    assert_eq!(summary.stored, 2);

    let mut seen_production = false;
    for _ in 0..2 {
        let event = recv_event(&mut consumer, Duration::from_secs(10))
            .await
            .expect("committed transition publishes an event");
        assert_eq!(event.tenant_id, h.tenant);
        assert_eq!(event.service_id, id);

        // The event's (tenant, service, class, state) must match exactly what the
        // already-committed, query-visible read discloses -- never a pre-commit hint.
        let (_, body, raw) = h.health(id, &event.environment_class, "member").await;
        assert_eq!(body["state"], serde_json::json!(event.state), "{raw}");

        if event.environment_class == "production" {
            seen_production = true;
            assert_eq!(event.state, "normal");
            assert_eq!(event.evidence_status, "current");
        } else {
            assert_eq!(event.environment_class, "non_production");
            assert_eq!(event.state, "unknown");
            assert_eq!(event.evidence_status, "missing");
        }

        // The payload must not leak anything gated behind a separate `health.evidence` or
        // `health.rule` authorization check (conditions, rule identity, raw service
        // bindings) -- only the tenant/service/class-scoped state the caller already sees
        // once authorized for `health.assessment`.
        let v = serde_json::to_value(&event).unwrap();
        for restricted in [
            "conditions",
            "rule_id",
            "rule_revision",
            "identities",
            "scope_key",
        ] {
            assert!(
                v.get(restricted).is_none(),
                "leaked restricted field {restricted}"
            );
        }
    }
    assert!(seen_production, "expected a production-class event");
    consumer.shutdown().await.expect("shutdown");
}
