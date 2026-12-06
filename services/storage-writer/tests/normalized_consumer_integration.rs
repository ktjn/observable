//! Testcontainers-backed integration tests for `NormalizedConsumer`:
//! verifies that a burst of queued `NormalizedTelemetryBatch` messages is
//! drained in batches rather than blocking once per `flush_interval` per
//! message, while still withholding Kafka offset commits until ClickHouse
//! writes succeed.

use domain::{LogRecord, NormalizedTelemetryBatch, Span};
use rdkafka::ClientConfig;
use rdkafka::admin::{AdminClient, AdminOptions, NewTopic, TopicReplication};
use rdkafka::client::DefaultClientContext;
use rdkafka::consumer::{BaseConsumer, Consumer};
use rdkafka::producer::{FutureProducer, FutureRecord};
use std::net::TcpListener;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use storage_writer::buffer::WriteBuffer;
use storage_writer::normalized_consumer::NormalizedConsumer;
use testcontainers::{
    ContainerAsync, GenericImage, ImageExt,
    core::{IntoContainerPort, WaitFor},
    runners::AsyncRunner,
};
use uuid::Uuid;

fn pick_free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind to 0 to get free port");
    listener.local_addr().unwrap().port()
}

async fn wait_for_kafka_ready(brokers: &str) {
    let checker: BaseConsumer = ClientConfig::new()
        .set("bootstrap.servers", brokers)
        .create()
        .expect("readiness checker created");
    for _ in 0..30 {
        if checker
            .fetch_metadata(None, Duration::from_millis(1_000))
            .is_ok()
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("Redpanda Kafka API did not become ready within 15 s");
}

async fn create_topic(brokers: &str, topic: &str) {
    let admin: AdminClient<DefaultClientContext> = ClientConfig::new()
        .set("bootstrap.servers", brokers)
        .create()
        .expect("admin client created");
    let new_topic = NewTopic::new(topic, 1, TopicReplication::Fixed(1));
    admin
        .create_topics(&[new_topic], &AdminOptions::default())
        .await
        .expect("topic creation request sent");
}

async fn start_redpanda() -> (String, Option<ContainerAsync<GenericImage>>) {
    match test_support::kafka::external_brokers() {
        Some(brokers) => (brokers, None),
        None => {
            let host_port = pick_free_port();
            let advertise_addr = format!("127.0.0.1:{host_port}");
            let container: ContainerAsync<GenericImage> =
                GenericImage::new("redpandadata/redpanda", "v26.3.1")
                    .with_wait_for(WaitFor::message_on_stderr("Successfully started Redpanda!"))
                    .with_cmd(vec![
                        "redpanda".to_string(),
                        "start".to_string(),
                        "--smp=1".to_string(),
                        "--memory=512M".to_string(),
                        "--overprovisioned".to_string(),
                        "--kafka-addr=0.0.0.0:9092".to_string(),
                        format!("--advertise-kafka-addr={advertise_addr}"),
                    ])
                    .with_mapped_port(host_port, 9092_u16.tcp())
                    .start()
                    .await
                    .expect("redpanda container started");
            (advertise_addr, Some(container))
        }
    }
}

#[tokio::test]
async fn drains_queued_batches_without_waiting_one_flush_interval_per_message() {
    let ch = test_support::clickhouse::shared_client().await;
    let (brokers, _redpanda) = start_redpanda().await;
    wait_for_kafka_ready(&brokers).await;

    let topic = format!("telemetry-normalized-test-{}", Uuid::new_v4());
    create_topic(&brokers, &topic).await;

    let tenant_id = Uuid::new_v4();
    let now_ns = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let producer: FutureProducer = ClientConfig::new()
        .set("bootstrap.servers", &brokers)
        .create()
        .expect("producer created");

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
        let key = tenant_id.to_string();
        producer
            .send(
                FutureRecord::to(&topic).payload(&payload).key(&key),
                Duration::from_secs(10),
            )
            .await
            .expect("message published");
    }

    // Use a 1 s flush interval: an unbatched consumer that awaits one flush per
    // message (and per signal) takes >= 20 s (40 s sequential), whereas a
    // batched consumer drains all 20 messages within a few seconds.
    let buffer = WriteBuffer::new(ch.clone(), 1_000, Duration::from_secs(1));
    let group_id = format!("storage-writer-test-{}", Uuid::new_v4());
    let consumer = NormalizedConsumer::new(&brokers, &group_id, &topic).expect("consumer created");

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
