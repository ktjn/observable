use domain::{LogRecord, MetricPoint, MetricSeries, Span, TelemetryWatermarkEvent};
use observable_queue::{BroadcastConsumer, QueueClient, StartPosition, TopicSpec};
use std::time::Duration;
use storage_writer::watermark::{
    TelemetryWatermarkProducer, WatermarkPublisher, coalesce_log_watermarks,
    coalesce_metric_watermarks, coalesce_span_watermarks, publish_watermarks_best_effort,
};
use uuid::Uuid;

async fn recv_event(
    consumer: &mut BroadcastConsumer,
    timeout: Duration,
) -> Option<TelemetryWatermarkEvent> {
    match tokio::time::timeout(timeout, consumer.recv()).await {
        Err(_) => None,
        Ok(msg) => {
            let msg = msg.expect("no queue error");
            Some(serde_json::from_slice(&msg.payload).expect("event deserializes"))
        }
    }
}

#[tokio::test]
async fn burst_of_telemetry_coalesces_to_single_watermark_per_signal_on_real_broker() {
    let queue_url = test_support::iggy::shared_url().await;
    let topic = format!("telemetry-watermarks-test-{}", Uuid::new_v4());
    let client = QueueClient::connect_url(queue_url, None)
        .await
        .expect("queue connected");
    client
        .ensure_topic(&TopicSpec::replicated(&topic, 1))
        .await
        .expect("topic created");

    let producer = TelemetryWatermarkProducer::connect(queue_url, None, &topic)
        .await
        .expect("producer created");
    let mut consumer = client
        .broadcast_consumer(
            &format!("test-{}", Uuid::new_v4()),
            &topic,
            StartPosition::Earliest,
        )
        .await
        .expect("consumer created");
    let tenant = Uuid::new_v4();

    let spans: Vec<Span> = (0..500u64)
        .map(|i| Span {
            tenant_id: tenant,
            service_name: if i % 2 == 0 {
                "checkout".into()
            } else {
                "payments".into()
            },
            start_time_unix_nano: 1_700_000_000_000_000_000 + i,
            end_time_unix_nano: 1_700_000_000_005_000_000 + i,
            ..Default::default()
        })
        .collect();

    let logs: Vec<LogRecord> = (0..300u64)
        .map(|i| LogRecord {
            tenant_id: tenant,
            service_name: "checkout".into(),
            timestamp_unix_nano: 1_700_000_000_010_000_000 + i,
            body: serde_json::json!({"secret": "never-disclosed-in-watermark"}),
            ..Default::default()
        })
        .collect();

    let series = vec![MetricSeries {
        tenant_id: tenant,
        service_name: "payments".into(),
        metric_name: "http.server.duration".into(),
        ..Default::default()
    }];
    let points: Vec<MetricPoint> = (0..400u64)
        .map(|i| MetricPoint {
            tenant_id: tenant,
            metric_name: "http.server.duration".into(),
            time_unix_nano: 1_700_000_000_020_000_000 + i,
            ..Default::default()
        })
        .collect();

    let span_wm = coalesce_span_watermarks(&spans);
    let log_wm = coalesce_log_watermarks(&logs);
    let metric_wm = coalesce_metric_watermarks(&series, &points);

    assert_eq!(span_wm.len(), 1);
    assert_eq!(log_wm.len(), 1);
    assert_eq!(metric_wm.len(), 1);

    let dyn_pub: &dyn WatermarkPublisher = &producer;
    publish_watermarks_best_effort(Some(dyn_pub), span_wm).await;
    publish_watermarks_best_effort(Some(dyn_pub), log_wm).await;
    publish_watermarks_best_effort(Some(dyn_pub), metric_wm).await;

    let first = recv_event(&mut consumer, Duration::from_secs(10))
        .await
        .expect("spans watermark received");
    assert_eq!(first.tenant_id, tenant);
    assert_eq!(first.signal, "spans");
    assert_eq!(first.coalesced_records, 500);
    assert_eq!(first.watermark_unix_nano, 1_700_000_000_005_000_499);
    assert_eq!(
        first.services,
        vec!["checkout".to_string(), "payments".to_string()]
    );

    let second = recv_event(&mut consumer, Duration::from_secs(10))
        .await
        .expect("logs watermark received");
    assert_eq!(second.tenant_id, tenant);
    assert_eq!(second.signal, "logs");
    assert_eq!(second.coalesced_records, 300);
    assert_eq!(second.watermark_unix_nano, 1_700_000_000_010_000_299);
    let raw_log_wm = serde_json::to_string(&second).unwrap();
    assert!(!raw_log_wm.contains("never-disclosed-in-watermark"));

    let third = recv_event(&mut consumer, Duration::from_secs(10))
        .await
        .expect("metrics watermark received");
    assert_eq!(third.tenant_id, tenant);
    assert_eq!(third.signal, "metrics");
    assert_eq!(third.coalesced_records, 400);
    assert_eq!(third.watermark_unix_nano, 1_700_000_000_020_000_399);
    assert_eq!(third.services, vec!["payments".to_string()]);

    assert!(
        recv_event(&mut consumer, Duration::from_secs(1))
            .await
            .is_none()
    );
    consumer.shutdown().await.expect("shutdown");
}
