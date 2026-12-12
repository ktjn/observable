// assist.investigations state transitions through the real `assist` schema in Postgres, as
// the scoped `observable_assist` login. Evidence for OBS-38-14, 15, 16.

use query_api::assist::{
    investigations::{self, Outcome as InvestigationOutcome},
    lifecycle::{self, Outcome},
};
use sqlx::PgPool;
use test_support::postgres::{isolated_pool, scoped_pool};
use uuid::Uuid;

async fn seed_policy(owner: &PgPool, tenant_id: Uuid) {
    sqlx::query(
        "INSERT INTO assist.investigation_policies \
         (tenant_id, revision, eligible_incident_rule, elapsed_limit_seconds, cost_limit_units, retry_limit, created_by) \
         VALUES ($1, 1, jsonb_build_object('severities', ARRAY['critical']::text[]), 3600, 20, 3, gen_random_uuid())",
    )
    .bind(tenant_id)
    .execute(owner)
    .await
    .expect("seed policy");
}

async fn open_investigation(owner: &PgPool, assist: &PgPool, tenant_id: Uuid) -> Uuid {
    seed_policy(owner, tenant_id).await;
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

#[tokio::test]
async fn pause_then_resume_round_trips_without_closing() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let id = open_investigation(&owner, &assist, tenant_id).await;

    assert_eq!(
        lifecycle::pause(&assist, tenant_id, id).await.unwrap(),
        Outcome::Transitioned
    );
    assert!(!lifecycle::is_open(&assist, tenant_id, id).await.unwrap());

    assert_eq!(
        lifecycle::resume(&assist, tenant_id, id).await.unwrap(),
        Outcome::Transitioned
    );
    assert!(lifecycle::is_open(&assist, tenant_id, id).await.unwrap());

    let closed_at: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "SELECT closed_at FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert!(
        closed_at.is_none(),
        "pause/resume never closes the investigation"
    );
}

#[tokio::test]
async fn cancel_closes_and_blocks_every_further_transition() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let id = open_investigation(&owner, &assist, tenant_id).await;

    assert_eq!(
        lifecycle::cancel(&assist, tenant_id, id).await.unwrap(),
        Outcome::Transitioned
    );
    let closed_at: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "SELECT closed_at FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert!(closed_at.is_some());
    assert!(!lifecycle::is_open(&assist, tenant_id, id).await.unwrap());

    for attempt in [
        lifecycle::pause(&assist, tenant_id, id).await,
        lifecycle::resume(&assist, tenant_id, id).await,
        lifecycle::cancel(&assist, tenant_id, id).await,
    ] {
        assert_eq!(attempt.unwrap(), Outcome::InvalidTransition);
    }
}

#[tokio::test]
async fn pausing_an_already_paused_investigation_is_an_invalid_transition() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let id = open_investigation(&owner, &assist, tenant_id).await;

    assert_eq!(
        lifecycle::pause(&assist, tenant_id, id).await.unwrap(),
        Outcome::Transitioned
    );
    assert_eq!(
        lifecycle::pause(&assist, tenant_id, id).await.unwrap(),
        Outcome::InvalidTransition
    );
}

#[tokio::test]
async fn takeover_reassigns_owner_without_changing_state() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let id = open_investigation(&owner, &assist, tenant_id).await;
    let new_owner = Uuid::new_v4();

    assert_eq!(
        lifecycle::takeover(&assist, tenant_id, id, new_owner)
            .await
            .unwrap(),
        Outcome::Transitioned
    );

    let (state, owner_principal_id): (String, Option<Uuid>) = sqlx::query_as(
        "SELECT state, owner_principal_id FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(state, "open", "takeover never changes state");
    assert_eq!(owner_principal_id, Some(new_owner));
}

#[tokio::test]
async fn every_action_on_a_nonexistent_or_wrong_tenant_investigation_is_not_found() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let real_tenant = Uuid::new_v4();
    let id = open_investigation(&owner, &assist, real_tenant).await;
    let other_tenant = Uuid::new_v4();

    assert_eq!(
        lifecycle::pause(&assist, other_tenant, id).await.unwrap(),
        Outcome::NotFound,
        "an investigation is not reachable under the wrong tenant"
    );
    assert_eq!(
        lifecycle::takeover(&assist, other_tenant, id, Uuid::new_v4())
            .await
            .unwrap(),
        Outcome::NotFound
    );
    assert_eq!(
        lifecycle::pause(&assist, real_tenant, Uuid::new_v4())
            .await
            .unwrap(),
        Outcome::NotFound
    );
}
