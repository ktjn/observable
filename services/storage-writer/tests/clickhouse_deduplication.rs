use storage_writer::spans::insert_spans;
use uuid::Uuid;

#[tokio::test]
async fn metric_series_upgrade_preserves_existing_hosts_and_survives_replay() {
    let root = test_support::clickhouse::root_client().await;
    let database = format!("metrics_{}", Uuid::new_v4().simple());
    root.query(&format!("CREATE DATABASE {database}"))
        .execute()
        .await
        .unwrap();
    let ch = root.with_database(&database);
    let schema = include_str!("../../../migrations/clickhouse/003_create_metrics.sql");
    for statement in schema.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        ch.query(&statement.replace("observable.", &format!("{database}.")))
            .execute()
            .await
            .unwrap();
    }
    ch.query("SYSTEM STOP MERGES metric_series")
        .execute()
        .await
        .unwrap();
    let tenant = Uuid::new_v4();
    for host in ["a", "b"] {
        ch.query("INSERT INTO metric_series (tenant_id, metric_series_id, metric_name, metric_type, resource_attributes, service_name)
                  SELECT ?, generateUUIDv4(), 'memory', 'gauge', ?, 'checkout'")
            .bind(tenant)
            .bind(serde_json::json!({"host.name": host}).to_string())
            .execute()
            .await
            .unwrap();
    }
    let table_uuid = async || {
        ch.query("SELECT toString(uuid) FROM system.tables WHERE database = ? AND name = 'metric_series'")
            .bind(&database)
            .fetch_one::<String>()
            .await
            .unwrap()
    };
    let original = table_uuid().await;
    test_support::clickhouse::apply_migrations_in(&database).await;
    let upgraded = table_uuid().await;
    assert_ne!(original, upgraded);
    test_support::clickhouse::apply_migrations_in(&database).await;
    assert_eq!(upgraded, table_uuid().await);
    ch.query("OPTIMIZE TABLE metric_series FINAL")
        .execute()
        .await
        .unwrap();
    let resources = ch
        .query("SELECT resource_attributes FROM metric_series ORDER BY resource_attributes")
        .fetch_all::<String>()
        .await
        .unwrap();
    assert_eq!(resources, [r#"{"host.name":"a"}"#, r#"{"host.name":"b"}"#]);
    ch.query(&format!("DROP DATABASE {database}"))
        .execute()
        .await
        .unwrap();
}

#[tokio::test]
async fn inserts_all_telemetry_tables_and_deduplicates_retries() {
    let ch = test_support::clickhouse::shared_client().await;

    let tenant_id = Uuid::new_v4();
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;

    let span = domain::Span {
        tenant_id,
        trace_id: "test-trace-events".into(),
        span_id: "span-with-events".into(),
        start_time_unix_nano: now_ns,
        end_time_unix_nano: now_ns + 1_000_000,
        duration_ns: 1_000_000,
        events: vec![
            domain::SpanEvent {
                tenant_id,
                trace_id: "test-trace-events".into(),
                span_id: "span-with-events".into(),
                event_index: 0,
                name: "exception".into(),
                timestamp_unix_nano: now_ns + 500_000,
                attributes: std::collections::HashMap::new(),
            },
            domain::SpanEvent {
                tenant_id,
                trace_id: "test-trace-events".into(),
                span_id: "span-with-events".into(),
                event_index: 1,
                name: "retry".into(),
                timestamp_unix_nano: now_ns + 750_000,
                attributes: std::collections::HashMap::new(),
            },
        ],
        ..Default::default()
    };

    insert_spans(&ch, vec![span.clone()])
        .await
        .expect("first insert succeeded");
    // Simulate crash-window Kafka redelivery of the identical batch
    insert_spans(&ch, vec![span])
        .await
        .expect("redelivered insert succeeded");

    let span_count: u64 = ch
        .query("SELECT count() FROM spans WHERE tenant_id = ? AND trace_id = 'test-trace-events'")
        .bind(tenant_id)
        .fetch_one()
        .await
        .expect("span count query");
    assert_eq!(span_count, 1, "expected deduplicated single span row");

    // Query span_events to verify 2 rows (not 4)
    let count: u64 = ch
        .query(
            "SELECT count() FROM span_events WHERE tenant_id = ? AND trace_id = 'test-trace-events'",
        )
        .bind(tenant_id)
        .fetch_one()
        .await
        .expect("count query");

    assert_eq!(
        count, 2,
        "expected 2 deduplicated span events to be written"
    );

    // Verify event names
    let names: Vec<String> = ch
        .query(
            "SELECT name FROM span_events WHERE tenant_id = ? AND trace_id = 'test-trace-events' ORDER BY event_index",
        )
        .bind(tenant_id)
        .fetch_all()
        .await
        .expect("names query");

    assert_eq!(names, vec!["exception".to_string(), "retry".to_string()]);

    let log = domain::LogRecord {
        tenant_id,
        log_id: Uuid::new_v4(),
        timestamp_unix_nano: now_ns,
        observed_timestamp_unix_nano: now_ns,
        body: serde_json::json!("deduplication regression"),
        ..Default::default()
    };
    let series = domain::MetricSeries {
        tenant_id,
        metric_series_id: Uuid::new_v4(),
        metric_name: "deduplication_regression".into(),
        service_name: "test".into(),
        ..Default::default()
    };
    let point = domain::MetricPoint {
        tenant_id,
        metric_series_id: series.metric_series_id,
        metric_name: series.metric_name.clone(),
        service_name: series.service_name.clone(),
        time_unix_nano: now_ns,
        value_double: Some(1.0),
        ..Default::default()
    };
    for _ in 0..2 {
        storage_writer::logs::insert_logs(&ch, vec![log.clone()])
            .await
            .expect("log insert succeeded");
        storage_writer::metrics::insert_metric_series(&ch, vec![series.clone()])
            .await
            .expect("series insert succeeded");
        storage_writer::metrics::insert_metric_points(&ch, vec![point.clone()])
            .await
            .expect("point insert succeeded");
    }
    // Startup reapplies migrations: changing settings again must preserve
    // existing rows and the deduplication history.
    let root = test_support::clickhouse::root_client().await;
    let migrations_dir =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../migrations/clickhouse");
    let migration =
        std::fs::read_to_string(migrations_dir.join("005_enable_insert_deduplication.sql"))
            .expect("deduplication migration");
    for _ in 0..2 {
        for statement in migration
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            root.query(statement).execute().await.unwrap();
        }
    }
    // Retry after reapplying the settings, too.
    storage_writer::logs::insert_logs(&ch, vec![log])
        .await
        .unwrap();
    storage_writer::metrics::insert_metric_series(&ch, vec![series])
        .await
        .unwrap();
    storage_writer::metrics::insert_metric_points(&ch, vec![point])
        .await
        .unwrap();
    for table in [
        "spans",
        "span_events",
        "logs",
        "metric_series",
        "metric_points",
    ] {
        let count: u64 = ch
            .query(&format!("SELECT count() FROM {table} WHERE tenant_id = ?"))
            .bind(tenant_id)
            .fetch_one()
            .await
            .expect("row count query");
        let expected = if table == "span_events" { 2 } else { 1 };
        assert_eq!(count, expected, "unexpected rows in {table}");
    }
}
