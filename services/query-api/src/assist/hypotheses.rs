//! Competing hypotheses and evidence citations (OBS-38-02, 11, 12, 13; OBS-18-02;
//! docs/w6a-investigation-contract.md section 4.2). Significance scoring itself (reusing
//! `investigation.rs`'s `BaselineMetricsSource` comparator, per D3) is a follow-up slice --
//! `add_evidence` accepts a caller-computed `significance`, it does not compute one.

use chrono::{DateTime, Utc};
use sqlx::{PgPool, Row};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Unconfirmed,
    Confirmed,
    Rejected,
}

impl Status {
    fn parse(s: &str) -> Self {
        match s {
            "confirmed" => Status::Confirmed,
            "rejected" => Status::Rejected,
            _ => Status::Unconfirmed,
        }
    }
}

pub async fn create(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
    explanation: &str,
    confidence: f32,
) -> sqlx::Result<Uuid> {
    let hypothesis_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assist.hypotheses (investigation_id, tenant_id, explanation, confidence) \
         VALUES ($1, $2, $3, $4) RETURNING hypothesis_id",
    )
    .bind(investigation_id)
    .bind(tenant_id)
    .bind(explanation)
    .bind(confidence)
    .fetch_one(pool)
    .await?;
    Ok(hypothesis_id)
}

#[allow(clippy::too_many_arguments)]
pub async fn add_evidence(
    pool: &PgPool,
    tenant_id: Uuid,
    hypothesis_id: Uuid,
    kind: &str,
    polarity: &str,
    source_query: &str,
    significance: Option<f32>,
    observed_at: DateTime<Utc>,
) -> sqlx::Result<Uuid> {
    let evidence_ref_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assist.evidence_refs \
         (hypothesis_id, tenant_id, kind, polarity, source_query, significance, observed_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING evidence_ref_id",
    )
    .bind(hypothesis_id)
    .bind(tenant_id)
    .bind(kind)
    .bind(polarity)
    .bind(source_query)
    .bind(significance)
    .bind(observed_at)
    .fetch_one(pool)
    .await?;
    Ok(evidence_ref_id)
}

/// Promotes an `unconfirmed` hypothesis to `confirmed` when every contradicting citation is
/// itself superseded by a later supporting citation from the same evidence source (same
/// `kind` and `source_query`), or there are no contradicting citations at all. Never touches
/// a `rejected` hypothesis -- that status is set only by human adjudication (W6b) and is
/// never automatically reinstated or promoted.
pub async fn recompute_status(
    pool: &PgPool,
    tenant_id: Uuid,
    hypothesis_id: Uuid,
) -> sqlx::Result<Status> {
    let current: Option<String> = sqlx::query_scalar(
        "SELECT status FROM assist.hypotheses WHERE tenant_id = $1 AND hypothesis_id = $2",
    )
    .bind(tenant_id)
    .bind(hypothesis_id)
    .fetch_optional(pool)
    .await?;
    let Some(current) = current else {
        return Ok(Status::Unconfirmed);
    };
    if current == "rejected" {
        return Ok(Status::Rejected);
    }

    let eligible: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS ( \
           SELECT 1 FROM assist.evidence_refs c \
           WHERE c.hypothesis_id = $1 AND c.polarity = 'contradicting' \
           AND NOT EXISTS ( \
             SELECT 1 FROM assist.evidence_refs s \
             WHERE s.hypothesis_id = c.hypothesis_id AND s.polarity = 'supporting' \
             AND s.kind = c.kind AND s.source_query = c.source_query \
             AND s.observed_at > c.observed_at \
           ) \
         )",
    )
    .bind(hypothesis_id)
    .fetch_one(pool)
    .await?;

    let new_status = if eligible { "confirmed" } else { "unconfirmed" };
    sqlx::query(
        "UPDATE assist.hypotheses SET status = $1 WHERE tenant_id = $2 AND hypothesis_id = $3",
    )
    .bind(new_status)
    .bind(tenant_id)
    .bind(hypothesis_id)
    .execute(pool)
    .await?;
    Ok(Status::parse(new_status))
}

/// Appends to `missing_observations` rather than overwriting it, so a hypothesis that depends
/// on an unemitted signal (or a citation withheld by access control, OBS-18-07, once wired)
/// accumulates every such gap instead of losing earlier ones.
pub async fn record_missing_observation(
    pool: &PgPool,
    tenant_id: Uuid,
    hypothesis_id: Uuid,
    description: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE assist.hypotheses SET missing_observations = missing_observations || to_jsonb($1::text) \
         WHERE tenant_id = $2 AND hypothesis_id = $3",
    )
    .bind(description)
    .bind(tenant_id)
    .bind(hypothesis_id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Hypothesis ids for `investigation_id`, ordered by their most significant citation
/// descending (nulls -- no citation yet, or none scored -- sort last), for OBS-18-02's
/// "orders hypotheses by their most significant citation, not by recency."
pub async fn ranked_by_significance(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Vec<(Uuid, Option<f32>)>> {
    let rows = sqlx::query(
        "SELECT h.hypothesis_id, MAX(e.significance) AS top_significance \
         FROM assist.hypotheses h \
         LEFT JOIN assist.evidence_refs e ON e.hypothesis_id = h.hypothesis_id \
         WHERE h.tenant_id = $1 AND h.investigation_id = $2 \
         GROUP BY h.hypothesis_id \
         ORDER BY top_significance DESC NULLS LAST",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get("hypothesis_id"), r.get("top_significance")))
        .collect())
}
