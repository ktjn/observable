//! Bounds on automatic evidence gathering (OBS-38-04, 17, 19; docs/w6a-investigation-contract.md
//! section 4.3). Charged by a future evidence-gathering worker before/after each step; reaching
//! any limit moves the investigation to `budget_exhausted` so no further automatic read runs.

use sqlx::{PgPool, Row};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Charge {
    /// Charged; still under every limit.
    Charged,
    /// This charge reached (or exceeded) a limit; the investigation just became
    /// `budget_exhausted`. The caller must not start another step.
    LimitReached,
    /// The investigation was already closed (budget_exhausted, cancelled or resolved) or not
    /// `open`; nothing was charged. Matches "a step submitted after either limit makes zero
    /// provider calls."
    AlreadyClosed,
    NotFound,
}

/// `column`/`limit_column` are always one of this module's own hardcoded literals
/// (never caller- or request-supplied), so the `format!` below carries no injection risk.
async fn charge(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
    column: &str,
    amount: i32,
    limit_column: &str,
) -> sqlx::Result<Charge> {
    let mut tx = pool.begin().await?;
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT i.{column} AS used, p.{limit_column} AS limit_value, i.state \
         FROM assist.investigations i \
         JOIN assist.investigation_policies p ON p.policy_id = i.policy_id \
         WHERE i.tenant_id = $1 AND i.investigation_id = $2 \
         FOR UPDATE OF i"
    )))
    .bind(tenant_id)
    .bind(investigation_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(row) = row else {
        return Ok(Charge::NotFound);
    };
    let state: String = row.get("state");
    if state != "open" {
        return Ok(Charge::AlreadyClosed);
    }
    let used: i32 = row.get("used");
    let limit_value: i32 = row.get("limit_value");
    let new_used = used + amount;
    let exhausted = new_used >= limit_value;

    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE assist.investigations SET {column} = $1, \
         state = CASE WHEN $2 THEN 'budget_exhausted' ELSE state END, \
         closed_at = CASE WHEN $2 THEN now() ELSE closed_at END \
         WHERE tenant_id = $3 AND investigation_id = $4"
    )))
    .bind(new_used)
    .bind(exhausted)
    .bind(tenant_id)
    .bind(investigation_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(if exhausted {
        Charge::LimitReached
    } else {
        Charge::Charged
    })
}

pub async fn charge_cost(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
    units: i32,
) -> sqlx::Result<Charge> {
    charge(
        pool,
        tenant_id,
        investigation_id,
        "cost_used",
        units,
        "cost_limit_units",
    )
    .await
}

pub async fn charge_elapsed(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
    seconds: i32,
) -> sqlx::Result<Charge> {
    charge(
        pool,
        tenant_id,
        investigation_id,
        "elapsed_used_seconds",
        seconds,
        "elapsed_limit_seconds",
    )
    .await
}

pub async fn charge_retry(
    pool: &PgPool,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> sqlx::Result<Charge> {
    charge(
        pool,
        tenant_id,
        investigation_id,
        "retries_used",
        1,
        "retry_limit",
    )
    .await
}
