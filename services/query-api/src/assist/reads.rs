//! Read queries backing `/v1/assist/*` (`assist/routes.rs`). `investigations.rs`/`lifecycle.rs`
//! stay pure write/transition helpers; this module assembles the joined views an HTTP response
//! needs (investigation + policy limits, triggers, hypotheses + their evidence, audit trail).

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct InvestigationRow {
    pub investigation_id: Uuid,
    pub state: String,
    pub scope_service_id: Uuid,
    pub owner_principal_id: Option<Uuid>,
    pub policy_missing: bool,
    pub opened_at: DateTime<Utc>,
    pub closed_at: Option<DateTime<Utc>>,
    pub cost_used: i32,
    pub elapsed_used_seconds: i32,
    pub retries_used: i32,
    pub cost_limit_units: i32,
    pub elapsed_limit_seconds: i32,
    pub retry_limit: i32,
}

pub async fn get_investigation(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Option<InvestigationRow>> {
    sqlx::query_as(
        "SELECT i.investigation_id, i.state, i.scope_service_id, i.owner_principal_id, \
         i.policy_missing, i.opened_at, i.closed_at, i.cost_used, i.elapsed_used_seconds, \
         i.retries_used, p.cost_limit_units, p.elapsed_limit_seconds, p.retry_limit \
         FROM assist.investigations i \
         JOIN assist.investigation_policies p ON p.policy_id = i.policy_id \
         WHERE i.tenant_id = $1 AND i.investigation_id = $2",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_optional(pool)
    .await
}

pub async fn list_investigations(
    pool: &PgPool,
    tenant_id: Uuid,
    scope_service_id: Option<Uuid>,
    state: Option<&str>,
) -> sqlx::Result<Vec<InvestigationRow>> {
    sqlx::query_as(
        "SELECT i.investigation_id, i.state, i.scope_service_id, i.owner_principal_id, \
         i.policy_missing, i.opened_at, i.closed_at, i.cost_used, i.elapsed_used_seconds, \
         i.retries_used, p.cost_limit_units, p.elapsed_limit_seconds, p.retry_limit \
         FROM assist.investigations i \
         JOIN assist.investigation_policies p ON p.policy_id = i.policy_id \
         WHERE i.tenant_id = $1 \
           AND ($2::uuid IS NULL OR i.scope_service_id = $2) \
           AND ($3::text IS NULL OR i.state = $3) \
         ORDER BY i.opened_at DESC",
    )
    .bind(tenant_id)
    .bind(scope_service_id)
    .bind(state)
    .fetch_all(pool)
    .await
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct TriggerRow {
    pub incident_id: Uuid,
    pub event_ref: String,
    pub received_at: DateTime<Utc>,
}

pub async fn list_triggers(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Vec<TriggerRow>> {
    sqlx::query_as(
        "SELECT incident_id, event_ref, received_at FROM assist.investigation_triggers \
         WHERE tenant_id = $1 AND investigation_id = $2 ORDER BY received_at ASC",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_all(pool)
    .await
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct EvidenceRow {
    pub evidence_ref_id: Uuid,
    pub kind: String,
    pub polarity: String,
    pub source_query: String,
    pub significance: Option<f32>,
    pub observed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HypothesisRow {
    pub hypothesis_id: Uuid,
    pub explanation: String,
    pub confidence: f32,
    pub status: String,
    pub missing_observations: serde_json::Value,
    pub evidence: Vec<EvidenceRow>,
}

#[derive(sqlx::FromRow)]
struct HypothesisOnlyRow {
    hypothesis_id: Uuid,
    explanation: String,
    confidence: f32,
    status: String,
    missing_observations: serde_json::Value,
}

/// Hypotheses for an investigation with their evidence, ordered by
/// `hypotheses::ranked_by_significance` (OBS-18-02: most prominent first, not most recent).
pub async fn list_hypotheses_with_evidence(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Vec<HypothesisRow>> {
    let order =
        super::hypotheses::ranked_by_significance(pool, tenant_id, investigation_id).await?;

    let rows: Vec<HypothesisOnlyRow> = sqlx::query_as(
        "SELECT hypothesis_id, explanation, confidence, status, missing_observations \
         FROM assist.hypotheses WHERE tenant_id = $1 AND investigation_id = $2",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_all(pool)
    .await?;
    let mut by_id: std::collections::HashMap<Uuid, HypothesisOnlyRow> =
        rows.into_iter().map(|r| (r.hypothesis_id, r)).collect();

    let mut out = Vec::with_capacity(order.len());
    for (hypothesis_id, _significance) in order {
        let Some(row) = by_id.remove(&hypothesis_id) else {
            continue;
        };
        let evidence: Vec<EvidenceRow> = sqlx::query_as(
            "SELECT evidence_ref_id, kind, polarity, source_query, significance, observed_at \
             FROM assist.evidence_refs WHERE tenant_id = $1 AND hypothesis_id = $2 \
             ORDER BY observed_at ASC",
        )
        .bind(tenant_id)
        .bind(hypothesis_id)
        .fetch_all(pool)
        .await?;
        out.push(HypothesisRow {
            hypothesis_id: row.hypothesis_id,
            explanation: row.explanation,
            confidence: row.confidence,
            status: row.status,
            missing_observations: row.missing_observations,
            evidence,
        });
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AuditEntryRow {
    pub audit_id: Uuid,
    pub kind: String,
    pub detail: serde_json::Value,
    pub recorded_at: DateTime<Utc>,
}

pub async fn list_audit_entries(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Vec<AuditEntryRow>> {
    sqlx::query_as(
        "SELECT audit_id, kind, detail, recorded_at FROM assist.audit_entries \
         WHERE tenant_id = $1 AND investigation_id = $2 ORDER BY recorded_at ASC",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_all(pool)
    .await
}
