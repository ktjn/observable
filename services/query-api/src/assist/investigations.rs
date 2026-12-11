//! Investigation creation and dedup (OBS-38-01, 08, 09, 10; docs/w6a-investigation-contract.md
//! section 4.1 and 4.3). Pure data-layer: no HTTP routes or discovery worker yet.

use serde_json::Value;
use sqlx::{PgPool, Row};
use uuid::Uuid;

/// Namespace for deriving `investigation_id` deterministically from `(tenant_id, incident_id)`,
/// so concurrent creation for the same incident collides on the primary key instead of racing.
const INVESTIGATION_ID_NAMESPACE: Uuid = Uuid::from_bytes([
    0x6f, 0x62, 0x73, 0x5f, 0x61, 0x73, 0x73, 0x69, 0x73, 0x74, 0x5f, 0x69, 0x6e, 0x76, 0x5f, 0x30,
]);

fn investigation_id_for(tenant_id: Uuid, incident_id: Uuid) -> Uuid {
    Uuid::new_v5(
        &INVESTIGATION_ID_NAMESPACE,
        format!("{tenant_id}:{incident_id}").as_bytes(),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// A new investigation was created and this trigger is its first.
    Created(Uuid),
    /// An existing investigation gained a new, distinct trigger.
    Linked(Uuid),
    /// This exact `(tenant_id, incident_id, event_ref)` was already recorded; nothing changed.
    Deduped(Uuid),
    /// No policy revision exists for this tenant; automatic evidence gathering stays blocked.
    PolicyMissing,
    /// A policy exists but this incident does not match its eligibility rule.
    Ineligible,
}

struct Policy {
    policy_id: Uuid,
    eligible_incident_rule: Value,
}

async fn latest_policy(pool: &PgPool, tenant_id: Uuid) -> sqlx::Result<Option<Policy>> {
    let row = sqlx::query(
        "SELECT policy_id, eligible_incident_rule FROM assist.investigation_policies \
         WHERE tenant_id = $1 ORDER BY revision DESC LIMIT 1",
    )
    .bind(tenant_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(|r| Policy {
        policy_id: r.get("policy_id"),
        eligible_incident_rule: r.get("eligible_incident_rule"),
    }))
}

/// Minimal eligibility rule for this slice: `{"severities": [...]}` membership. Richer rule
/// types are a follow-up (docs/w6a-investigation-contract.md section 4.3 leaves the rule
/// shape to implementation).
fn is_eligible(rule: &Value, severity: &str) -> bool {
    rule.get("severities")
        .and_then(Value::as_array)
        .is_some_and(|severities| severities.iter().any(|s| s.as_str() == Some(severity)))
}

/// Creates an investigation from a qualifying incident event, or links/dedups against an
/// existing one. Never creates anything for an ineligible event or a tenant with no policy.
pub async fn create_or_link(
    pool: &PgPool,
    tenant_id: Uuid,
    incident_id: Uuid,
    event_ref: &str,
    severity: &str,
    scope_service_id: Uuid,
) -> sqlx::Result<Outcome> {
    let Some(policy) = latest_policy(pool, tenant_id).await? else {
        return Ok(Outcome::PolicyMissing);
    };
    if !is_eligible(&policy.eligible_incident_rule, severity) {
        return Ok(Outcome::Ineligible);
    }

    let investigation_id = investigation_id_for(tenant_id, incident_id);
    let inserted_investigation = sqlx::query(
        "INSERT INTO assist.investigations \
         (investigation_id, tenant_id, primary_incident_id, scope_service_id, policy_id) \
         VALUES ($1, $2, $3, $4, $5) \
         ON CONFLICT (investigation_id) DO NOTHING",
    )
    .bind(investigation_id)
    .bind(tenant_id)
    .bind(incident_id)
    .bind(scope_service_id)
    .bind(policy.policy_id)
    .execute(pool)
    .await?
    .rows_affected()
        > 0;

    let inserted_trigger = sqlx::query(
        "INSERT INTO assist.investigation_triggers (investigation_id, tenant_id, incident_id, event_ref) \
         VALUES ($1, $2, $3, $4) \
         ON CONFLICT (tenant_id, incident_id, event_ref) DO NOTHING",
    )
    .bind(investigation_id)
    .bind(tenant_id)
    .bind(incident_id)
    .bind(event_ref)
    .execute(pool)
    .await?
    .rows_affected()
        > 0;

    Ok(match (inserted_investigation, inserted_trigger) {
        (true, _) => Outcome::Created(investigation_id),
        (false, true) => Outcome::Linked(investigation_id),
        (false, false) => Outcome::Deduped(investigation_id),
    })
}
