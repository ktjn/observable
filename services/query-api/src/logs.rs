use axum::{
    Json,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use domain::LogRecord;
use observable_storage_contracts::LogRow;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

use crate::middleware::auth::TenantContext;
use crate::traces::AppState;

#[derive(Serialize)]
pub struct FacetValue {
    pub value: String,
    pub count: u64,
}

#[derive(Serialize)]
pub struct LogListResponse {
    pub logs: Vec<LogRecord>,
    pub total: u64,
    pub facets: HashMap<String, Vec<FacetValue>>,
}

pub use query_core::LogSearchParams;

#[derive(Deserialize)]
pub struct LogTailParams {
    pub service: Option<String>,
    pub environment: Option<String>,
    pub severity: Option<i32>,
    pub since_unix_nano: Option<u64>,
    pub limit: Option<u32>,
}

fn normalized_tail_environment(params: &LogTailParams) -> Option<&str> {
    params
        .environment
        .as_deref()
        .map(str::trim)
        .filter(|env| !env.is_empty() && *env != "all")
}

pub(crate) fn build_tail_logs_sql(params: &LogTailParams) -> String {
    let mut query = "SELECT ?fields FROM observable.logs WHERE tenant_id = ?".to_string();
    if params.service.is_some() {
        query.push_str(" AND service_name = ?");
    }
    if normalized_tail_environment(params).is_some() {
        query.push_str(" AND environment = ?");
    }
    if params.severity.is_some() {
        query.push_str(" AND severity_number >= ?");
    }
    if params.since_unix_nano.is_some() {
        query.push_str(" AND timestamp_unix_nano > ?");
    }
    query.push_str(" ORDER BY timestamp_unix_nano ASC LIMIT ?");
    query
}

pub async fn search_logs(
    State(state): State<AppState>,
    Extension(ctx): Extension<TenantContext>,
    Query(params): Query<LogSearchParams>,
) -> Result<Json<LogListResponse>, StatusCode> {
    let plan = state.planner.plan_log_search(&params);
    let from_ns = params.from.map(to_unix_nano);
    let to_ns = params.to.map(to_unix_nano);

    // Count total matching logs.
    let mut count_query = state.ch.query(&plan.count_sql).bind(ctx.tenant_id);
    if let Some(from) = from_ns {
        count_query = count_query.bind(from);
    }
    if let Some(to) = to_ns {
        count_query = count_query.bind(to);
    }
    if let Some(service) = &params.service {
        count_query = count_query.bind(service);
    }
    if let Some(severity) = params.severity {
        count_query = count_query.bind(severity);
    }
    if let Some(trace_id) = &params.trace_id {
        count_query = count_query.bind(trace_id);
    }
    if let Some(span_id) = &params.span_id {
        count_query = count_query.bind(span_id);
    }
    let total: u64 = count_query.fetch_one().await.map_err(|e| {
        tracing::error!("ClickHouse count error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    // Handle facets.
    let mut facet_results = HashMap::new();
    for (field, facet_plan) in plan.facet_plans {
        let mut facet_query = state.ch.query(&facet_plan.sql).bind(ctx.tenant_id);
        if let Some(from) = from_ns {
            facet_query = facet_query.bind(from);
        }
        if let Some(to) = to_ns {
            facet_query = facet_query.bind(to);
        }
        if let Some(service) = &params.service {
            facet_query = facet_query.bind(service);
        }
        if let Some(severity) = params.severity {
            facet_query = facet_query.bind(severity);
        }
        if let Some(trace_id) = &params.trace_id {
            facet_query = facet_query.bind(trace_id);
        }
        if let Some(span_id) = &params.span_id {
            facet_query = facet_query.bind(span_id);
        }

        let mut cursor = facet_query.fetch::<(String, u64)>().map_err(|e| {
            tracing::error!("ClickHouse facet query error: {:?}", e);
            StatusCode::INTERNAL_SERVER_ERROR
        })?;

        let mut values = Vec::new();
        while let Some((value, count)) = cursor.next().await.map_err(|e| {
            tracing::error!("ClickHouse facet fetch error: {:?}", e);
            StatusCode::INTERNAL_SERVER_ERROR
        })? {
            values.push(FacetValue { value, count });
        }
        facet_results.insert(field, values);
    }

    // Fetch logs.
    let mut ch_query = state.ch.query(&plan.logs_sql).bind(ctx.tenant_id);

    if let Some(from) = from_ns {
        ch_query = ch_query.bind(from);
    }
    if let Some(to) = to_ns {
        ch_query = ch_query.bind(to);
    }
    if let Some(service) = &params.service {
        ch_query = ch_query.bind(service);
    }
    if let Some(severity) = params.severity {
        ch_query = ch_query.bind(severity);
    }
    if let Some(trace_id) = &params.trace_id {
        ch_query = ch_query.bind(trace_id);
    }
    if let Some(span_id) = &params.span_id {
        ch_query = ch_query.bind(span_id);
    }

    let mut cursor = ch_query.bind(plan.limit).fetch::<LogRow>().map_err(|e| {
        tracing::error!("ClickHouse query error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    let mut rows = Vec::new();
    while let Some(row) = cursor.next().await.map_err(|e| {
        tracing::error!("ClickHouse fetch error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        rows.push(row);
    }

    validate_log_rows_for_tenant(&rows, ctx.tenant_id)?;

    let result_count = rows.len() as i64;
    let logs = rows.into_iter().map(LogRecord::from).collect();

    crate::audit::write(
        &state,
        &crate::audit::QueryAuditEntry {
            action: "log_search",
            tenant_id: ctx.tenant_id,
            result_count,
        },
    )
    .await;

    Ok(Json(LogListResponse {
        logs,
        total,
        facets: facet_results,
    }))
}

pub async fn tail_logs(
    State(state): State<AppState>,
    Extension(ctx): Extension<TenantContext>,
    Query(params): Query<LogTailParams>,
) -> Result<Json<LogListResponse>, StatusCode> {
    let limit = params.limit.unwrap_or(100).min(500);
    let environment = normalized_tail_environment(&params);
    let query = build_tail_logs_sql(&params);

    let mut ch_query = state.ch.query(&query).bind(ctx.tenant_id);

    if let Some(service) = &params.service {
        ch_query = ch_query.bind(service);
    }
    if let Some(environment) = environment {
        ch_query = ch_query.bind(environment);
    }
    if let Some(severity) = params.severity {
        ch_query = ch_query.bind(severity);
    }
    if let Some(since_unix_nano) = params.since_unix_nano {
        ch_query = ch_query.bind(since_unix_nano);
    }

    let mut cursor = ch_query.bind(limit).fetch::<LogRow>().map_err(|e| {
        tracing::error!("ClickHouse live tail query error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    let mut rows = Vec::new();
    while let Some(row) = cursor.next().await.map_err(|e| {
        tracing::error!("ClickHouse live tail fetch error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        rows.push(row);
    }

    validate_log_rows_for_tenant(&rows, ctx.tenant_id)?;

    let result_count = rows.len() as i64;
    let logs = rows.into_iter().map(LogRecord::from).collect();

    crate::audit::write(
        &state,
        &crate::audit::QueryAuditEntry {
            action: "log_live_tail",
            tenant_id: ctx.tenant_id,
            result_count,
        },
    )
    .await;

    Ok(Json(LogListResponse {
        logs,
        total: result_count as u64,
        facets: HashMap::new(),
    }))
}

#[derive(Deserialize)]
pub struct LogContextParams {
    pub window: Option<u32>,
}

pub async fn get_log_context(
    State(state): State<AppState>,
    Extension(ctx): Extension<TenantContext>,
    Path(log_id): Path<Uuid>,
    Query(params): Query<LogContextParams>,
) -> Result<Json<LogListResponse>, StatusCode> {
    let window = params.window.unwrap_or(10).min(100);

    // 1. Fetch the pivot log
    let pivot_row: LogRow = state
        .ch
        .query("SELECT ?fields FROM observable.logs WHERE tenant_id = ? AND log_id = ?")
        .bind(ctx.tenant_id)
        .bind(log_id)
        .fetch_optional::<LogRow>()
        .await
        .map_err(|e| {
            tracing::error!("ClickHouse pivot fetch error: {:?}", e);
            StatusCode::INTERNAL_SERVER_ERROR
        })?
        .ok_or(StatusCode::NOT_FOUND)?;

    // 2. Fetch logs BEFORE
    let mut before_cursor = state
        .ch
        .query("SELECT ?fields FROM observable.logs WHERE tenant_id = ? AND service_name = ? AND host_id = ? AND timestamp_unix_nano < ? ORDER BY timestamp_unix_nano DESC LIMIT ?")
        .bind(ctx.tenant_id)
        .bind(&pivot_row.service_name)
        .bind(&pivot_row.host_id)
        .bind(pivot_row.timestamp_unix_nano)
        .bind(window)
        .fetch::<LogRow>()
        .map_err(|e| {
            tracing::error!("ClickHouse before fetch error: {:?}", e);
            StatusCode::INTERNAL_SERVER_ERROR
        })?;

    let mut before_rows = Vec::new();
    while let Some(row) = before_cursor.next().await.map_err(|e| {
        tracing::error!("ClickHouse before next error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        before_rows.push(row);
    }
    before_rows.reverse();

    // 3. Fetch logs AFTER
    let mut after_cursor = state
        .ch
        .query("SELECT ?fields FROM observable.logs WHERE tenant_id = ? AND service_name = ? AND host_id = ? AND timestamp_unix_nano > ? ORDER BY timestamp_unix_nano ASC LIMIT ?")
        .bind(ctx.tenant_id)
        .bind(&pivot_row.service_name)
        .bind(&pivot_row.host_id)
        .bind(pivot_row.timestamp_unix_nano)
        .bind(window)
        .fetch::<LogRow>()
        .map_err(|e| {
            tracing::error!("ClickHouse after fetch error: {:?}", e);
            StatusCode::INTERNAL_SERVER_ERROR
        })?;

    let mut after_rows = Vec::new();
    while let Some(row) = after_cursor.next().await.map_err(|e| {
        tracing::error!("ClickHouse after next error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        after_rows.push(row);
    }

    let mut all_rows = before_rows;
    all_rows.push(pivot_row);
    all_rows.extend(after_rows);

    validate_log_rows_for_tenant(&all_rows, ctx.tenant_id)?;

    let result_count = all_rows.len() as i64;
    let logs = all_rows.into_iter().map(LogRecord::from).collect();

    crate::audit::write(
        &state,
        &crate::audit::QueryAuditEntry {
            action: "log_context",
            tenant_id: ctx.tenant_id,
            result_count,
        },
    )
    .await;

    Ok(Json(LogListResponse {
        logs,
        total: result_count as u64,
        facets: HashMap::new(),
    }))
}

/// Repository-level fetch used by integration tests to verify tenant-filter correctness.
#[allow(dead_code)]
pub async fn fetch_log_rows(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
) -> anyhow::Result<Vec<LogRow>> {
    let rows: Vec<LogRow> = ch
        .query(
            "SELECT ?fields FROM observable.logs \
             WHERE tenant_id = ? \
             ORDER BY timestamp_unix_nano \
             LIMIT 1000",
        )
        .bind(tenant_id)
        .fetch_all()
        .await?;
    Ok(rows)
}

/// Repository-level fetch used by integration tests to verify log time-window filtering.
#[allow(dead_code)]
pub async fn fetch_log_rows_since(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    cutoff_unix_nano: u64,
) -> anyhow::Result<Vec<LogRow>> {
    let rows: Vec<LogRow> = ch
        .query(
            "SELECT ?fields FROM observable.logs \
             WHERE tenant_id = ? AND timestamp_unix_nano >= ? \
             ORDER BY timestamp_unix_nano \
             LIMIT 1000",
        )
        .bind(tenant_id)
        .bind(cutoff_unix_nano)
        .fetch_all()
        .await?;
    Ok(rows)
}

fn to_unix_nano(dt: DateTime<Utc>) -> u64 {
    dt.timestamp_nanos_opt().unwrap_or(0) as u64
}

#[derive(Deserialize)]
pub struct LogHistogramParams {
    pub service: Option<String>,
    pub from: Option<u64>,
    pub to: Option<u64>,
    pub buckets: Option<u32>,
}

#[derive(Serialize)]
pub struct LogHistogramBucket {
    pub start_ms: u64,
    pub end_ms: u64,
    pub counts: HashMap<i32, u64>,
}

#[derive(Serialize)]
pub struct LogHistogramResponse {
    pub buckets: Vec<LogHistogramBucket>,
}

pub async fn log_histogram(
    State(state): State<AppState>,
    Extension(ctx): Extension<TenantContext>,
    Query(params): Query<LogHistogramParams>,
) -> Result<Json<LogHistogramResponse>, StatusCode> {
    let now_ns = Utc::now().timestamp_nanos_opt().unwrap_or(0) as u64;
    let from_ns = params
        .from
        .unwrap_or_else(|| now_ns.saturating_sub(3_600_000_000_000));
    let to_ns = params.to.unwrap_or(now_ns);
    let bucket_count = params.buckets.unwrap_or(30).clamp(1, 200);

    let plan =
        state
            .planner
            .plan_log_histogram(from_ns, to_ns, params.service.as_deref(), bucket_count);

    let mut query = state
        .ch
        .query(&plan.sql)
        .bind(plan.from_ns) // intDiv arithmetic: timestamp_unix_nano - ?
        .bind(plan.interval_ns) // intDiv arithmetic: / ?
        .bind(ctx.tenant_id) // WHERE tenant_id = ?
        .bind(from_ns) // AND timestamp_unix_nano >= ?
        .bind(to_ns); // AND timestamp_unix_nano <= ?
    if let Some(service) = &params.service {
        query = query.bind(service); // AND service_name = ?
    }

    // intDiv(UInt64, UInt64) returns Int64 in ClickHouse, so bucket_idx must be i64.
    let mut cursor = query.fetch::<(i64, i32, u64)>().map_err(|e| {
        tracing::error!("ClickHouse histogram query error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    let mut raw: HashMap<i64, HashMap<i32, u64>> = HashMap::new();
    while let Some((bucket_idx, severity, count)) = cursor.next().await.map_err(|e| {
        tracing::error!("ClickHouse histogram fetch error: {:?}", e);
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        if bucket_idx >= 0 && bucket_idx < bucket_count as i64 {
            raw.entry(bucket_idx).or_default().insert(severity, count);
        }
    }

    let buckets = (0..bucket_count)
        .map(|i| {
            let start_ns = plan.from_ns + i as u64 * plan.interval_ns;
            let end_ns = start_ns + plan.interval_ns;
            LogHistogramBucket {
                start_ms: start_ns / 1_000_000,
                end_ms: end_ns / 1_000_000,
                counts: raw.remove(&(i as i64)).unwrap_or_default(),
            }
        })
        .collect();

    Ok(Json(LogHistogramResponse { buckets }))
}

fn validate_log_rows_for_tenant(rows: &[LogRow], tenant_id: Uuid) -> Result<(), StatusCode> {
    if rows.iter().all(|row| row.tenant_id == tenant_id) {
        return Ok(());
    }

    tracing::error!(
        expected_tenant_id = %tenant_id,
        "log query returned rows outside tenant context"
    );
    Err(StatusCode::INTERNAL_SERVER_ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_log_row(tenant_id: Uuid) -> LogRow {
        LogRow {
            tenant_id,
            log_id: Uuid::new_v4(),
            timestamp_unix_nano: 0,
            observed_timestamp_unix_nano: 0,
            severity_number: 0,
            severity_text: String::new(),
            body: "{}".into(),
            trace_id: None,
            span_id: None,
            attributes: "{}".into(),
            resource_attributes: "{}".into(),
            service_name: "svc".into(),
            environment: String::new(),
            host_id: String::new(),
            fingerprint: None,
        }
    }

    #[test]
    fn log_rows_validate_for_same_tenant() {
        let tenant_id = Uuid::new_v4();
        let rows = vec![make_log_row(tenant_id), make_log_row(tenant_id)];
        assert_eq!(validate_log_rows_for_tenant(&rows, tenant_id), Ok(()));
    }

    #[test]
    fn log_rows_reject_cross_tenant_result() {
        let tenant_id = Uuid::new_v4();
        let other = Uuid::new_v4();
        let rows = vec![make_log_row(tenant_id), make_log_row(other)];
        assert_eq!(
            validate_log_rows_for_tenant(&rows, tenant_id),
            Err(StatusCode::INTERNAL_SERVER_ERROR)
        );
    }

    #[test]
    fn empty_log_rows_are_valid() {
        let tenant_id = Uuid::new_v4();
        assert_eq!(validate_log_rows_for_tenant(&[], tenant_id), Ok(()));
    }

    #[test]
    fn make_log_row_with_trace_context() {
        let tenant_id = Uuid::new_v4();
        let mut row = make_log_row(tenant_id);
        row.trace_id = Some("trace-1".into());
        row.span_id = Some("span-1".into());

        assert_eq!(row.trace_id, Some("trace-1".into()));
        assert_eq!(row.span_id, Some("span-1".into()));
    }

    #[test]
    fn validate_combined_context_rows() {
        let tenant_id = Uuid::new_v4();
        let before = vec![make_log_row(tenant_id), make_log_row(tenant_id)];
        let pivot = make_log_row(tenant_id);
        let after = vec![make_log_row(tenant_id)];

        let mut all = before;
        all.push(pivot);
        all.extend(after);

        assert_eq!(validate_log_rows_for_tenant(&all, tenant_id), Ok(()));
    }

    #[test]
    fn reject_combined_context_rows_on_tenant_mismatch() {
        let tenant_id = Uuid::new_v4();
        let other = Uuid::new_v4();
        let before = vec![make_log_row(tenant_id)];
        let pivot = make_log_row(other); // Mismatch!
        let after = vec![make_log_row(tenant_id)];

        let mut all = before;
        all.push(pivot);
        all.extend(after);

        assert_eq!(
            validate_log_rows_for_tenant(&all, tenant_id),
            Err(StatusCode::INTERNAL_SERVER_ERROR)
        );
    }

    #[test]
    fn log_tail_params_accept_cursor_and_filters() {
        let params = LogTailParams {
            service: Some("checkout".into()),
            environment: Some("production".into()),
            severity: Some(9),
            since_unix_nano: Some(42),
            limit: Some(25),
        };

        assert_eq!(params.service.as_deref(), Some("checkout"));
        assert_eq!(params.environment.as_deref(), Some("production"));
        assert_eq!(params.severity, Some(9));
        assert_eq!(params.since_unix_nano, Some(42));
        assert_eq!(params.limit, Some(25));
    }

    #[test]
    fn build_tail_logs_sql_includes_environment_when_present() {
        let with_env = build_tail_logs_sql(&LogTailParams {
            service: Some("checkout".into()),
            environment: Some("production".into()),
            severity: Some(9),
            since_unix_nano: Some(42),
            limit: Some(25),
        });
        assert!(with_env.contains("AND service_name = ?"));
        assert!(with_env.contains("AND environment = ?"));
        assert!(with_env.contains("AND severity_number >= ?"));
        assert!(with_env.contains("AND timestamp_unix_nano > ?"));

        let without_env = build_tail_logs_sql(&LogTailParams {
            service: None,
            environment: None,
            severity: None,
            since_unix_nano: None,
            limit: None,
        });
        assert!(!without_env.contains("AND environment = ?"));
    }
}
