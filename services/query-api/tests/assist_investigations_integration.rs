// assist.investigations/investigation_triggers through the real `assist` schema in Postgres,
// as the scoped `observable_assist` login. Evidence for OBS-38-01, 08, 09, 10.

use query_api::assist::investigations::{self, Outcome};
use sqlx::PgPool;
use test_support::postgres::{isolated_pool, scoped_pool};
use uuid::Uuid;

async fn seed_policy(owner: &PgPool, tenant_id: Uuid, severities: &[&str]) {
    sqlx::query(
        "INSERT INTO assist.investigation_policies \
         (tenant_id, revision, eligible_incident_rule, elapsed_limit_seconds, cost_limit_units, retry_limit, created_by) \
         VALUES ($1, 1, jsonb_build_object('severities', $2::text[]), 3600, 20, 3, gen_random_uuid())",
    )
    .bind(tenant_id)
    .bind(severities)
    .execute(owner)
    .await
    .expect("seed policy");
}

#[tokio::test]
async fn two_distinct_events_for_one_incident_create_one_investigation_with_two_triggers() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let first = investigations::create_or_link(
        &assist,
        tenant_id,
        incident_id,
        "event-1",
        "critical",
        scope_service_id,
    )
    .await
    .unwrap();
    assert!(matches!(first, Outcome::Created(_)));

    let second = investigations::create_or_link(
        &assist,
        tenant_id,
        incident_id,
        "event-2",
        "critical",
        scope_service_id,
    )
    .await
    .unwrap();
    let Outcome::Linked(investigation_id) = second else {
        panic!("expected Linked, got {second:?}");
    };
    let Outcome::Created(first_id) = first else {
        unreachable!()
    };
    assert_eq!(investigation_id, first_id, "same investigation reused");

    let investigation_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM assist.investigations WHERE tenant_id = $1 AND primary_incident_id = $2",
    )
    .bind(tenant_id)
    .bind(incident_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(investigation_count, 1);

    let trigger_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM assist.investigation_triggers WHERE investigation_id = $1",
    )
    .bind(investigation_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(trigger_count, 2);
}

#[tokio::test]
async fn replaying_the_same_event_id_concurrently_and_after_restart_adds_no_duplicate() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let first = investigations::create_or_link(
        &assist,
        tenant_id,
        incident_id,
        "event-1",
        "critical",
        scope_service_id,
    )
    .await
    .unwrap();
    let Outcome::Created(investigation_id) = first else {
        panic!("expected Created, got {first:?}")
    };

    // Concurrent replay (two in-flight calls for the identical event).
    let (a, b) = tokio::join!(
        investigations::create_or_link(
            &assist,
            tenant_id,
            incident_id,
            "event-1",
            "critical",
            scope_service_id
        ),
        investigations::create_or_link(
            &assist,
            tenant_id,
            incident_id,
            "event-1",
            "critical",
            scope_service_id
        ),
    );
    assert!(matches!(a.unwrap(), Outcome::Deduped(id) if id == investigation_id));
    assert!(matches!(b.unwrap(), Outcome::Deduped(id) if id == investigation_id));

    // "After restart": a fresh call with no in-process state, same event id.
    let after_restart = investigations::create_or_link(
        &assist,
        tenant_id,
        incident_id,
        "event-1",
        "critical",
        scope_service_id,
    )
    .await
    .unwrap();
    assert!(matches!(after_restart, Outcome::Deduped(id) if id == investigation_id));

    let trigger_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM assist.investigation_triggers WHERE investigation_id = $1",
    )
    .bind(investigation_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(
        trigger_count, 1,
        "one trigger row per distinct event id, ever"
    );
}

#[tokio::test]
async fn a_nonmatching_event_creates_no_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let outcome = investigations::create_or_link(
        &assist,
        tenant_id,
        incident_id,
        "event-1",
        "warning",
        scope_service_id,
    )
    .await
    .unwrap();
    assert!(matches!(outcome, Outcome::Ineligible));

    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assist.investigations WHERE tenant_id = $1")
            .bind(tenant_id)
            .fetch_one(&owner)
            .await
            .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn a_missing_policy_blocks_automatic_evidence_gathering() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    // No policy seeded for this tenant.

    let outcome = investigations::create_or_link(
        &assist,
        tenant_id,
        incident_id,
        "event-1",
        "critical",
        scope_service_id,
    )
    .await
    .unwrap();
    assert!(matches!(outcome, Outcome::PolicyMissing));

    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assist.investigations WHERE tenant_id = $1")
            .bind(tenant_id)
            .fetch_one(&owner)
            .await
            .unwrap();
    assert_eq!(count, 0);
}
