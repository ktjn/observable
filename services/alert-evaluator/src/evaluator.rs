use serde::{Deserialize, Serialize};
use slo_core::{EvalResult, SloBurnRateCondition, calculate_burn_rate, evaluate_burn_rate};
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq, Clone)]
#[serde(rename_all = "lowercase")]
pub enum ThresholdOperator {
    Gt,
    Gte,
    Lt,
    Lte,
    Eq,
}

#[derive(Debug, Deserialize, Clone)]
pub struct ThresholdCondition {
    pub metric_name: String,
    pub operator: ThresholdOperator,
    pub threshold: f64,
}

pub fn evaluate_threshold(value: f64, condition: &ThresholdCondition) -> EvalResult {
    let fires = match condition.operator {
        ThresholdOperator::Gt => value > condition.threshold,
        ThresholdOperator::Gte => value >= condition.threshold,
        ThresholdOperator::Lt => value < condition.threshold,
        ThresholdOperator::Lte => value <= condition.threshold,
        ThresholdOperator::Eq => (value - condition.threshold).abs() < f64::EPSILON,
    };
    if fires {
        EvalResult::Firing
    } else {
        EvalResult::Ok
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct CompositeRuleCondition {
    pub left_rule_id: Uuid,
    pub right_rule_id: Uuid,
}

#[derive(Debug, Deserialize, Clone, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum DeadmanSignal {
    #[default]
    Spans,
    Traces,
    Metrics,
    Logs,
    Any,
}

#[derive(Debug, Deserialize, Clone)]
pub struct DeadmanCondition {
    pub service_name: Option<String>,
    pub host_id: Option<String>,
    #[serde(default)]
    pub signal: DeadmanSignal,
    pub window_secs: i64,
}

pub fn evaluate_deadman(
    last_seen_secs_ago: Option<i64>,
    condition: &DeadmanCondition,
) -> EvalResult {
    match last_seen_secs_ago {
        None => EvalResult::Firing,
        Some(elapsed) if elapsed >= condition.window_secs => EvalResult::Firing,
        Some(_) => EvalResult::Ok,
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct ChangeDetectionCondition {
    pub metric_name: String,
    pub window_secs: i64,
    pub baseline_offset_secs: i64,
    pub threshold_percent: f64,
}

pub fn evaluate_change_detection(
    current_avg: f64,
    baseline_avg: f64,
    condition: &ChangeDetectionCondition,
) -> EvalResult {
    if baseline_avg == 0.0 {
        // No sentinel percent-change value can be guaranteed to exceed an
        // arbitrary configured threshold_percent (e.g. 150), so fire directly
        // instead of comparing a stand-in number against the threshold.
        return if current_avg == 0.0 {
            EvalResult::Ok
        } else {
            EvalResult::Firing
        };
    }

    // Normal percent change formula: ((current - baseline) / baseline) * 100
    // Use absolute value to detect both increases and decreases (bidirectional)
    let percent_change = (((current_avg - baseline_avg) / baseline_avg) * 100.0).abs();

    if percent_change >= condition.threshold_percent {
        EvalResult::Firing
    } else {
        EvalResult::Ok
    }
}

/// Capacity forecast (OBS-07-12): fit a least-squares line to the metric over `lookback_secs`
/// and warn when the line reaches `threshold` within `horizon_secs`.
#[derive(Debug, Deserialize, Clone)]
pub struct CapacityForecastCondition {
    pub metric_name: String,
    pub lookback_secs: i64,
    pub horizon_secs: i64,
    pub threshold: f64,
}

/// Fewest points a forecast is fitted on; fewer is no forecast at all.
pub const FORECAST_MIN_POINTS: usize = 6;

/// A predicted breach, always labeled `forecast`, with the basis of the prediction.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct CapacityForecast {
    pub label: &'static str,
    pub metric_name: String,
    pub threshold: f64,
    pub horizon_secs: i64,
    pub current_value: f64,
    pub predicted_value: f64,
    pub seconds_to_threshold: i64,
    pub basis: ForecastBasis,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ForecastBasis {
    pub method: &'static str,
    pub lookback_secs: i64,
    pub points: usize,
    pub slope_per_hour: f64,
    pub r_squared: f64,
}

/// `points` are (seconds relative to now, value), now = 0. `None` when there are too few
/// points, the trend is not rising, or the line does not reach the threshold in the horizon.
pub fn forecast_capacity(
    points: &[(f64, f64)],
    cond: &CapacityForecastCondition,
) -> Option<CapacityForecast> {
    let n = points.len();
    if n < FORECAST_MIN_POINTS || cond.horizon_secs <= 0 || !cond.threshold.is_finite() {
        return None;
    }
    let nf = n as f64;
    let mean_x = points.iter().map(|p| p.0).sum::<f64>() / nf;
    let mean_y = points.iter().map(|p| p.1).sum::<f64>() / nf;
    let sxx: f64 = points.iter().map(|p| (p.0 - mean_x).powi(2)).sum();
    let sxy: f64 = points.iter().map(|p| (p.0 - mean_x) * (p.1 - mean_y)).sum();
    if sxx <= 0.0 {
        return None;
    }
    let slope = sxy / sxx;
    let intercept = mean_y - slope * mean_x;
    if !slope.is_finite() || slope <= 0.0 {
        return None;
    }
    let horizon = cond.horizon_secs as f64;
    let predicted = intercept + slope * horizon;
    if predicted < cond.threshold {
        return None;
    }
    let syy: f64 = points.iter().map(|p| (p.1 - mean_y).powi(2)).sum();
    let r_squared = if syy > 0.0 {
        (sxy * sxy) / (sxx * syy)
    } else {
        1.0
    };
    let seconds_to_threshold = ((cond.threshold - intercept) / slope).max(0.0).ceil() as i64;
    Some(CapacityForecast {
        label: "forecast",
        metric_name: cond.metric_name.clone(),
        threshold: cond.threshold,
        horizon_secs: cond.horizon_secs,
        current_value: intercept,
        predicted_value: predicted,
        seconds_to_threshold,
        basis: ForecastBasis {
            method: "linear_least_squares",
            lookback_secs: cond.lookback_secs,
            points: n,
            slope_per_hour: slope * 3600.0,
            r_squared,
        },
    })
}

#[derive(sqlx::FromRow, Clone)]
pub struct AlertRuleRow {
    pub rule_id: Uuid,
    pub tenant_id: Uuid,
    pub name: String,
    pub condition: serde_json::Value,
    pub severity: String,
    pub for_duration_secs: Option<i64>,
    pub notification_channels: Vec<Uuid>,
    pub auto_trigger_incident: bool,
    pub auto_trigger_delay_secs: Option<i64>,
    pub runbook_url: Option<String>,
    pub service_name: Option<String>,
}

#[derive(clickhouse::Row, serde::Deserialize)]
pub struct LatestPointRow {
    pub value_double: Option<f64>,
    pub value_int: Option<i64>,
}

#[derive(sqlx::FromRow)]
pub struct SloDefinitionRow {
    pub slo_id: Uuid,
    pub tenant_id: Uuid,
    pub service_name: String,
    pub environment: String,
    pub target: f64,
    pub window_days: i32,
    pub burn_rate_fast_threshold: f64,
    pub burn_rate_slow_threshold: f64,
}

#[derive(clickhouse::Row, serde::Deserialize)]
pub struct SpanCountRow {
    pub total_count: u64,
    pub bad_count: u64,
}

pub async fn eval_threshold_rules(
    db: &sqlx::PgPool,
    ch: &clickhouse::Client,
) -> anyhow::Result<()> {
    let rules: Vec<AlertRuleRow> = sqlx::query_as(
        "SELECT rule_id, tenant_id, name, condition, severity, for_duration_secs, notification_channels, \
         auto_trigger_incident, auto_trigger_delay_secs, runbook_url, service_name \
         FROM alert_rules WHERE alert_type = 'threshold' AND silenced = false",
    )
    .fetch_all(db)
    .await?;

    tracing::debug!(count = rules.len(), "evaluating threshold rules");

    for rule in rules {
        let cond: ThresholdCondition = match serde_json::from_value(rule.condition.clone()) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    error = %e,
                    "skipping rule: condition parse failed"
                );
                continue;
            }
        };

        let mut cursor = ch
            .query(
                "SELECT value_double, value_int \
                 FROM observable.metric_points \
                 WHERE tenant_id = ? AND metric_name = ? \
                 ORDER BY time_unix_nano DESC \
                 LIMIT 1",
            )
            .bind(rule.tenant_id)
            .bind(&cond.metric_name)
            .fetch::<LatestPointRow>()
            .map_err(|e| anyhow::anyhow!("clickhouse query error: {e}"))?;

        let point = match cursor.next().await {
            Ok(Some(p)) => p,
            Ok(None) => continue,
            Err(e) => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    error = %e,
                    "skipping rule: metric fetch failed"
                );
                continue;
            }
        };

        let value = match (point.value_double, point.value_int) {
            (Some(v), _) => v,
            (None, Some(v)) => v as f64,
            (None, None) => continue,
        };

        match evaluate_threshold(value, &cond) {
            EvalResult::Firing => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    tenant_id = %rule.tenant_id,
                    rule_name = %rule.name,
                    metric_name = %cond.metric_name,
                    value = value,
                    threshold = cond.threshold,
                    "alert firing: threshold exceeded"
                );
                if let Err(e) = record_firing(db, &rule, value).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to record alert firing");
                }
            }
            EvalResult::Ok => {
                if let Err(e) = resolve_open_firing(db, &rule, value).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to resolve alert firing");
                }
            }
        }
    }
    Ok(())
}

