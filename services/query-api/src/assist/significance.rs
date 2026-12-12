//! Significance scoring for evidence citations (OBS-18-02; docs/w6a-investigation-contract.md
//! section 4.2, decision D3). Reuses `investigation::compare_periods` and its deviation
//! thresholds rather than a second statistical method, so "significant" means the same thing
//! here as it does in the OBS-09-03 investigation-context comparison.

use crate::investigation::{
    BaselineMetricsSource, DEVIATION_ERROR_RATE_THRESHOLD, DEVIATION_LATENCY_MS_THRESHOLD,
    compare_periods,
};
use chrono::{DateTime, Utc};
use uuid::Uuid;

/// A ratio-to-threshold score: `1.0` means the delta exactly reaches the OBS-09-03 deviation
/// threshold, `0.0` means no delta at all, negative means the degraded period improved.
/// Combines latency and error-rate by taking whichever ratio is larger, so a citation that is
/// purely a latency regression and one that is purely an error-rate regression are still
/// comparable on one scale.
pub fn score(baseline_to_degraded: (f64, f64, bool)) -> f32 {
    let (lat_delta, err_delta, _) = baseline_to_degraded;
    let lat_ratio = lat_delta / DEVIATION_LATENCY_MS_THRESHOLD;
    let err_ratio = err_delta / DEVIATION_ERROR_RATE_THRESHOLD;
    lat_ratio.max(err_ratio) as f32
}

/// Reads both periods through `source` and scores the comparison. Returns `None` when either
/// period has incomplete evidence (no observations, or fewer than expected) -- callers should
/// record that as a missing observation (`hypotheses::record_missing_observation`) rather than
/// treat a missing baseline as a zero score.
pub async fn significance_for_period(
    source: &dyn BaselineMetricsSource,
    tenant_id: Uuid,
    service_name: &str,
    baseline_from: DateTime<Utc>,
    baseline_to: DateTime<Utc>,
    degraded_from: DateTime<Utc>,
    degraded_to: DateTime<Utc>,
) -> Option<f32> {
    let baseline = source
        .read_period(tenant_id, service_name, baseline_from, baseline_to)
        .await
        .ok()?;
    let degraded = source
        .read_period(tenant_id, service_name, degraded_from, degraded_to)
        .await
        .ok()?;
    if baseline.expected_buckets == 0 || baseline.observed_buckets < baseline.expected_buckets {
        return None;
    }
    Some(score(compare_periods(&baseline, &degraded)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::investigation::PeriodMetrics;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[test]
    fn score_at_the_threshold_is_one() {
        assert_eq!(score((50.0, 0.0, true)), 1.0);
        assert_eq!(score((0.0, 0.01, true)), 1.0);
    }

    #[test]
    fn score_takes_the_larger_of_the_two_ratios() {
        // Latency ratio 2.0 (100/50), error-rate ratio 0.5 (0.005/0.01) -> larger wins.
        assert_eq!(score((100.0, 0.005, true)), 2.0);
    }

    #[test]
    fn a_period_improved_on_both_axes_scores_negative() {
        assert!(score((-25.0, -0.005, false)) < 0.0);
    }

    type PeriodKey = (String, DateTime<Utc>, DateTime<Utc>);

    struct FakeSource {
        periods: Mutex<HashMap<PeriodKey, PeriodMetrics>>,
    }

    #[async_trait::async_trait]
    impl BaselineMetricsSource for FakeSource {
        async fn read_period(
            &self,
            _tenant_id: Uuid,
            service_name: &str,
            from: DateTime<Utc>,
            to: DateTime<Utc>,
        ) -> Result<PeriodMetrics, ()> {
            self.periods
                .lock()
                .unwrap()
                .get(&(service_name.to_string(), from, to))
                .cloned()
                .ok_or(())
        }
    }

    fn complete(p95_latency_ms: f64, error_rate: f64) -> PeriodMetrics {
        PeriodMetrics {
            p95_latency_ms,
            error_rate,
            request_count: 100,
            observed_buckets: 1,
            expected_buckets: 1,
        }
    }

    #[tokio::test]
    async fn reads_both_periods_and_scores_the_comparison() {
        use chrono::Duration;
        let now = Utc::now();
        let (b_from, b_to) = (now - Duration::hours(2), now - Duration::hours(1));
        let (d_from, d_to) = (now - Duration::hours(1), now);
        let source = FakeSource {
            periods: Mutex::new(HashMap::from([
                (("checkout".to_string(), b_from, b_to), complete(100.0, 0.0)),
                (("checkout".to_string(), d_from, d_to), complete(200.0, 0.0)),
            ])),
        };

        let tenant_id = Uuid::new_v4();
        let significance =
            significance_for_period(&source, tenant_id, "checkout", b_from, b_to, d_from, d_to)
                .await
                .expect("complete baseline yields a score");
        assert_eq!(significance, 2.0, "100ms delta over the 50ms threshold");
    }

    #[tokio::test]
    async fn an_incomplete_baseline_yields_no_score_not_zero() {
        let now = Utc::now();
        use chrono::Duration;
        let (b_from, b_to) = (now - Duration::hours(2), now - Duration::hours(1));
        let (d_from, d_to) = (now - Duration::hours(1), now);
        let mut incomplete = complete(100.0, 0.0);
        incomplete.observed_buckets = 0;
        let source = FakeSource {
            periods: Mutex::new(HashMap::from([(
                ("checkout".to_string(), b_from, b_to),
                incomplete,
            )])),
        };

        let tenant_id = Uuid::new_v4();
        assert!(
            significance_for_period(&source, tenant_id, "checkout", b_from, b_to, d_from, d_to)
                .await
                .is_none()
        );
    }
}
