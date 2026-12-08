use domain::{EnvelopePayload, TelemetryEnvelope};
use observable_queue::{QueueClient, TopicSpec};
use std::time::Duration;
use test_support::iggy::IsolatedIggy;
use uuid::Uuid;

#[tokio::test]
async fn iggy_container_preserves_tenant_id_and_payload_across_queue_boundary() {
    let queue_url = test_support::iggy::shared_url().await;
    let client = QueueClient::connect_url(queue_url, None)
        .await
        .expect("queue connected");

    let topic = format!("test-{}", Uuid::new_v4());
    client
        .ensure_topic(&TopicSpec::persisted(&topic, 1))
        .await
        .expect("topic created");

    let tenant_id = Uuid::new_v4();
    let envelope_id = Uuid::new_v4();
    let envelope = TelemetryEnvelope {
        envelope_id,
        tenant_id,
        environment: "testbench".to_string(),
        received_at_unix_nano: 1_700_000_000_000_000_000_u64,
        payload: EnvelopePayload::Spans(vec![]),
    };
    let payload_bytes = serde_json::to_vec(&envelope).expect("envelope serialised");

    let producer = client.producer(&topic).await.expect("producer created");
    producer
        .send(&tenant_id.to_string(), &payload_bytes)
        .await
        .expect("message delivered");

    let mut consumer = client
        .durable_consumer(&format!("test-group-{}", Uuid::new_v4()), &topic)
        .await
        .expect("consumer created");

    let msg = tokio::time::timeout(Duration::from_secs(15), consumer.recv())
        .await
        .expect("message received within timeout")
        .expect("no queue error");
    consumer.commit(msg.checkpoint()).await.expect("committed");
    consumer.shutdown().await.expect("shutdown");

    let received: TelemetryEnvelope =
        serde_json::from_slice(&msg.payload).expect("envelope deserialised");

    assert_eq!(
        received.tenant_id, tenant_id,
        "tenant_id must survive the queue round-trip"
    );
    assert_eq!(
        received.envelope_id, envelope_id,
        "envelope_id must be preserved across the queue boundary"
    );
    assert_eq!(
        msg.payload.len(),
        payload_bytes.len(),
        "serialised payload length must be identical"
    );
}

#[tokio::test]
async fn queue_consumer_survives_broker_transport_loss_and_resumes_delivery() {
    let iggy = IsolatedIggy::start().await;
    let queue_url = iggy.tcp_url().to_string();
    let topic = format!("consumer-reconnect-{}", Uuid::new_v4());

    let client = QueueClient::connect_url(&queue_url, None)
        .await
        .expect("connected");
    client
        .ensure_topic(&TopicSpec::persisted(&topic, 1))
        .await
        .expect("topic created");

    let mut consumer = stream_processor::consumer::QueueConsumer::connect(
        &queue_url,
        None,
        "reconnect-test",
        &topic,
    )
    .await
    .expect("consumer created");
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut tasks = tokio::task::JoinSet::new();
    tasks.spawn(async move {
        consumer
            .run_batch(1, Duration::from_millis(100), move |batch| {
                let tx = tx.clone();
                async move {
                    tx.send(batch).expect("test receiver alive");
                    Ok(())
                }
            })
            .await
    });

    let producer = client.producer(&topic).await.expect("producer created");
    let first = TelemetryEnvelope {
        envelope_id: Uuid::new_v4(),
        tenant_id: Uuid::new_v4(),
        environment: "reconnect".into(),
        received_at_unix_nano: 0,
        payload: EnvelopePayload::Spans(vec![]),
    };
    let bytes = serde_json::to_vec(&first).expect("serialize first envelope");
    producer
        .send("before", &bytes)
        .await
        .expect("baseline delivered to broker");
    let received = tokio::time::timeout(Duration::from_secs(15), rx.recv())
        .await
        .expect("baseline consumed within timeout")
        .expect("consumer channel open");
    assert_eq!(received[0].envelope_id, first.envelope_id);

    iggy.kill_and_restart().await;
    let exited = tokio::time::timeout(Duration::from_secs(2), tasks.join_next()).await;
    assert!(
        exited.is_err(),
        "consumer must remain alive across broker transport loss: {exited:?}"
    );

    let recovery_client = QueueClient::connect_url(&queue_url, None)
        .await
        .expect("reconnect producer client");
    let recovery_producer = recovery_client
        .producer(&topic)
        .await
        .expect("recovery producer");
    let second = TelemetryEnvelope {
        envelope_id: Uuid::new_v4(),
        ..first
    };
    let bytes = serde_json::to_vec(&second).expect("serialize second envelope");
    recovery_producer
        .send("after", &bytes)
        .await
        .expect("recovery delivered to broker");
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let received = rx.recv().await.expect("consumer channel open");
            assert_eq!(received.len(), 1);
            assert_eq!(received[0].tenant_id, second.tenant_id);
            if received[0].envelope_id == second.envelope_id {
                break;
            }
            assert_eq!(received[0].envelope_id, first.envelope_id);
        }
    })
    .await
    .expect("same consumer resumes after broker restart");
    tasks.abort_all();
    while tasks.join_next().await.is_some() {}
}