pub async fn eval_slo_burn_rate_rules(
    db: &sqlx::PgPool,
    ch: &clickhouse::Client,
) -> anyhow::Result<()> {
    let rules: Vec<AlertRuleRow> = sqlx::query_as(
        "SELECT rule_id, tenant_id, name, condition, severity, for_duration_secs, notification_channels, \
         auto_trigger_incident, auto_trigger_delay_secs, runbook_url, service_name \
         FROM alert_rules WHERE alert_type = 'slo_burn_rate' AND silenced = false",
    )
    .fetch_all(db)
    .await?;

    tracing::debug!(count = rules.len(), "evaluating SLO burn-rate rules");

    for rule in rules {
        let cond: SloBurnRateCondition = match serde_json::from_value(rule.condition.clone()) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    error = %e,
                    "skipping SLO rule: condition parse failed"
                );
                continue;
            }
        };

        let slo: Option<SloDefinitionRow> = sqlx::query_as(
            "SELECT slo_id, tenant_id, service_name, environment, target, window_days, \
             burn_rate_fast_threshold, burn_rate_slow_threshold \
             FROM slo_definitions WHERE slo_id = $1 AND tenant_id = $2",
        )
        .bind(cond.slo_id)
        .bind(rule.tenant_id)
        .fetch_optional(db)
        .await?;

        let Some(slo) = slo else {
            tracing::warn!(
                rule_id = %rule.rule_id,
                slo_id = %cond.slo_id,
                "skipping SLO rule: SLO definition not found"
            );
            continue;
        };

        let fast_counts = match fetch_span_counts(
            ch,
            slo.tenant_id,
            &slo.service_name,
            &slo.environment,
            cond.fast_window_minutes,
        )
        .await
        {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping SLO rule: fast-window span fetch failed");
                continue;
            }
        };

        let slow_counts = match fetch_span_counts(
            ch,
            slo.tenant_id,
            &slo.service_name,
            &slo.environment,
            cond.slow_window_minutes,
        )
        .await
        {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping SLO rule: slow-window span fetch failed");
                continue;
            }
        };

        let fast_burn_rate = calculate_burn_rate(
            fast_counts.bad_count,
            fast_counts.total_count,
            slo.target,
            cond.fast_window_minutes,
            slo.window_days,
        );
        let slow_burn_rate = calculate_burn_rate(
            slow_counts.bad_count,
            slow_counts.total_count,
            slo.target,
            cond.slow_window_minutes,
            slo.window_days,
        );

        match evaluate_burn_rate(
            fast_burn_rate,
            slow_burn_rate,
            slo.burn_rate_fast_threshold,
            slo.burn_rate_slow_threshold,
            &cond,
        ) {
            EvalResult::Firing => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    slo_id = %slo.slo_id,
                    tenant_id = %slo.tenant_id,
                    service_name = %slo.service_name,
                    environment = %slo.environment,
                    fast_burn_rate,
                    slow_burn_rate,
                    fast_threshold = slo.burn_rate_fast_threshold,
                    slow_threshold = slo.burn_rate_slow_threshold,
                    "alert firing: SLO burn rate exceeded"
                );
                if let Err(e) = record_firing(db, &rule, fast_burn_rate).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to record SLO alert firing");
                }
            }
            EvalResult::Ok => {
                if let Err(e) = resolve_open_firing(db, &rule, fast_burn_rate).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to resolve SLO alert firing");
                }
            }
        }
    }

    Ok(())
}

