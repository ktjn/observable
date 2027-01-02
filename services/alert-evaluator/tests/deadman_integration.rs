use alert_evaluator::evaluator::eval_deadman_rules;
use observable_storage_contracts::{MetricPointRow, SpanRow};
use sqlx::postgres::PgPool;
use uuid::Uuid;

async fn start_postgres() -> (PgPool, test_support::postgres::TestDatabase) {
    test_support::postgres::isolated_pool().await
}

fn make_span(
    tenant_id: Uuid,
    service_name: &str,
    environment: &str,
    offset_minutes: u64,
    error: bool,
) -> SpanRow {
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    let start_time_unix_nano = now_ns - offset_minutes * 60 * 1_000_000_000;
    SpanRow {
        tenant_id,
        trace_id: Uuid::new_v4().to_string(),
        span_id: Uuid::new_v4().to_string(),
        parent_span_id: None,
        service_name: service_name.into(),
        service_namespace: String::new(),
        service_version: String::new(),
        operation_name: "GET /checkout".into(),
        span_kind: "SERVER".into(),
        start_time_unix_nano,
        end_time_unix_nano: start_time_unix_nano + 1_000_000,
        duration_ns: 1_000_000,
        status_code: if error { "ERROR" } else { "OK" }.into(),
        status_message: String::new(),
        attributes: "{}".into(),
        resource_attributes: "{}".into(),
        environment: environment.into(),
        host_id: "host-1".into(),
        workload: String::new(),
        deployment_id: String::new(),
    }
}

async fn insert_span(ch: &clickhouse::Client, row: SpanRow) {
    let mut insert = ch
        .insert::<SpanRow>("spans")
        .await
        .expect("span insert handle");
    insert.write(&row).await.expect("span written");
    insert.end().await.expect("span insert committed");
}

fn make_metric_point(tenant_id: Uuid, service_name: &str, offset_minutes: u64) -> MetricPointRow {
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    MetricPointRow {
        tenant_id,
        metric_series_id: Uuid::new_v4(),
        metric_name: "queue_depth".into(),
        service_name: service_name.into(),
        time_unix_nano: now_ns - offset_minutes * 60 * 1_000_000_000,
        start_time_unix_nano: None,
        value_double: Some(1.0),
        value_int: None,
        histogram_count: None,
        histogram_sum: None,
        histogram_bucket_counts: Vec::new(),
        histogram_explicit_bounds: Vec::new(),
    }
}

async fn insert_metric_point(ch: &clickhouse::Client, row: MetricPointRow) {
    let mut insert = ch
        .insert::<MetricPointRow>("metric_points")
        .await
        .expect("metric point insert handle");
    insert.write(&row).await.expect("metric point written");
    insert.end().await.expect("metric point insert committed");
}

#[tokio::test]
async fn deadman_rule_fires_when_service_never_seen() {
    let (pool, _pg) = start_postgres().await;
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();
    let rule_id = Uuid::new_v4();

    sqlx::query(
        "INSERT INTO alert_rules (rule_id, tenant_id, name, alert_type, severity, condition) \
         VALUES ($1, $2, 'Checkout silent', 'deadman', 'critical', $3)",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .bind(serde_json::json!({"service_name": "checkout", "window_secs": 300}))
    .execute(&pool)
    .await
    .expect("deadman rule inserted");

    eval_deadman_rules(&pool, &ch).await.unwrap();

    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM alert_firings \
         WHERE rule_id = $1 AND tenant_id = $2 AND state = 'active'",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(active_count, 1);
}

#[tokio::test]
async fn deadman_rule_does_not_fire_when_span_is_recent() {
    let (pool, _pg) = start_postgres().await;
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();
    let rule_id = Uuid::new_v4();
    let service_name = "checkout";
    let environment = "prod";

    sqlx::query(
        "INSERT INTO alert_rules (rule_id, tenant_id, name, alert_type, severity, condition) \
         VALUES ($1, $2, 'Checkout silent', 'deadman', 'critical', $3)",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .bind(serde_json::json!({"service_name": service_name, "window_secs": 300}))
    .execute(&pool)
    .await
    .expect("deadman rule inserted");

    // make_span's offset_minutes=0 -> a span "now", well inside the 300s window.
    insert_span(
        &ch,
        make_span(tenant_id, service_name, environment, 0, false),
    )
    .await;

    eval_deadman_rules(&pool, &ch).await.unwrap();

    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM alert_firings \
         WHERE rule_id = $1 AND tenant_id = $2 AND state = 'active'",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(active_count, 0);
}

#[tokio::test]
async fn deadman_rule_scoped_to_metrics_does_not_fire_on_a_metric_only_service() {
    let (pool, _pg) = start_postgres().await;
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();
    let rule_id = Uuid::new_v4();
    let service_name = "billing-worker";

    sqlx::query(
        "INSERT INTO alert_rules (rule_id, tenant_id, name, alert_type, severity, condition) \
         VALUES ($1, $2, 'Billing worker silent', 'deadman', 'critical', $3)",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .bind(
        serde_json::json!({"service_name": service_name, "window_secs": 300, "signal": "metrics"}),
    )
    .execute(&pool)
    .await
    .expect("deadman rule inserted");

    // billing-worker only ever emits metrics, never spans — a span-only deadman
    // check would wrongly see this service as silent and fire.
    insert_metric_point(&ch, make_metric_point(tenant_id, service_name, 0)).await;

    eval_deadman_rules(&pool, &ch).await.unwrap();

    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM alert_firings \
         WHERE rule_id = $1 AND tenant_id = $2 AND state = 'active'",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(active_count, 0);
}

#[tokio::test]
async fn deadman_rule_defaults_to_spans_and_still_fires_for_a_metric_only_service() {
    let (pool, _pg) = start_postgres().await;
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();
    let rule_id = Uuid::new_v4();
    let service_name = "billing-worker-default";

    sqlx::query(
        "INSERT INTO alert_rules (rule_id, tenant_id, name, alert_type, severity, condition) \
         VALUES ($1, $2, 'Billing worker silent default', 'deadman', 'critical', $3)",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .bind(serde_json::json!({"service_name": service_name, "window_secs": 300}))
    .execute(&pool)
    .await
    .expect("deadman rule inserted");

    insert_metric_point(&ch, make_metric_point(tenant_id, service_name, 0)).await;

    eval_deadman_rules(&pool, &ch).await.unwrap();

    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM alert_firings \
         WHERE rule_id = $1 AND tenant_id = $2 AND state = 'active'",
    )
    .bind(rule_id)
    .bind(tenant_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(active_count, 1);
}