#[tokio::test]
async fn normalized_producer_splits_batch_larger_than_broker_message_limit() {
    let queue_url = test_support::iggy::shared_url().await;
    let topic = format!("normalized-chunking-{}", Uuid::new_v4());

    let tenant_id = Uuid::new_v4();
    let pad = "x".repeat(1_000);
    let batch = domain::NormalizedTelemetryBatch {
        spans: (0..1_000)
            .map(|i| domain::Span {
                tenant_id,
                span_id: format!("{i:016x}"),
                attributes: std::collections::HashMap::from([(
                    "pad".to_string(),
                    serde_json::json!(pad),
                )]),
                ..Default::default()
            })
            .collect(),
        logs: (0..1_000)
            .map(|_| domain::LogRecord {
                tenant_id,
                body: serde_json::json!(pad),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    let whole = serde_json::to_vec(&batch).expect("batch serialised");
    assert!(
        whole.len() > 1_048_576,
        "fixture must exceed the 1 MiB message budget"
    );

    let producer =
        stream_processor::normalized_producer::NormalizedProducer::connect(queue_url, None, &topic)
            .await
            .expect("producer created");
    producer
        .publish(&batch, "k")
        .await
        .expect("published in chunks");

    let client = QueueClient::connect_url(queue_url, None)
        .await
        .expect("queue connected");
    let mut consumer = client
        .durable_consumer(&format!("chunking-{}", Uuid::new_v4()), &topic)
        .await
        .expect("consumer created");
    let (mut spans, mut logs, mut records) = (Vec::new(), 0, 0);
    while spans.len() < 1_000 || logs < 1_000 {
        let msg = tokio::time::timeout(Duration::from_secs(15), consumer.recv())
            .await
            .expect("chunk received within timeout")
            .expect("no queue error");
        assert!(msg.payload.len() <= domain::chunk::MAX_QUEUE_MESSAGE_BYTES);
        let part: domain::NormalizedTelemetryBatch =
            serde_json::from_slice(&msg.payload).expect("chunk deserialised");
        assert!(part.spans.iter().all(|s| s.tenant_id == tenant_id));
        spans.extend(part.spans.into_iter().map(|s| s.span_id));
        logs += part.logs.len();
        records += 1;
        consumer.commit(msg.checkpoint()).await.expect("committed");
    }
    consumer.shutdown().await.expect("shutdown");

    assert!(records > 1, "batch must be split into several records");
    let want: Vec<String> = (0..1_000).map(|i| format!("{i:016x}")).collect();
    assert_eq!(spans, want, "every span delivered once, in order");
    assert_eq!(logs, 1_000);
}
