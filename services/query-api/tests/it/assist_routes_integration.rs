//! HTTP integration tests for `/v1/assist/*` (W6a section 4.5) against a real Postgres `assist`
//! schema (scoped `observable_assist` login) and a wiremock stand-in for observable-catalog's
//! visibility check. Evidence for OBS-38-01/08/09/10 (read-through), 11/12/13, 14/15/16, 18-01/03.

use axum::{
    Extension, Router,
    body::Body,
    http::{Request, StatusCode},
    routing::{get, post},
};
use chrono::Utc;
use http_body_util::BodyExt;
use query_api::assist::routes::{self, AssistAccessConfig};
use query_api::assist::{hypotheses, investigations};
use query_api::middleware::auth::TenantContext;
use serde_json::Value;
use sqlx::PgPool;
use test_support::postgres::{isolated_pool, scoped_pool};
use tower::ServiceExt;
use uuid::Uuid;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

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

fn build_app(pool: PgPool, config: AssistAccessConfig, tenant_id: Uuid) -> Router {
    Router::new()
        .route(
            "/v1/assist/investigations",
            get(routes::list_investigations).post(routes::create_investigation_rejected),
        )
        .route(
            "/v1/assist/investigations/{id}",
            get(routes::get_investigation_detail),
        )
        .route(
            "/v1/assist/investigations/{id}/pause",
            post(routes::pause_investigation),
        )
        .route(
            "/v1/assist/investigations/{id}/resume",
            post(routes::resume_investigation),
        )
        .route(
            "/v1/assist/investigations/{id}/cancel",
            post(routes::cancel_investigation),
        )
        .route(
            "/v1/assist/investigations/{id}/takeover",
            post(routes::takeover_investigation),
        )
        .route("/v1/assist/audit", get(routes::list_audit))
        .layer(Extension(pool))
        .layer(Extension(config))
        .layer(Extension(TenantContext {
            tenant_id,
            user_id: None,
            role: "responder".into(),
        }))
}

async fn json_body(body: Body) -> Value {
    let bytes = body.collect().await.expect("body collected").to_bytes();
    serde_json::from_slice(&bytes).expect("valid JSON")
}

fn get_req(uri: &str) -> Request<Body> {
    Request::builder().uri(uri).body(Body::empty()).unwrap()
}

fn post_empty(uri: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .body(Body::empty())
        .unwrap()
}

async fn mount_visible(catalog: &MockServer, service_id: Uuid) {
    Mock::given(method("GET"))
        .and(path(format!("/v1/catalog/services/{service_id}")))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({"id": service_id})),
        )
        .mount(catalog)
        .await;
}

async fn mount_restricted(catalog: &MockServer, service_id: Uuid) {
    Mock::given(method("GET"))
        .and(path(format!("/v1/catalog/services/{service_id}")))
        .respond_with(ResponseTemplate::new(403))
        .mount(catalog)
        .await;
}

async fn create_investigation(assist: &PgPool, tenant_id: Uuid, scope_service_id: Uuid) -> Uuid {
    let incident_id = Uuid::new_v4();
    let outcome = investigations::create_or_link(
        assist,
        tenant_id,
        incident_id,
        "event-1",
        "critical",
        scope_service_id,
    )
    .await
    .unwrap();
    let investigations::Outcome::Created(investigation_id) = outcome else {
        panic!("expected Created, got {outcome:?}");
    };
    investigation_id
}