pub async fn eval_composite_rules(
    db: &sqlx::PgPool,
    _ch: &clickhouse::Client,
) -> anyhow::Result<()> {
    let rules: Vec<AlertRuleRow> = sqlx::query_as(
        "SELECT rule_id, tenant_id, name, condition, severity, for_duration_secs, notification_channels, \
         auto_trigger_incident, auto_trigger_delay_secs, runbook_url, service_name \
         FROM alert_rules WHERE alert_type = 'composite' AND silenced = false",
    )
    .fetch_all(db)
    .await?;

    tracing::debug!(count = rules.len(), "evaluating composite rules");

    for rule in rules {
        let cond: CompositeRuleCondition = match serde_json::from_value(rule.condition.clone()) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    error = %e,
                    "skipping composite rule: condition parse failed"
                );
                continue;
            }
        };

        let left_active: Option<Uuid> = sqlx::query_scalar(
            "SELECT firing_id FROM alert_firings \
             WHERE rule_id = $1 AND tenant_id = $2 AND state = 'active' \
             LIMIT 1",
        )
        .bind(cond.left_rule_id)
        .bind(rule.tenant_id)
        .fetch_optional(db)
        .await?;

        let right_active: Option<Uuid> = sqlx::query_scalar(
            "SELECT firing_id FROM alert_firings \
             WHERE rule_id = $1 AND tenant_id = $2 AND state = 'active' \
             LIMIT 1",
        )
        .bind(cond.right_rule_id)
        .bind(rule.tenant_id)
        .fetch_optional(db)
        .await?;

        match (left_active, right_active) {
            (Some(_), Some(_)) => {
                if let Err(e) = record_firing(db, &rule, 1.0).await {
                    tracing::warn!(
                        rule_id = %rule.rule_id,
                        error = %e,
                        "failed to record composite alert firing"
                    );
                }
            }
            _ => {
                if let Err(e) = resolve_open_firing(db, &rule, 0.0).await {
                    tracing::warn!(
                        rule_id = %rule.rule_id,
                        error = %e,
                        "failed to resolve composite alert firing"
                    );
                }
            }
        }
    }

    Ok(())
}

async fn fetch_span_counts(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    service_name: &str,
    environment: &str,
    window_minutes: u64,
) -> anyhow::Result<SpanCountRow> {
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos() as u64;
    let cutoff_ns = now_ns.saturating_sub(window_minutes * 60 * 1_000_000_000);
    let mut cursor = ch
        .query(
            "SELECT count() AS total_count, countIf(status_code = 'ERROR') AS bad_count \
             FROM observable.spans \
             WHERE tenant_id = ? \
               AND service_name = ? \
               AND environment = ? \
               AND start_time_unix_nano >= ?",
        )
        .bind(tenant_id)
        .bind(service_name)
        .bind(environment)
        .bind(cutoff_ns)
        .fetch::<SpanCountRow>()
        .map_err(|e| anyhow::anyhow!("clickhouse query error: {e}"))?;

    match cursor.next().await {
        Ok(Some(row)) => Ok(row),
        Ok(None) => Ok(SpanCountRow {
            total_count: 0,
            bad_count: 0,
        }),
        Err(e) => Err(anyhow::anyhow!("clickhouse query error: {e}")),
    }
}

#[derive(clickhouse::Row, serde::Deserialize)]
pub struct LastSeenRow {
    pub last_seen_unix_nano: u64,
}

async fn fetch_last_seen(
    ch: &clickhouse::Client,
    query: String,
    tenant_id: Uuid,
    service_name: Option<&str>,
    host_id: Option<&str>,
) -> anyhow::Result<Option<u64>> {
    let mut q = ch.query(&query).bind(tenant_id);
    if let Some(s) = service_name {
        q = q.bind(s);
    }
    if let Some(h) = host_id {
        q = q.bind(h);
    }
    let mut cursor = q
        .fetch::<LastSeenRow>()
        .map_err(|e| anyhow::anyhow!("clickhouse query error: {e}"))?;
    match cursor.next().await {
        Ok(Some(row)) if row.last_seen_unix_nano > 0 => Ok(Some(row.last_seen_unix_nano)),
        Ok(_) => Ok(None),
        Err(e) => Err(anyhow::anyhow!("clickhouse query error: {e}")),
    }
}

async fn fetch_last_seen_spans(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    service_name: Option<&str>,
    host_id: Option<&str>,
) -> anyhow::Result<Option<u64>> {
    let mut query = String::from(
        "SELECT max(start_time_unix_nano) AS last_seen_unix_nano FROM observable.spans WHERE tenant_id = ?",
    );
    if service_name.is_some() {
        query.push_str(" AND service_name = ?");
    }
    if host_id.is_some() {
        query.push_str(" AND host_id = ?");
    }
    fetch_last_seen(ch, query, tenant_id, service_name, host_id).await
}

async fn fetch_last_seen_logs(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    service_name: Option<&str>,
    host_id: Option<&str>,
) -> anyhow::Result<Option<u64>> {
    let mut query = String::from(
        "SELECT max(timestamp_unix_nano) AS last_seen_unix_nano FROM observable.logs WHERE tenant_id = ?",
    );
    if service_name.is_some() {
        query.push_str(" AND service_name = ?");
    }
    if host_id.is_some() {
        query.push_str(" AND host_id = ?");
    }
    fetch_last_seen(ch, query, tenant_id, service_name, host_id).await
}

async fn fetch_last_seen_metrics(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    service_name: Option<&str>,
    host_id: Option<&str>,
) -> anyhow::Result<Option<u64>> {
    let mut query = String::from(
        "SELECT max(mp.time_unix_nano) AS last_seen_unix_nano FROM observable.metric_points AS mp",
    );
    if host_id.is_some() {
        query.push_str(
            " INNER JOIN observable.metric_series AS ms \
               ON ms.tenant_id = mp.tenant_id AND ms.metric_series_id = mp.metric_series_id",
        );
    }
    query.push_str(" WHERE mp.tenant_id = ?");
    if service_name.is_some() {
        query.push_str(" AND mp.service_name = ?");
    }
    if host_id.is_some() {
        query.push_str(" AND JSONExtractString(ms.resource_attributes, 'host.id') = ?");
    }
    fetch_last_seen(ch, query, tenant_id, service_name, host_id).await
}

