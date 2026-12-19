// W6b D1/D2 incident-discovery worker against a real Postgres `assist` schema (scoped
// `observable_assist` login) and wiremock stand-ins for alert-evaluator's internal incident
// routes and observable-catalog's internal service-id lookup. Evidence for OBS-38-01/08/09/10.

use chrono::{SecondsFormat, SubsecRound, Utc};
use query_api::assist::discovery::{self, DiscoveryClients, IncidentRef};
use query_api::assist::investigations::Outcome;
use sqlx::PgPool;
use test_support::postgres::{isolated_pool, scoped_pool};
use uuid::Uuid;
use wiremock::matchers::{header as header_matcher, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const INTERNAL_TOKEN: &str = "test-internal-token";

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

async fn mount_service_id(catalog: &MockServer, tenant_id: Uuid, name: &str, service_id: Uuid) {
    Mock::given(method("GET"))
        .and(path("/internal/catalog/service-id"))
        .and(query_param("tenant_id", tenant_id.to_string()))
        .and(query_param("name", name))
        .and(header_matcher("x-internal-token", INTERNAL_TOKEN))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({"service_id": service_id})),
        )
        .mount(catalog)
        .await;
}

fn clients(alert_evaluator_url: String, catalog_url: String) -> DiscoveryClients {
    DiscoveryClients {
        http: reqwest::Client::new(),
        alert_evaluator_url,
        catalog_url: Some(catalog_url),
        internal_service_token: INTERNAL_TOKEN.to_string(),
    }
}

fn incident(
    tenant_id: Uuid,
    incident_id: Uuid,
    severity: &str,
    status: &str,
    affected_services: &[&str],
) -> IncidentRef {
    IncidentRef {
        incident_id,
        tenant_id,
        severity: severity.into(),
        status: status.into(),
        affected_services: affected_services.iter().map(|s| s.to_string()).collect(),
        updated_at: Utc::now(),
    }
}

#[tokio::test]
async fn eligible_incident_with_resolvable_scope_creates_an_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let catalog = MockServer::start().await;
    mount_service_id(&catalog, tenant_id, "checkout", service_id).await;
    let clients = clients("http://127.0.0.1:0".into(), catalog.uri());

    let incident = incident(
        tenant_id,
        incident_id,
        "critical",
        "triggered",
        &["checkout"],
    );
    let outcome = discovery::process_incident(&assist, &clients, &incident)
        .await
        .expect("resolvable scope");
    assert!(matches!(outcome, Outcome::Created(_)));
}

#[tokio::test]
async fn ineligible_severity_creates_no_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let catalog = MockServer::start().await;
    mount_service_id(&catalog, tenant_id, "checkout", service_id).await;
    let clients = clients("http://127.0.0.1:0".into(), catalog.uri());

    let incident = incident(
        tenant_id,
        incident_id,
        "warning",
        "triggered",
        &["checkout"],
    );
    let outcome = discovery::process_incident(&assist, &clients, &incident)
        .await
        .expect("resolvable scope");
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
async fn incident_with_no_affected_service_is_skipped_not_partially_recorded() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let catalog = MockServer::start().await;
    let clients = clients("http://127.0.0.1:0".into(), catalog.uri());

    let incident = incident(tenant_id, incident_id, "critical", "triggered", &[]);
    let outcome = discovery::process_incident(&assist, &clients, &incident).await;
    assert!(outcome.is_none(), "no resolvable scope, no outcome");

    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM assist.investigation_triggers WHERE tenant_id = $1",
    )
    .bind(tenant_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(
        count, 0,
        "no partial trigger row without a resolvable scope"
    );
}

#[tokio::test]
async fn two_updates_for_one_incident_link_to_one_investigation_and_replay_dedupes() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical", "warning"]).await;

    let catalog = MockServer::start().await;
    mount_service_id(&catalog, tenant_id, "checkout", service_id).await;
    let clients = clients("http://127.0.0.1:0".into(), catalog.uri());

    let triggered = incident(
        tenant_id,
        incident_id,
        "critical",
        "triggered",
        &["checkout"],
    );
    let first = discovery::process_incident(&assist, &clients, &triggered)
        .await
        .expect("resolvable");
    let Outcome::Created(investigation_id) = first else {
        panic!("expected Created, got {first:?}");
    };

    // Replay of the identical state: no new trigger, same investigation.
    let replay = discovery::process_incident(&assist, &clients, &triggered)
        .await
        .expect("resolvable");
    assert_eq!(replay, Outcome::Deduped(investigation_id));

    // A later status change is a distinct trigger, linked to the same investigation.
    let resolved = incident(
        tenant_id,
        incident_id,
        "critical",
        "resolved",
        &["checkout"],
    );
    let second = discovery::process_incident(&assist, &clients, &resolved)
        .await
        .expect("resolvable");
    assert_eq!(second, Outcome::Linked(investigation_id));

    let trigger_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM assist.investigation_triggers WHERE investigation_id = $1",
    )
    .bind(investigation_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(trigger_count, 2, "two distinct trigger refs, not three");

    let investigation_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assist.investigations WHERE tenant_id = $1")
            .bind(tenant_id)
            .fetch_one(&owner)
            .await
            .unwrap();
    assert_eq!(investigation_count, 1, "one investigation for both updates");
}