#[tokio::test]
async fn detail_returns_full_shape_with_separate_hypotheses_and_empty_suggested_actions() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, scope_service_id).await;

    // Two competing hypotheses (OBS-38-11): a deployment cause with a contradicting citation
    // kept visible rather than dropped (OBS-38-12), and a database cause with a missing
    // observation surfaced rather than silently omitted (OBS-38-13).
    let deployment_hypothesis = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "deployment regression",
        0.7,
    )
    .await
    .unwrap();
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        deployment_hypothesis,
        "deployment_marker",
        "supporting",
        "SELECT 1",
        Some(2.5),
        Utc::now(),
    )
    .await
    .unwrap();
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        deployment_hypothesis,
        "metric",
        "contradicting",
        "SELECT 2",
        Some(0.1),
        Utc::now(),
    )
    .await
    .unwrap();

    let database_hypothesis = hypotheses::create(
        &assist,
        tenant_id,
        investigation_id,
        "database saturation",
        0.4,
    )
    .await
    .unwrap();
    hypotheses::add_evidence(
        &assist,
        tenant_id,
        database_hypothesis,
        "metric",
        "supporting",
        "SELECT 3",
        Some(1.0),
        Utc::now(),
    )
    .await
    .unwrap();
    hypotheses::record_missing_observation(
        &assist,
        tenant_id,
        database_hypothesis,
        "no slow-query log emitted",
    )
    .await
    .unwrap();

    let catalog = MockServer::start().await;
    mount_visible(&catalog, scope_service_id).await;
    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let resp = app
        .oneshot(get_req(&format!(
            "/v1/assist/investigations/{investigation_id}"
        )))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp.into_body()).await;
    assert_eq!(body["investigation_id"], investigation_id.to_string());
    assert_eq!(body["state"], "open");
    assert_eq!(body["suggested_actions"], serde_json::json!([]));
    assert!(body.get("hypotheses").is_some());
    assert_ne!(body["hypotheses"], body["suggested_actions"]);
    let hypotheses_json = body["hypotheses"].as_array().unwrap();
    assert_eq!(
        hypotheses_json.len(),
        2,
        "both competing hypotheses evaluated, neither dropped"
    );

    let deployment = hypotheses_json
        .iter()
        .find(|h| h["explanation"] == "deployment regression")
        .expect("deployment hypothesis present");
    let polarities: Vec<&str> = deployment["evidence"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["polarity"].as_str().unwrap())
        .collect();
    assert!(
        polarities.contains(&"supporting") && polarities.contains(&"contradicting"),
        "contradicting evidence is never omitted from the hypothesis summary, got {polarities:?}"
    );

    let database = hypotheses_json
        .iter()
        .find(|h| h["explanation"] == "database saturation")
        .expect("database hypothesis present");
    assert_eq!(database["confidence"], 0.4);
    assert_eq!(
        database["missing_observations"],
        serde_json::json!(["no slow-query log emitted"])
    );

    assert_eq!(body["budget"]["cost_limit_units"], 20);
    assert_eq!(body["triggers"][0]["incident_id"].is_string(), true);
}

#[tokio::test]
async fn a_restricted_investigation_and_a_nonexistent_one_both_answer_404() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let restricted_scope = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let restricted_investigation = create_investigation(&assist, tenant_id, restricted_scope).await;

    let catalog = MockServer::start().await;
    mount_restricted(&catalog, restricted_scope).await;
    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let restricted_resp = app
        .clone()
        .oneshot(get_req(&format!(
            "/v1/assist/investigations/{restricted_investigation}"
        )))
        .await
        .unwrap();
    assert_eq!(restricted_resp.status(), StatusCode::NOT_FOUND);
    let restricted_body = json_body(restricted_resp.into_body()).await;

    let missing_resp = app
        .oneshot(get_req(&format!(
            "/v1/assist/investigations/{}",
            Uuid::new_v4()
        )))
        .await
        .unwrap();
    assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);
    let missing_body = json_body(missing_resp.into_body()).await;

    assert_eq!(
        restricted_body, missing_body,
        "denial indistinguishable from absence"
    );
}

#[tokio::test]
async fn list_drops_restricted_rows_without_a_count_mismatch() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let visible_scope = Uuid::new_v4();
    let restricted_scope = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let visible_investigation = create_investigation(&assist, tenant_id, visible_scope).await;
    create_investigation(&assist, tenant_id, restricted_scope).await;

    let catalog = MockServer::start().await;
    mount_visible(&catalog, visible_scope).await;
    mount_restricted(&catalog, restricted_scope).await;
    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let resp = app
        .oneshot(get_req("/v1/assist/investigations"))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp.into_body()).await;
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(
        items[0]["investigation_id"],
        visible_investigation.to_string()
    );
}

#[tokio::test]
async fn create_is_always_rejected_as_worker_only() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let catalog = MockServer::start().await;
    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let resp = app
        .oneshot(post_empty("/v1/assist/investigations"))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let body = json_body(resp.into_body()).await;
    assert_eq!(body["error"], "worker_only");
}

#[tokio::test]
async fn pause_resume_cancel_happy_path_and_one_invalid_transition() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, scope_service_id).await;

    let catalog = MockServer::start().await;
    mount_visible(&catalog, scope_service_id).await;
    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let pause_resp = app
        .clone()
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/pause"
        )))
        .await
        .unwrap();
    assert_eq!(pause_resp.status(), StatusCode::OK);

    let resume_resp = app
        .clone()
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/resume"
        )))
        .await
        .unwrap();
    assert_eq!(resume_resp.status(), StatusCode::OK);

    let cancel_resp = app
        .clone()
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/cancel"
        )))
        .await
        .unwrap();
    assert_eq!(cancel_resp.status(), StatusCode::OK);

    // Cancelled is terminal: a further pause is an invalid transition, not success.
    let invalid_resp = app
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/pause"
        )))
        .await
        .unwrap();
    assert_eq!(invalid_resp.status(), StatusCode::CONFLICT);
    let invalid_body = json_body(invalid_resp.into_body()).await;
    assert_eq!(invalid_body["error"], "invalid_transition");
}

