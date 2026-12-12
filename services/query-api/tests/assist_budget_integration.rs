// assist.investigations budget enforcement through the real `assist` schema in Postgres, as
// the scoped `observable_assist` login. Evidence for OBS-38-04, 17, 19.

use query_api::assist::{
    budget::{self, Charge},
    investigations::{self, Outcome as InvestigationOutcome},
};
use sqlx::PgPool;
use test_support::postgres::{isolated_pool, scoped_pool};
use uuid::Uuid;

async fn seed_policy(
    owner: &PgPool,
    tenant_id: Uuid,
    elapsed_limit: i32,
    cost_limit: i32,
    retry_limit: i32,
) {
    sqlx::query(
        "INSERT INTO assist.investigation_policies \
         (tenant_id, revision, eligible_incident_rule, elapsed_limit_seconds, cost_limit_units, retry_limit, created_by) \
         VALUES ($1, 1, jsonb_build_object('severities', ARRAY['critical']::text[]), $2, $3, $4, gen_random_uuid())",
    )
    .bind(tenant_id)
    .bind(elapsed_limit)
    .bind(cost_limit)
    .bind(retry_limit)
    .execute(owner)
    .await
    .expect("seed policy");
}

async fn open_investigation(assist: &PgPool, tenant_id: Uuid) -> Uuid {
    let outcome = investigations::create_or_link(
        assist,
        tenant_id,
        Uuid::new_v4(),
        "event-1",
        "critical",
        Uuid::new_v4(),
    )
    .await
    .unwrap();
    let InvestigationOutcome::Created(id) = outcome else {
        panic!("expected Created, got {outcome:?}")
    };
    id
}

async fn state_of(owner: &PgPool, investigation_id: Uuid) -> String {
    sqlx::query_scalar("SELECT state FROM assist.investigations WHERE investigation_id = $1")
        .bind(investigation_id)
        .fetch_one(owner)
        .await
        .unwrap()
}

#[tokio::test]
async fn exhausting_the_cost_limit_closes_the_investigation_and_blocks_further_charges() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, 3600, 5, 3).await;
    let id = open_investigation(&assist, tenant_id).await;

    assert_eq!(
        budget::charge_cost(&assist, tenant_id, id, 3)
            .await
            .unwrap(),
        Charge::Charged
    );
    assert_eq!(state_of(&owner, id).await, "open");

    assert_eq!(
        budget::charge_cost(&assist, tenant_id, id, 2)
            .await
            .unwrap(),
        Charge::LimitReached
    );
    assert_eq!(state_of(&owner, id).await, "budget_exhausted");
    let closed_at: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "SELECT closed_at FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert!(closed_at.is_some());

    // "A step submitted after either limit makes zero provider calls" -- charging again is
    // a no-op (AlreadyClosed), not a further increment past the limit.
    assert_eq!(
        budget::charge_cost(&assist, tenant_id, id, 100)
            .await
            .unwrap(),
        Charge::AlreadyClosed
    );
    let cost_used: i32 = sqlx::query_scalar(
        "SELECT cost_used FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(cost_used, 5, "no further charge after exhaustion");
}

#[tokio::test]
async fn exhausting_the_elapsed_limit_is_independent_of_the_cost_limit() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, 60, 1000, 3).await;
    let id = open_investigation(&assist, tenant_id).await;

    assert_eq!(
        budget::charge_elapsed(&assist, tenant_id, id, 61)
            .await
            .unwrap(),
        Charge::LimitReached
    );
    assert_eq!(state_of(&owner, id).await, "budget_exhausted");

    let cost_used: i32 = sqlx::query_scalar(
        "SELECT cost_used FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(cost_used, 0, "elapsed-time exhaustion does not touch cost");
}

#[tokio::test]
async fn retry_limit_exhausts_independently_too() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, 3600, 1000, 2).await;
    let id = open_investigation(&assist, tenant_id).await;

    assert_eq!(
        budget::charge_retry(&assist, tenant_id, id).await.unwrap(),
        Charge::Charged
    );
    assert_eq!(
        budget::charge_retry(&assist, tenant_id, id).await.unwrap(),
        Charge::LimitReached
    );
    assert_eq!(state_of(&owner, id).await, "budget_exhausted");
}

#[tokio::test]
async fn charging_a_nonexistent_investigation_is_not_found() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();

    assert_eq!(
        budget::charge_cost(&assist, tenant_id, Uuid::new_v4(), 1)
            .await
            .unwrap(),
        Charge::NotFound
    );
}

#[tokio::test]
async fn concurrent_charges_racing_the_same_limit_never_overshoot() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, 3600, 10, 3).await;
    let id = open_investigation(&assist, tenant_id).await;

    // Two concurrent charges of 6 each against a limit of 10: at most one can land
    // without exhausting, and the row lock must serialize them rather than both reading
    // cost_used=0 and both deciding "still under the limit."
    let (a, b) = tokio::join!(
        budget::charge_cost(&assist, tenant_id, id, 6),
        budget::charge_cost(&assist, tenant_id, id, 6),
    );
    let results = [a.unwrap(), b.unwrap()];
    assert_eq!(
        results
            .iter()
            .filter(|r| **r == Charge::LimitReached)
            .count(),
        1,
        "exactly one of the two racing charges reaches the limit: {results:?}"
    );
    let cost_used: i32 = sqlx::query_scalar(
        "SELECT cost_used FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(cost_used, 12, "both charges landed serially, 6 then 6");
    assert_eq!(state_of(&owner, id).await, "budget_exhausted");
}
