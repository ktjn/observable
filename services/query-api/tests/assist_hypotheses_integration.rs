// assist.hypotheses/evidence_refs through the real `assist` schema in Postgres, as the scoped
// `observable_assist` login. Evidence for OBS-38-02, 11, 12, 13; OBS-18-02.

use chrono::{Duration, Utc};
use query_api::assist::{
    hypotheses::{self, Status},
    investigations::{self, Outcome as InvestigationOutcome},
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

#[tokio::test]
async fn a_hypothesis_with_only_supporting_evidence_confirms() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id).await;
    let investigation_id = open_investigation(&assist, tenant_id).await;

    let hypothesis_id = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "deploy caused it",
        0.8,
    )
    .await
    .unwrap();
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        hypothesis_id,
        "deployment_marker",
        "supporting",
        "deploy at t0",
        Some(3.2),
        Utc::now(),
    )
    .await
    .unwrap();

    assert_eq!(
        hypotheses::recompute_status(&assist, tenant_id, hypothesis_id)
            .await
            .unwrap(),
        Status::Confirmed
    );
}

#[tokio::test]
async fn an_unresolved_contradicting_citation_keeps_the_hypothesis_unconfirmed() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id).await;
    let investigation_id = open_investigation(&assist, tenant_id).await;
    let hypothesis_id = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "deploy caused it",
        0.8,
    )
    .await
    .unwrap();
    let now = Utc::now();

    hypotheses::add_evidence(
        &assist,
        tenant_id,
        hypothesis_id,
        "deployment_marker",
        "supporting",
        "deploy at t0",
        Some(3.2),
        now - Duration::minutes(10),
    )
    .await
    .unwrap();
    // Contradicting citation on the SAME source, after the supporting one, with no later
    // supporting citation to supersede it.
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        hypothesis_id,
        "deployment_marker",
        "contradicting",
        "deploy at t0",
        Some(1.0),
        now,
    )
    .await
    .unwrap();

    assert_eq!(
        hypotheses::recompute_status(&assist, tenant_id, hypothesis_id)
            .await
            .unwrap(),
        Status::Unconfirmed,
        "regardless of supporting-citation count, an unresolved contradiction blocks confirmation"
    );
}

#[tokio::test]
async fn a_later_supporting_citation_for_the_same_source_supersedes_the_contradiction() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id).await;
    let investigation_id = open_investigation(&assist, tenant_id).await;
    let hypothesis_id = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "deploy caused it",
        0.8,
    )
    .await
    .unwrap();
    let now = Utc::now();

    hypotheses::add_evidence(
        &assist,
        tenant_id,
        hypothesis_id,
        "deployment_marker",
        "contradicting",
        "deploy at t0",
        Some(1.0),
        now - Duration::minutes(10),
    )
    .await
    .unwrap();
    assert_eq!(
        hypotheses::recompute_status(&assist, tenant_id, hypothesis_id)
            .await
            .unwrap(),
        Status::Unconfirmed
    );

    // A later supporting citation from the same (kind, source_query) supersedes it.
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        hypothesis_id,
        "deployment_marker",
        "supporting",
        "deploy at t0",
        Some(3.2),
        now,
    )
    .await
    .unwrap();
    assert_eq!(
        hypotheses::recompute_status(&assist, tenant_id, hypothesis_id)
            .await
            .unwrap(),
        Status::Confirmed
    );
}

#[tokio::test]
async fn a_rejected_hypothesis_is_never_automatically_reinstated() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id).await;
    let investigation_id = open_investigation(&assist, tenant_id).await;
    let hypothesis_id = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "deploy caused it",
        0.8,
    )
    .await
    .unwrap();
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        hypothesis_id,
        "deployment_marker",
        "supporting",
        "deploy at t0",
        Some(3.2),
        Utc::now(),
    )
    .await
    .unwrap();

    // Simulates human adjudication (W6b), which this slice does not implement a route for.
    sqlx::query("UPDATE assist.hypotheses SET status = 'rejected' WHERE hypothesis_id = $1")
        .bind(hypothesis_id)
        .execute(&owner)
        .await
        .unwrap();

    assert_eq!(
        hypotheses::recompute_status(&assist, tenant_id, hypothesis_id)
            .await
            .unwrap(),
        Status::Rejected,
        "eligible supporting evidence never promotes a rejected hypothesis back to confirmed"
    );
}

#[tokio::test]
async fn missing_observations_accumulate_instead_of_overwriting() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id).await;
    let investigation_id = open_investigation(&assist, tenant_id).await;
    let hypothesis_id = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "deploy caused it",
        0.5,
    )
    .await
    .unwrap();

    hypotheses::record_missing_observation(
        &assist,
        tenant_id,
        hypothesis_id,
        "no deployment markers emitted",
    )
    .await
    .unwrap();
    hypotheses::record_missing_observation(
        &assist,
        tenant_id,
        hypothesis_id,
        "log evidence withheld",
    )
    .await
    .unwrap();

    let missing: serde_json::Value = sqlx::query_scalar(
        "SELECT missing_observations FROM assist.hypotheses WHERE hypothesis_id = $1",
    )
    .bind(hypothesis_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(
        missing.as_array().unwrap().len(),
        2,
        "both gaps are retained, not overwritten"
    );
}

#[tokio::test]
async fn hypotheses_rank_by_most_significant_citation_not_recency() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id).await;
    let investigation_id = open_investigation(&assist, tenant_id).await;

    let material = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "material anomaly",
        0.9,
    )
    .await
    .unwrap();
    let negligible = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "negligible variation",
        0.3,
    )
    .await
    .unwrap();
    let now = Utc::now();
    // The negligible hypothesis's citation is more recent, but far less significant.
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        negligible,
        "metric",
        "supporting",
        "cpu",
        Some(0.4),
        now,
    )
    .await
    .unwrap();
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        material,
        "metric",
        "supporting",
        "error_rate",
        Some(8.1),
        now - Duration::minutes(30),
    )
    .await
    .unwrap();

    let ranked = hypotheses::ranked_by_significance(&assist, tenant_id, investigation_id)
        .await
        .unwrap();
    assert_eq!(
        ranked[0].0, material,
        "the material anomaly sorts first despite being older"
    );
    assert_eq!(ranked[1].0, negligible);
}