#[tokio::test]
async fn concurrent_processing_of_the_same_incident_creates_one_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    let catalog = MockServer::start().await;
    mount_service_id(&catalog, tenant_id, "checkout", service_id).await;
    let clients = clients("http://127.0.0.1:0".into(), catalog.uri());
    let incident = incident(
        tenant_id,
        incident_id,
        "critical",
        "triggered",
        &["checkout"],
    );

    let (a, b) = tokio::join!(
        discovery::process_incident(&assist, &clients, &incident),
        discovery::process_incident(&assist, &clients, &incident),
    );
    let outcomes = [a.expect("resolvable"), b.expect("resolvable")];
    assert!(
        outcomes.iter().any(|o| matches!(o, Outcome::Created(_))),
        "exactly one side creates"
    );

    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assist.investigations WHERE tenant_id = $1")
            .bind(tenant_id)
            .fetch_one(&owner)
            .await
            .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn reconciliation_leg_catches_an_incident_and_advances_the_checkpoint() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    // Postgres TIMESTAMPTZ (the real source of this field) only keeps microsecond
    // precision; truncate here so the round trip through the mocked JSON payload matches
    // what a real `incidents.updated_at` read would already be.
    let updated_at = Utc::now().trunc_subsecs(6);
    let alerting = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/incidents"))
        .and(query_param("tenant_id", tenant_id.to_string()))
        .and(header_matcher("x-internal-token", INTERNAL_TOKEN))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "items": [{
                "incident_id": incident_id,
                "tenant_id": tenant_id,
                "severity": "critical",
                "status": "triggered",
                "affected_services": ["checkout"],
                "updated_at": updated_at.to_rfc3339_opts(SecondsFormat::Nanos, true),
            }]
        })))
        .mount(&alerting)
        .await;

    let catalog = MockServer::start().await;
    mount_service_id(&catalog, tenant_id, "checkout", service_id).await;
    let clients = clients(alerting.uri(), catalog.uri());

    discovery::run_reconciliation_once(&assist, &clients, tenant_id)
        .await
        .expect("reconciliation succeeds");

    let investigation_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assist.investigations WHERE tenant_id = $1")
            .bind(tenant_id)
            .fetch_one(&owner)
            .await
            .unwrap();
    assert_eq!(investigation_count, 1);

    let checkpoint: chrono::DateTime<Utc> = sqlx::query_scalar(
        "SELECT last_seen_at FROM assist.discovery_checkpoints WHERE tenant_id = $1",
    )
    .bind(tenant_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(
        checkpoint.timestamp_nanos_opt(),
        updated_at.timestamp_nanos_opt()
    );
}

#[tokio::test]
async fn stream_event_fetches_detail_and_reaches_the_same_outcome_as_reconciliation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let incident_id = Uuid::new_v4();
    let service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;

    // Postgres TIMESTAMPTZ (the real source of this field) only keeps microsecond
    // precision; truncate here so the round trip through the mocked JSON payload matches
    // what a real `incidents.updated_at` read would already be.
    let updated_at = Utc::now().trunc_subsecs(6);
    let alerting = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/internal/incidents/{incident_id}")))
        .and(query_param("tenant_id", tenant_id.to_string()))
        .and(header_matcher("x-internal-token", INTERNAL_TOKEN))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "incident_id": incident_id,
            "tenant_id": tenant_id,
            "severity": "critical",
            "status": "triggered",
            "affected_services": ["checkout"],
            "updated_at": updated_at.to_rfc3339_opts(SecondsFormat::Nanos, true),
        })))
        .mount(&alerting)
        .await;

    let catalog = MockServer::start().await;
    mount_service_id(&catalog, tenant_id, "checkout", service_id).await;
    let clients = clients(alerting.uri(), catalog.uri());

    let event_payload = serde_json::to_vec(
        &serde_json::json!({"tenant_id": tenant_id, "incident_id": incident_id}),
    )
    .unwrap();
    discovery::handle_stream_event(&assist, &clients, &event_payload)
        .await
        .expect("stream handling succeeds");

    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM assist.investigations WHERE tenant_id = $1")
            .bind(tenant_id)
            .fetch_one(&owner)
            .await
            .unwrap();
    assert_eq!(count, 1);
}
