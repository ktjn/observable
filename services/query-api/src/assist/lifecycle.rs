//! Investigation state transitions (OBS-38-14, 15, 16; docs/w6a-investigation-contract.md
//! section 4.1). Caller actions: pause, resume, cancel, takeover. `resolved` and
//! `budget_exhausted` are system-driven (review and budget enforcement, later slices) and
//! are not exposed here. No HTTP route or authorization check yet -- see section 4.4/4.5.

use sqlx::PgPool;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Transitioned,
    /// The investigation exists but is not in a state this transition allows from.
    InvalidTransition,
    NotFound,
}

const TERMINAL_STATES: [&str; 3] = ["cancelled", "resolved", "budget_exhausted"];

async fn transition(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
    allowed_from: &[&str],
    to: &str,
) -> sqlx::Result<Outcome> {
    let closes = TERMINAL_STATES.contains(&to);
    let updated = sqlx::query(
        "UPDATE assist.investigations SET state = $1, closed_at = CASE WHEN $5 THEN now() ELSE closed_at END \
         WHERE tenant_id = $2 AND investigation_id = $3 AND state = ANY($4) \
         RETURNING investigation_id",
    )
    .bind(to)
    .bind(tenant_id)
    .bind(investigation_id)
    .bind(allowed_from)
    .bind(closes)
    .fetch_optional(pool)
    .await?;

    if updated.is_some() {
        return Ok(Outcome::Transitioned);
    }
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM assist.investigations WHERE tenant_id = $1 AND investigation_id = $2)",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_one(pool)
    .await?;
    Ok(if exists {
        Outcome::InvalidTransition
    } else {
        Outcome::NotFound
    })
}

pub async fn pause(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Outcome> {
    transition(pool, tenant_id, investigation_id, &["open"], "paused").await
}

pub async fn resume(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Outcome> {
    transition(pool, tenant_id, investigation_id, &["paused"], "open").await
}

pub async fn cancel(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Outcome> {
    transition(
        pool,
        tenant_id,
        investigation_id,
        &["open", "paused"],
        "cancelled",
    )
    .await
}

/// Reassigns `owner_principal_id` without changing state (section 4.1). Who is authorized to
/// take over is an access-control concern (section 4.4), not checked here yet.
pub async fn takeover(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
    new_owner_principal_id: Uuid,
) -> sqlx::Result<Outcome> {
    let updated = sqlx::query(
        "UPDATE assist.investigations SET owner_principal_id = $1 \
         WHERE tenant_id = $2 AND investigation_id = $3 \
         RETURNING investigation_id",
    )
    .bind(new_owner_principal_id)
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_optional(pool)
    .await?;
    Ok(if updated.is_some() {
        Outcome::Transitioned
    } else {
        Outcome::NotFound
    })
}

/// The pre-step check a future evidence-gathering worker must run immediately before each
/// read and before creating a hypothesis (section 4.1), so a cancellation between a step's
/// start and its write is caught instead of silently dispatching anyway.
pub async fn is_open(pool: &PgPool, tenant_id: Uuid, investigation_id: Uuid) -> sqlx::Result<bool> {
    let state: Option<String> = sqlx::query_scalar(
        "SELECT state FROM assist.investigations WHERE tenant_id = $1 AND investigation_id = $2",
    )
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_optional(pool)
    .await?;
    Ok(state.as_deref() == Some("open"))
}