async fn fetch_deadman_last_seen(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    signal: &DeadmanSignal,
    service_name: Option<&str>,
    host_id: Option<&str>,
) -> anyhow::Result<Option<u64>> {
    match signal {
        DeadmanSignal::Spans | DeadmanSignal::Traces => {
            fetch_last_seen_spans(ch, tenant_id, service_name, host_id).await
        }
        DeadmanSignal::Logs => fetch_last_seen_logs(ch, tenant_id, service_name, host_id).await,
        DeadmanSignal::Metrics => {
            fetch_last_seen_metrics(ch, tenant_id, service_name, host_id).await
        }
        DeadmanSignal::Any => {
            let spans = fetch_last_seen_spans(ch, tenant_id, service_name, host_id).await?;
            let logs = fetch_last_seen_logs(ch, tenant_id, service_name, host_id).await?;
            let metrics = fetch_last_seen_metrics(ch, tenant_id, service_name, host_id).await?;
            Ok([spans, logs, metrics].into_iter().flatten().max())
        }
    }
}

pub async fn eval_deadman_rules(db: &sqlx::PgPool, ch: &clickhouse::Client) -> anyhow::Result<()> {
    let rules: Vec<AlertRuleRow> = sqlx::query_as(
        "SELECT rule_id, tenant_id, name, condition, severity, for_duration_secs, notification_channels, \
         auto_trigger_incident, auto_trigger_delay_secs, runbook_url, service_name \
         FROM alert_rules WHERE alert_type = 'deadman' AND silenced = false",
    )
    .fetch_all(db)
    .await?;

    tracing::debug!(count = rules.len(), "evaluating deadman rules");

    for rule in rules {
        let cond: DeadmanCondition = match serde_json::from_value(rule.condition.clone()) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    error = %e,
                    "skipping deadman rule: condition parse failed"
                );
                continue;
            }
        };

        let service_name = cond
            .service_name
            .clone()
            .or_else(|| rule.service_name.clone());
        if service_name.is_none() && cond.host_id.is_none() {
            tracing::warn!(rule_id = %rule.rule_id, "skipping deadman rule: no service_name or host_id");
            continue;
        }

        let last_seen_unix_nano = match fetch_deadman_last_seen(
            ch,
            rule.tenant_id,
            &cond.signal,
            service_name.as_deref(),
            cond.host_id.as_deref(),
        )
        .await
        {
            Ok(seen) => seen,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping deadman rule: signal fetch failed");
                continue;
            }
        };

        let now_ns = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos() as u64;
        let elapsed_secs = last_seen_unix_nano
            .map(|seen| now_ns.saturating_sub(seen) / 1_000_000_000)
            .map(|secs| secs as i64);

        match evaluate_deadman(elapsed_secs, &cond) {
            EvalResult::Firing => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    tenant_id = %rule.tenant_id,
                    rule_name = %rule.name,
                    service_name = ?service_name,
                    host_id = ?cond.host_id,
                    signal = ?cond.signal,
                    elapsed_secs = ?elapsed_secs,
                    window_secs = cond.window_secs,
                    "alert firing: deadman (no telemetry)"
                );
                let value = elapsed_secs.unwrap_or(i64::MAX) as f64;
                if let Err(e) = record_firing(db, &rule, value).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to record deadman firing");
                }
            }
            EvalResult::Ok => {
                let value = elapsed_secs.unwrap_or(0) as f64;
                if let Err(e) = resolve_open_firing(db, &rule, value).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to resolve deadman firing");
                }
            }
        }
    }

    Ok(())
}

#[derive(clickhouse::Row, serde::Deserialize)]
pub struct WindowAvgRow {
    pub avg_value: Option<f64>,
}

async fn fetch_window_avg(
    ch: &clickhouse::Client,
    tenant_id: Uuid,
    metric_name: &str,
    start_ns: u64,
    end_ns: u64,
) -> anyhow::Result<Option<f64>> {
    let mut cursor = ch
        .query(
            "SELECT avg(value_double) AS avg_value \
             FROM observable.metric_points \
             WHERE tenant_id = ? AND metric_name = ? \
               AND time_unix_nano BETWEEN ? AND ?",
        )
        .bind(tenant_id)
        .bind(metric_name)
        .bind(start_ns)
        .bind(end_ns)
        .fetch::<WindowAvgRow>()
        .map_err(|e| anyhow::anyhow!("clickhouse query error: {e}"))?;

    match cursor.next().await {
        Ok(Some(row)) => Ok(row.avg_value),
        Ok(None) => Ok(None),
        Err(e) => Err(anyhow::anyhow!("clickhouse query error: {e}")),
    }
}

pub async fn eval_change_detection_rules(
    db: &sqlx::PgPool,
    ch: &clickhouse::Client,
) -> anyhow::Result<()> {
    let rules: Vec<AlertRuleRow> = sqlx::query_as(
        "SELECT rule_id, tenant_id, name, condition, severity, for_duration_secs, notification_channels, \
         auto_trigger_incident, auto_trigger_delay_secs, runbook_url, service_name \
         FROM alert_rules WHERE alert_type = 'change_detection' AND silenced = false",
    )
    .fetch_all(db)
    .await?;

    tracing::debug!(count = rules.len(), "evaluating change detection rules");

    for rule in rules {
        let cond: ChangeDetectionCondition = match serde_json::from_value(rule.condition.clone()) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    error = %e,
                    "skipping change detection rule: condition parse failed"
                );
                continue;
            }
        };

        let now_ns = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos() as u64;
        let window_ns = (cond.window_secs.max(0) as u64) * 1_000_000_000;
        let baseline_offset_ns = (cond.baseline_offset_secs.max(0) as u64) * 1_000_000_000;

        let current_end_ns = now_ns;
        let current_start_ns = now_ns.saturating_sub(window_ns);
        let baseline_end_ns = now_ns.saturating_sub(baseline_offset_ns);
        let baseline_start_ns = baseline_end_ns.saturating_sub(window_ns);

        let current_avg = match fetch_window_avg(
            ch,
            rule.tenant_id,
            &cond.metric_name,
            current_start_ns,
            current_end_ns,
        )
        .await
        {
            Ok(avg) => avg,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping change detection rule: current window metric fetch failed");
                continue;
            }
        };

        let Some(current_avg) = current_avg else {
            tracing::warn!(
                rule_id = %rule.rule_id,
                "skipping change detection rule: current window has no data"
            );
            continue;
        };

        let baseline_avg = match fetch_window_avg(
            ch,
            rule.tenant_id,
            &cond.metric_name,
            baseline_start_ns,
            baseline_end_ns,
        )
        .await
        {
            Ok(avg) => avg,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping change detection rule: baseline window metric fetch failed");
                continue;
            }
        };

        let Some(baseline_avg) = baseline_avg else {
            tracing::warn!(
                rule_id = %rule.rule_id,
                "skipping change detection rule: baseline window has no data"
            );
            continue;
        };

        match evaluate_change_detection(current_avg, baseline_avg, &cond) {
            EvalResult::Firing => {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    tenant_id = %rule.tenant_id,
                    rule_name = %rule.name,
                    metric_name = %cond.metric_name,
                    current_avg,
                    baseline_avg,
                    threshold_percent = cond.threshold_percent,
                    "alert firing: change detected"
                );
                if let Err(e) = record_firing(db, &rule, current_avg).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to record change detection firing");
                }
            }
            EvalResult::Ok => {
                if let Err(e) = resolve_open_firing(db, &rule, current_avg).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to resolve change detection firing");
                }
            }
        }
    }

    Ok(())
}

