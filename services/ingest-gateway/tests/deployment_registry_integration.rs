use domain::DeploymentMarkerEvent;
use ingest_gateway::deployment_registry::{DeploymentRegistry, run_consumer};
use observable_queue::{QueueClient, TopicSpec};
use std::time::Duration;
use uuid::Uuid;

#[tokio::test]
async fn consumer_applies_published_event_to_registry() {
    let queue_url = test_support::iggy::shared_url().await.to_string();
    let topic = format!("deployment-markers-{}", Uuid::new_v4());

    let client = QueueClient::connect_url(&queue_url, None)
        .await
        .expect("queue connect");
    client
        .ensure_topic(&TopicSpec::replicated(&topic, 1))
        .await
        .expect("topic ensured");

    let registry = DeploymentRegistry::new();
    let tenant_id = Uuid::new_v4();
    let deployment_id = Uuid::new_v4();

    let consumer_registry = registry.clone();
    let consumer_url = queue_url.clone();
    let consumer_topic = topic.clone();
    let consumer = tokio::spawn(async move {
        run_consumer(
            &consumer_url,
            None,
            "ingest-gateway-test",
            &consumer_topic,
            consumer_registry,
        )
        .await
    });

    let producer = client.producer(&topic).await.expect("producer created");
    let event = DeploymentMarkerEvent {
        deployment_id,
        tenant_id,
        service_name: "checkout".into(),
        environment: "production".into(),
        service_version: "v1.2.3".into(),
        status: "in_progress".into(),
        started_at_unix_nano: 1,
    };
    let payload = serde_json::to_vec(&event).expect("event serialises");
    producer
        .send(&tenant_id.to_string(), &payload)
        .await
        .expect("event delivered");

    let mut result = String::new();
    for _ in 0..40 {
        result = registry
            .lookup(tenant_id, "checkout", "production", "v1.2.3")
            .await;
        if !result.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    consumer.abort();
    assert_eq!(
        result,
        deployment_id.to_string(),
        "consumer must apply the published event to the registry"
    );
}
