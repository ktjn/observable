use domain::{LogRecord, NormalizedTelemetryBatch, Span};
use observable_queue::{QueueClient, TopicSpec};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use storage_writer::buffer::WriteBuffer;
use storage_writer::normalized_consumer::NormalizedConsumer;
use uuid::Uuid;

#[tokio::test]
async fn drains_queued_batches_without_waiting_one_flush_interval_per_message() {
    let ch = test_support::clickhouse::shared_client().await;
    let queue_url = test_support::iggy::shared_url().await;
    let client = QueueClient::connect_url(queue_url, None)
        .await
        .expect("queue connected");

    let topic = format!("telemetry-normalized-test-{}", Uuid::new_v4());
    client
        .ensure_topic(&TopicSpec::persisted(&topic, 1))
        .await
        .expect("topic created");

    let tenant_id = Uuid::new_v4();
    let now_ns = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let producer = client.producer(&topic).await.expect("producer created");
    let key = tenant_id.to_string();
    let message_count: usize = 20;
    for i in 0..message_count {
        let batch = NormalizedTelemetryBatch {
            spans: vec![Span {
                tenant_id,
                trace_id: format!("trace-{i:04}"),
                span_id: format!("span-{i:04}"),
                service_name: "otel-demo-test".into(),
                start_time_unix_nano: now_ns,
                end_time_unix_nano: now_ns + 1_000_000,
                duration_ns: 1_000_000,
                ..Default::default()
            }],
            logs: vec![LogRecord {
                tenant_id,
                log_id: Uuid::new_v4(),
                timestamp_unix_nano: now_ns,
                observed_timestamp_unix_nano: now_ns,
                service_name: "otel-demo-test".into(),
                body: format!("log-{i}").into(),
                ..Default::default()
            }],
            series: vec![],
            points: vec![],
        };
        let payload = serde_json::to_vec(&batch).unwrap();
        producer
            .send(&key, &payload)
            .await
            .expect("message published");
    }

    let buffer = WriteBuffer::new(ch.clone(), 1_000, Duration::from_secs(1));
    let group_id = format!("storage-writer-test-{}", Uuid::new_v4());
    let mut consumer = NormalizedConsumer::connect(queue_url, None, &group_id, &topic)
        .await
        .expect("consumer created");

    let handle = tokio::spawn(async move {
        let _ = consumer.run(&buffer).await;
    });

    let start = Instant::now();
    let deadline = Duration::from_secs(8);
    loop {
        let span_count: u64 = ch
            .query("SELECT count() FROM spans WHERE tenant_id = ?")
            .bind(tenant_id.to_string())
            .fetch_one()
            .await
            .unwrap_or(0);
        let log_count: u64 = ch
            .query("SELECT count() FROM logs WHERE tenant_id = ?")
            .bind(tenant_id.to_string())
            .fetch_one()
            .await
            .unwrap_or(0);

        if span_count == message_count as u64 && log_count == message_count as u64 {
            break;
        }
        if start.elapsed() > deadline {
            handle.abort();
            panic!(
                "expected {message_count} spans and logs within {deadline:?}, got spans={span_count}, logs={log_count}"
            );
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    handle.abort();
}