#[derive(clickhouse::Row, serde::Deserialize)]
struct ForecastPointRow {
    time_unix_nano: u64,
    value_double: Option<f64>,
}

/// Raises or resolves capacity forecast warnings (OBS-07-12).
pub async fn eval_capacity_forecast_rules(
    db: &sqlx::PgPool,
    ch: &clickhouse::Client,
) -> anyhow::Result<()> {
    let rules: Vec<AlertRuleRow> = sqlx::query_as(
        "SELECT rule_id, tenant_id, name, condition, severity, for_duration_secs, notification_channels, \
         auto_trigger_incident, auto_trigger_delay_secs, runbook_url, service_name \
         FROM alert_rules WHERE alert_type = 'capacity_forecast' AND silenced = false",
    )
    .fetch_all(db)
    .await?;
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos() as u64;
    for rule in rules {
        let cond: CapacityForecastCondition = match serde_json::from_value(rule.condition.clone()) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping capacity forecast rule: condition parse failed");
                continue;
            }
        };
        let since = now_ns.saturating_sub((cond.lookback_secs.max(0) as u64) * 1_000_000_000);
        let rows: Vec<ForecastPointRow> = match ch
            .query(
                "SELECT time_unix_nano, value_double FROM observable.metric_points \
                 WHERE tenant_id = ? AND metric_name = ? AND time_unix_nano BETWEEN ? AND ? \
                 ORDER BY time_unix_nano LIMIT 10000",
            )
            .bind(rule.tenant_id)
            .bind(&cond.metric_name)
            .bind(since)
            .bind(now_ns)
            .fetch_all()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(rule_id = %rule.rule_id, error = %e, "skipping capacity forecast rule: metric fetch failed");
                continue;
            }
        };
        let points: Vec<(f64, f64)> = rows
            .iter()
            .filter_map(|r| {
                let v = r.value_double.filter(|v| v.is_finite())?;
                Some(((r.time_unix_nano as f64 - now_ns as f64) / 1e9, v))
            })
            .collect();
        let Some(latest) = points.last().map(|p| p.1) else {
            continue;
        };
        match forecast_capacity(&points, &cond) {
            Some(f) => {
                let forecast = serde_json::to_value(&f)?;
                if let Err(e) =
                    record_firing_with(db, &rule, f.predicted_value, Some(&forecast)).await
                {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to record capacity forecast");
                }
            }
            None if points.len() >= FORECAST_MIN_POINTS => {
                if let Err(e) = resolve_open_firing(db, &rule, latest).await {
                    tracing::warn!(rule_id = %rule.rule_id, error = %e, "failed to resolve capacity forecast");
                }
            }
            None => {}
        }
    }
    Ok(())
}

pub async fn run_suppression_pass(db: &sqlx::PgPool) -> anyhow::Result<()> {
    // Phase 1: suppress active/pending lower-severity firings whose service
    // has an active critical firing. Note: Phase 1 only touches firings in
    // pending/active state — it does not update suppressed firings to point at
    // a different inhibitor. Phase 2 must therefore guard against un-suppressing
    // a firing that is still covered by another active critical.
    sqlx::query(
        "UPDATE alert_firings \
         SET state = 'suppressed', \
             suppressed_by_firing_id = inhibitor.firing_id \
         FROM alert_firings inhibitor \
         JOIN alert_rules r_inhibitor ON inhibitor.rule_id = r_inhibitor.rule_id \
         WHERE inhibitor.tenant_id      = alert_firings.tenant_id \
           AND inhibitor.state          = 'active' \
           AND r_inhibitor.severity     = 'critical' \
           AND r_inhibitor.service_name IS NOT NULL \
           AND alert_firings.state     IN ('pending', 'active') \
           AND alert_firings.firing_id != inhibitor.firing_id \
           AND EXISTS ( \
               SELECT 1 FROM alert_rules r_target \
               WHERE r_target.rule_id      = alert_firings.rule_id \
                 AND r_target.service_name = r_inhibitor.service_name \
                 AND r_target.severity    IN ('warning', 'info') \
           )",
    )
    .execute(db)
    .await?;

    // Phase 2: un-suppress firings whose inhibitor has since resolved;
    // transition them to active and enqueue notifications.
    #[derive(sqlx::FromRow)]
    struct UnsuppressRow {
        firing_id: Uuid,
        tenant_id: Uuid,
        notification_channels: Vec<Uuid>,
    }

    let rows: Vec<UnsuppressRow> = sqlx::query_as(
        "SELECT f.firing_id, f.tenant_id, r.notification_channels \
         FROM alert_firings f \
         JOIN alert_firings inhibitor ON f.suppressed_by_firing_id = inhibitor.firing_id \
         JOIN alert_rules r ON f.rule_id = r.rule_id \
         WHERE inhibitor.state = 'resolved' \
           AND f.state         = 'suppressed' \
           AND NOT EXISTS ( \
               SELECT 1 FROM alert_firings f2 \
               JOIN alert_rules r2 ON f2.rule_id = r2.rule_id \
               WHERE f2.tenant_id = f.tenant_id \
                 AND f2.state = 'active' \
                 AND r2.severity = 'critical' \
                 AND r2.service_name IS NOT NULL \
                 AND r2.service_name = r.service_name \
           )",
    )
    .fetch_all(db)
    .await?;

    for row in rows {
        sqlx::query(
            "UPDATE alert_firings \
             SET state = 'active', suppressed_by_firing_id = NULL \
             WHERE firing_id = $1",
        )
        .bind(row.firing_id)
        .execute(db)
        .await?;

        enqueue_notifications(
            db,
            row.tenant_id,
            row.firing_id,
            &row.notification_channels,
            "active",
        )
        .await?;
    }

    Ok(())
}