#[tokio::test]
async fn takeover_without_a_user_id_is_rejected_before_touching_the_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, scope_service_id).await;

    let catalog = MockServer::start().await;
    mount_visible(&catalog, scope_service_id).await;
    // Default build_app layers a TenantContext with user_id: None (service credential).
    let app = build_app(
        assist.clone(),
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let resp = app
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/takeover"
        )))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = json_body(resp.into_body()).await;
    assert_eq!(body["error"], "principal_required");

    let owner_principal_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT owner_principal_id FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(investigation_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(owner_principal_id, None, "rejected before any write");
}

#[tokio::test]
async fn takeover_with_a_user_id_reassigns_the_owner() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, scope_service_id).await;
    let user_id = Uuid::new_v4();

    let catalog = MockServer::start().await;
    mount_visible(&catalog, scope_service_id).await;
    let app = Router::new()
        .route(
            "/v1/assist/investigations/{id}/takeover",
            post(routes::takeover_investigation),
        )
        .layer(Extension(assist))
        .layer(Extension(AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        }))
        .layer(Extension(TenantContext {
            tenant_id,
            user_id: Some(user_id),
            role: "responder".into(),
        }));

    let resp = app
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/takeover"
        )))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let owner_principal_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT owner_principal_id FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(investigation_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(owner_principal_id, Some(user_id));
}

#[tokio::test]
async fn an_unauthorized_caller_cannot_take_over_a_restricted_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let restricted_scope = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, restricted_scope).await;
    let user_id = Uuid::new_v4();

    let catalog = MockServer::start().await;
    mount_restricted(&catalog, restricted_scope).await;
    let app = Router::new()
        .route(
            "/v1/assist/investigations/{id}/takeover",
            post(routes::takeover_investigation),
        )
        .layer(Extension(assist))
        .layer(Extension(AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        }))
        .layer(Extension(TenantContext {
            tenant_id,
            user_id: Some(user_id),
            role: "responder".into(),
        }));

    let resp = app
        .oneshot(post_empty(&format!(
            "/v1/assist/investigations/{investigation_id}/takeover"
        )))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    let owner_principal_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT owner_principal_id FROM assist.investigations WHERE investigation_id = $1",
    )
    .bind(investigation_id)
    .fetch_one(&owner)
    .await
    .unwrap();
    assert_eq!(
        owner_principal_id, None,
        "state unchanged for an unauthorized caller"
    );
}

#[tokio::test]
async fn audit_requires_investigation_id_and_lists_entries_for_an_authorized_investigation() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, scope_service_id).await;
    sqlx::query(
        "INSERT INTO assist.audit_entries (investigation_id, tenant_id, kind, detail) \
         VALUES ($1, $2, 'created', '{}')",
    )
    .bind(investigation_id)
    .bind(tenant_id)
    .execute(&owner)
    .await
    .unwrap();

    let catalog = MockServer::start().await;
    mount_visible(&catalog, scope_service_id).await;
    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: Some(catalog.uri()),
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let missing_param_resp = app
        .clone()
        .oneshot(get_req("/v1/assist/audit"))
        .await
        .unwrap();
    assert_eq!(missing_param_resp.status(), StatusCode::BAD_REQUEST);

    let resp = app
        .oneshot(get_req(&format!(
            "/v1/assist/audit?investigation_id={investigation_id}"
        )))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = json_body(resp.into_body()).await;
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["kind"], "created");
}

#[tokio::test]
async fn no_catalog_configured_means_every_investigation_is_treated_as_not_found() {
    let (owner, _db) = isolated_pool().await;
    let assist = scoped_pool(&owner, "observable_assist").await;
    let tenant_id = Uuid::new_v4();
    let scope_service_id = Uuid::new_v4();
    seed_policy(&owner, tenant_id, &["critical"]).await;
    let investigation_id = create_investigation(&assist, tenant_id, scope_service_id).await;

    let app = build_app(
        assist,
        AssistAccessConfig {
            catalog_url: None,
            client: reqwest::Client::new(),
        },
        tenant_id,
    );

    let detail_resp = app
        .clone()
        .oneshot(get_req(&format!(
            "/v1/assist/investigations/{investigation_id}"
        )))
        .await
        .unwrap();
    assert_eq!(detail_resp.status(), StatusCode::NOT_FOUND);

    let list_resp = app
        .oneshot(get_req("/v1/assist/investigations"))
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let body = json_body(list_resp.into_body()).await;
    assert_eq!(body["items"], serde_json::json!([]));
}