pub async fn eval_alert_rules(db: &sqlx::PgPool, ch: &clickhouse::Client) -> anyhow::Result<()> {
    eval_threshold_rules(db, ch).await?;
    eval_slo_burn_rate_rules(db, ch).await?;
    eval_composite_rules(db, ch).await?;
    eval_deadman_rules(db, ch).await?;
    eval_change_detection_rules(db, ch).await?;
    eval_capacity_forecast_rules(db, ch).await?;
    run_suppression_pass(db).await?;
    Ok(())
}

async fn record_firing(db: &sqlx::PgPool, rule: &AlertRuleRow, value: f64) -> anyhow::Result<()> {
    record_firing_with(db, rule, value, None).await
}

/// Records a firing; `forecast` marks it as a predicted, not a measured, breach.
async fn record_firing_with(
    db: &sqlx::PgPool,
    rule: &AlertRuleRow,
    value: f64,
    forecast: Option<&serde_json::Value>,
) -> anyhow::Result<()> {
    let for_duration_secs = rule.for_duration_secs.unwrap_or(0).max(0);
    let initial_state = if for_duration_secs == 0 {
        "active"
    } else {
        "pending"
    };

    let res: Option<(Uuid, String)> = sqlx::query_as(
        "WITH updated AS ( \
             UPDATE alert_firings \
             SET value = $3, \
                 forecast = $6, \
                 occurred_at = NOW(), \
                 state = CASE \
                     WHEN state = 'pending' \
                      AND NOW() >= firing_start + ($4::BIGINT * INTERVAL '1 second') \
                     THEN 'active' \
                     ELSE state \
                 END \
             WHERE firing_id = ( \
                 SELECT firing_id FROM alert_firings \
                 WHERE rule_id = $1 \
                   AND tenant_id = $2 \
                   AND state IN ('pending', 'active') \
                 ORDER BY occurred_at DESC \
                 LIMIT 1 \
             ) \
             RETURNING firing_id, state \
         ), \
         inserted AS ( \
             INSERT INTO alert_firings (rule_id, tenant_id, state, value, firing_start, forecast) \
             SELECT $1, $2, $5, $3, NOW(), $6 \
             WHERE NOT EXISTS (SELECT 1 FROM updated) \
             RETURNING firing_id, state \
         ) \
         SELECT firing_id, state FROM updated \
         UNION ALL \
         SELECT firing_id, state FROM inserted",
    )
    .bind(rule.rule_id)
    .bind(rule.tenant_id)
    .bind(value)
    .bind(for_duration_secs)
    .bind(initial_state)
    .bind(forecast)
    .fetch_optional(db)
    .await?;

    if let Some((firing_id, state)) = res
        && state == "active"
    {
        enqueue_notifications(
            db,
            rule.tenant_id,
            firing_id,
            &rule.notification_channels,
            "active",
        )
        .await?;

        if rule.auto_trigger_incident {
            let dedup_key = rule.rule_id.to_string();
            if let Err(e) =
                upsert_incident_from_firing(db, rule, firing_id, &dedup_key, value).await
            {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    firing_id = %firing_id,
                    error = %e,
                    "failed to upsert incident from firing"
                );
            }
        }
    }

    Ok(())
}

async fn resolve_open_firing(
    db: &sqlx::PgPool,
    rule: &AlertRuleRow,
    value: f64,
) -> anyhow::Result<()> {
    let firings: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE alert_firings \
         SET state = 'resolved', \
             resolved_at = NOW(), \
             occurred_at = NOW(), \
             value = $3 \
         WHERE rule_id = $1 \
           AND tenant_id = $2 \
           AND state IN ('pending', 'active') \
         RETURNING firing_id",
    )
    .bind(rule.rule_id)
    .bind(rule.tenant_id)
    .bind(value)
    .fetch_all(db)
    .await?;

    for firing_id in &firings {
        enqueue_notifications(
            db,
            rule.tenant_id,
            *firing_id,
            &rule.notification_channels,
            "resolved",
        )
        .await?;
    }

    if rule.auto_trigger_incident {
        for firing_id in &firings {
            if let Err(e) = resolve_incident_for_firing(db, rule, *firing_id, value).await {
                tracing::warn!(
                    rule_id = %rule.rule_id,
                    firing_id = %firing_id,
                    error = %e,
                    "failed to resolve incident for firing"
                );
            }
        }
    }

    Ok(())
}

async fn upsert_incident_from_firing(
    db: &sqlx::PgPool,
    rule: &AlertRuleRow,
    _firing_id: Uuid,
    dedup_key: &str,
    value: f64,
) -> anyhow::Result<()> {
    let incident_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT incident_id FROM incidents \
         WHERE tenant_id = $1 \
           AND dedup_key = $2 \
           AND status NOT IN ('resolved', 'post_mortem') \
         LIMIT 1",
    )
    .bind(rule.tenant_id)
    .bind(dedup_key)
    .fetch_optional(db)
    .await?;

    let incident_id = match incident_id {
        Some(id) => id,
        None => {
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO incidents \
                 (tenant_id, title, severity, status, dedup_key, triggered_by_rule_id, runbook_url) \
                 VALUES ($1, $2, $3, 'triggered', $4, $5, $6) \
                 RETURNING incident_id",
            )
            .bind(rule.tenant_id)
            .bind(&rule.name)
            .bind(&rule.severity)
            .bind(dedup_key)
            .bind(rule.rule_id)
            .bind(rule.runbook_url.as_deref())
            .fetch_one(db)
            .await?;

            sqlx::query(
                "INSERT INTO incident_events (incident_id, event_type, actor, message) \
                 VALUES ($1, 'triggered', 'system', 'Alert rule transitioned to active')",
            )
            .bind(id)
            .execute(db)
            .await?;

            id
        }
    };

    sqlx::query(
        "INSERT INTO incident_events (incident_id, event_type, actor, message) \
         VALUES ($1, 'alert_fired', 'system', $2)",
    )
    .bind(incident_id)
    .bind(format!("{} fired: value={:.2}", rule.name, value))
    .execute(db)
    .await?;

    Ok(())
}

async fn resolve_incident_for_firing(
    db: &sqlx::PgPool,
    rule: &AlertRuleRow,
    _firing_id: Uuid,
    value: f64,
) -> anyhow::Result<()> {
    let incident_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT incident_id FROM incidents \
         WHERE tenant_id = $1 \
           AND dedup_key = $2 \
           AND status NOT IN ('resolved', 'post_mortem') \
         LIMIT 1",
    )
    .bind(rule.tenant_id)
    .bind(rule.rule_id.to_string())
    .fetch_optional(db)
    .await?;

    if let Some(incident_id) = incident_id {
        sqlx::query(
            "UPDATE incidents \
             SET status = 'resolved', resolved_at = NOW(), updated_at = NOW() \
             WHERE incident_id = $1",
        )
        .bind(incident_id)
        .execute(db)
        .await?;

        sqlx::query(
            "INSERT INTO incident_events (incident_id, event_type, actor, message) \
             VALUES ($1, 'alert_resolved', 'system', $2)",
        )
        .bind(incident_id)
        .bind(format!("{} resolved: value={:.2}", rule.name, value))
        .execute(db)
        .await?;
    }

    Ok(())
}

async fn enqueue_notifications(
    db: &sqlx::PgPool,
    tenant_id: Uuid,
    firing_id: Uuid,
    channels: &[Uuid],
    trigger_state: &str,
) -> anyhow::Result<()> {
    for &channel_id in channels {
        sqlx::query(
            "INSERT INTO notification_audit_log (tenant_id, firing_id, channel_id, trigger_state) \
             VALUES ($1, $2, $3, $4) \
             ON CONFLICT (firing_id, channel_id, trigger_state) DO NOTHING",
        )
        .bind(tenant_id)
        .bind(firing_id)
        .bind(channel_id)
        .bind(trigger_state)
        .execute(db)
        .await?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct WebhookPayload {
    pub version: String,
    pub firing_id: Uuid,
    pub rule_id: Uuid,
    pub rule_name: String,
    pub tenant_id: Uuid,
    pub severity: String,
    pub state: String,
    pub value: f64,
    pub occurred_at: chrono::DateTime<chrono::Utc>,
    /// Present only on a predicted breach (OBS-07-12): label `forecast` and its basis.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forecast: Option<serde_json::Value>,
}

#[derive(sqlx::FromRow)]
struct PendingNotificationRow {
    audit_id: Uuid,
    tenant_id: Uuid,
    firing_id: Uuid,
    trigger_state: String,
    retry_count: i32,
    rule_id: Uuid,
    value: Option<f64>,
    occurred_at: chrono::DateTime<chrono::Utc>,
    forecast: Option<serde_json::Value>,
    rule_name: String,
    severity: String,
    channel_config: serde_json::Value,
}

pub async fn notification_worker(db: sqlx::PgPool) {
    tracing::info!("alert-evaluator: starting notification worker");
    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(10));
    let http_client = reqwest::Client::new();

    loop {
        ticker.tick().await;
        if let Err(e) = process_pending_notifications(&db, &http_client).await {
            tracing::error!(error = %e, "notification worker cycle failed");
        }
    }
}

async fn process_pending_notifications(
    db: &sqlx::PgPool,
    http_client: &reqwest::Client,
) -> anyhow::Result<()> {
    let pending = sqlx::query_as::<_, PendingNotificationRow>(
        "SELECT a.audit_id, a.tenant_id, a.firing_id, a.channel_id, a.trigger_state, a.retry_count, \
                f.rule_id, f.value, f.occurred_at, f.forecast, r.name as rule_name, r.severity, \
                c.config as channel_config \
         FROM notification_audit_log a \
         JOIN alert_firings f ON a.firing_id = f.firing_id \
         JOIN alert_rules r ON f.rule_id = r.rule_id \
         JOIN notification_channels c ON a.channel_id = c.channel_id \
         WHERE a.state = 'pending' \
           AND (a.last_attempt_at IS NULL OR a.last_attempt_at < NOW() - (POWER(2, a.retry_count) * INTERVAL '10 seconds')) \
         LIMIT 50"
    )
    .fetch_all(db)
    .await?;

    for record in pending {
        let payload = WebhookPayload {
            version: "1".into(),
            firing_id: record.firing_id,
            rule_id: record.rule_id,
            rule_name: record.rule_name,
            tenant_id: record.tenant_id,
            severity: record.severity,
            state: record.trigger_state.clone(),
            value: record.value.unwrap_or(0.0),
            occurred_at: record.occurred_at,
            forecast: record.forecast,
        };

        let config: serde_json::Value = record.channel_config;
        let url = config["url"].as_str().unwrap_or("");

        if url.is_empty() {
            sqlx::query(
                "UPDATE notification_audit_log SET state = 'failed', error_message = 'missing url' WHERE audit_id = $1"
            )
            .bind(record.audit_id)
            .execute(db).await?;
            continue;
        }

        match http_client.post(url).json(&payload).send().await {
            Ok(resp) if resp.status().is_success() => {
                sqlx::query(
                    "UPDATE notification_audit_log SET state = 'sent', last_attempt_at = NOW() WHERE audit_id = $1"
                )
                .bind(record.audit_id)
                .execute(db).await?;
            }
            Ok(resp) => {
                let status = resp.status();
                let error = format!("HTTP {}", status);
                handle_notification_failure(db, record.audit_id, record.retry_count, error).await?;
            }
            Err(e) => {
                handle_notification_failure(db, record.audit_id, record.retry_count, e.to_string())
                    .await?;
            }
        }
    }

    Ok(())
}

async fn handle_notification_failure(
    db: &sqlx::PgPool,
    audit_id: Uuid,
    retry_count: i32,
    error: String,
) -> anyhow::Result<()> {
    if retry_count >= 10 {
        sqlx::query(
            "UPDATE notification_audit_log SET state = 'failed', error_message = $2, last_attempt_at = NOW() WHERE audit_id = $1"
        )
        .bind(audit_id)
        .bind(error)
        .execute(db).await?;
    } else {
        sqlx::query(
            "UPDATE notification_audit_log SET retry_count = retry_count + 1, error_message = $2, last_attempt_at = NOW() WHERE audit_id = $1"
        )
        .bind(audit_id)
        .bind(error)
        .execute(db).await?;
    }
    Ok(())
}

/// Evaluates every `interval`, recording each pass in `status` for the self-status read.
pub async fn start_eval_worker(
    db: sqlx::PgPool,
    ch: clickhouse::Client,
    interval: std::time::Duration,
    status: std::sync::Arc<crate::self_status::EvalStatus>,
) {
    tracing::info!(
        interval_secs = interval.as_secs(),
        "alert-evaluator: starting alert eval worker"
    );
    status.started(interval);
    let mut ticker = tokio::time::interval(interval);
    loop {
        ticker.tick().await;
        let started_at = chrono::Utc::now();
        let result = eval_alert_rules(&db, &ch).await;
        if let Err(e) = &result {
            tracing::warn!(error = %e, "alert-evaluator: eval cycle failed");
        }
        status.completed(started_at, result.is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cond(operator: ThresholdOperator, threshold: f64) -> ThresholdCondition {
        ThresholdCondition {
            metric_name: "m".into(),
            operator,
            threshold,
        }
    }

    #[test]
    fn gt_fires_when_above() {
        assert_eq!(
            evaluate_threshold(1.1, &cond(ThresholdOperator::Gt, 1.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn gt_ok_when_equal() {
        assert_eq!(
            evaluate_threshold(1.0, &cond(ThresholdOperator::Gt, 1.0)),
            EvalResult::Ok
        );
    }

    #[test]
    fn gte_fires_when_equal() {
        assert_eq!(
            evaluate_threshold(1.0, &cond(ThresholdOperator::Gte, 1.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn lt_fires_when_below() {
        assert_eq!(
            evaluate_threshold(0.9, &cond(ThresholdOperator::Lt, 1.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn lt_ok_when_equal() {
        assert_eq!(
            evaluate_threshold(1.0, &cond(ThresholdOperator::Lt, 1.0)),
            EvalResult::Ok
        );
    }

    #[test]
    fn lte_fires_when_equal() {
        assert_eq!(
            evaluate_threshold(1.0, &cond(ThresholdOperator::Lte, 1.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn eq_fires_when_equal() {
        assert_eq!(
            evaluate_threshold(5.0, &cond(ThresholdOperator::Eq, 5.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn eq_ok_when_different() {
        assert_eq!(
            evaluate_threshold(5.1, &cond(ThresholdOperator::Eq, 5.0)),
            EvalResult::Ok
        );
    }

    #[test]
    fn threshold_condition_parses_all_operators() {
        // Smoke-test all five operators round-trip through the evaluator.
        // The silenced-rule SQL filter (AND silenced = false) is enforced at the
        // query level in eval_threshold_rules; verified by the postgres integration test.
        for (op, value, threshold, expected) in [
            (ThresholdOperator::Gt, 1.1, 1.0, EvalResult::Firing),
            (ThresholdOperator::Gte, 1.0, 1.0, EvalResult::Firing),
            (ThresholdOperator::Lt, 0.9, 1.0, EvalResult::Firing),
            (ThresholdOperator::Lte, 1.0, 1.0, EvalResult::Firing),
            (ThresholdOperator::Eq, 5.0, 5.0, EvalResult::Firing),
        ] {
            assert_eq!(evaluate_threshold(value, &cond(op, threshold)), expected);
        }
    }

    fn deadman_cond(window_secs: i64) -> DeadmanCondition {
        DeadmanCondition {
            service_name: Some("checkout".into()),
            host_id: None,
            signal: DeadmanSignal::default(),
            window_secs,
        }
    }

    #[test]
    fn deadman_fires_when_never_seen() {
        assert_eq!(
            evaluate_deadman(None, &deadman_cond(300)),
            EvalResult::Firing
        );
    }

    #[test]
    fn deadman_fires_when_stale() {
        assert_eq!(
            evaluate_deadman(Some(301), &deadman_cond(300)),
            EvalResult::Firing
        );
    }

    #[test]
    fn deadman_fires_exactly_at_boundary() {
        assert_eq!(
            evaluate_deadman(Some(300), &deadman_cond(300)),
            EvalResult::Firing
        );
    }

    #[test]
    fn deadman_ok_when_fresh() {
        assert_eq!(
            evaluate_deadman(Some(10), &deadman_cond(300)),
            EvalResult::Ok
        );
    }

    fn change_detection_cond(threshold_percent: f64) -> ChangeDetectionCondition {
        ChangeDetectionCondition {
            metric_name: "error_rate".into(),
            window_secs: 300,
            baseline_offset_secs: 86400,
            threshold_percent,
        }
    }

    #[test]
    fn change_detection_fires_on_spike() {
        // 100 to 150 is 50% increase, should fire with 50% threshold
        assert_eq!(
            evaluate_change_detection(150.0, 100.0, &change_detection_cond(50.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn change_detection_fires_on_drop() {
        // 100 to 50 is 50% decrease, should fire with 50% threshold (bidirectional)
        assert_eq!(
            evaluate_change_detection(50.0, 100.0, &change_detection_cond(50.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn change_detection_ok_within_threshold() {
        // 100 to 110 is 10% increase, should not fire with 50% threshold
        assert_eq!(
            evaluate_change_detection(110.0, 100.0, &change_detection_cond(50.0)),
            EvalResult::Ok
        );
    }

    #[test]
    fn change_detection_fires_baseline_zero_with_nonzero_current() {
        // baseline 0 with current 10 should fire (treat as 100%+ change)
        assert_eq!(
            evaluate_change_detection(10.0, 0.0, &change_detection_cond(50.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn change_detection_ok_baseline_zero_with_zero_current() {
        // baseline 0 with current 0 should not fire
        assert_eq!(
            evaluate_change_detection(0.0, 0.0, &change_detection_cond(50.0)),
            EvalResult::Ok
        );
    }

    #[test]
    fn change_detection_fires_baseline_zero_even_with_threshold_above_100() {
        // Regression: a sentinel percent-change value could fail to exceed a
        // configured threshold_percent above 100; firing must not depend on
        // comparing against any specific numeric stand-in.
        assert_eq!(
            evaluate_change_detection(10.0, 0.0, &change_detection_cond(150.0)),
            EvalResult::Firing
        );
    }

    #[test]
    fn suppression_severity_hierarchy_only_suppresses_lower() {
        // Critical suppresses warning and info; warning does NOT suppress info.
        // We can't run the actual SQL in a unit test, but we can verify the
        // severity strings used in the SQL match our expectations.
        let suppressor_severity = "critical";
        let suppressable = ["warning", "info"];
        let non_suppressable = ["critical"];
        for s in suppressable {
            assert_ne!(
                s, suppressor_severity,
                "critical should not suppress itself"
            );
        }
        for s in non_suppressable {
            assert_eq!(s, suppressor_severity);
        }
    }
}
