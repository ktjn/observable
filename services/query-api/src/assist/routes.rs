//! `/v1/assist/*` (`assist-operations`, W6a: `docs/w6a-investigation-contract.md` section 4.5).
//!
//! Implements the investigation-level visibility check (section 4.4's first bullet, via
//! `assist::access`): a restricted or nonexistent investigation both answer 404, identically.
//! Does NOT implement section 4.4's second bullet (the per-citation `decide-access` re-check on
//! each evidence row) -- that needs a new `decide-access` dependency on `observable-query` with
//! its own budget-bump decision, tracked separately in ROADMAP.md and `assist::access`'s own
//! module doc. Citations are returned here as recorded, without a second per-row grant check.

use super::{access, lifecycle, reads};
use crate::middleware::auth::TenantContext;
use axum::{
    Extension, Json,
    extract::{Path, Query},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

/// Where `assist::access::service_visible` reaches to check an investigation's
/// `scope_service_id`. `catalog_url: None` (no `CATALOG_URL` configured) means every
/// investigation is treated as not found, matching the rest of query-api's optional-provider
/// pattern (`investigation::InvestigationProviders::disabled()`).
#[derive(Clone)]
pub struct AssistAccessConfig {
    pub catalog_url: Option<String>,
    pub client: reqwest::Client,
}

async fn authorized_investigation(
    pool: &PgPool,
    config: &AssistAccessConfig,
    headers: &HeaderMap,
    tenant_id: Uuid,
    investigation_id: Uuid,
) -> Result<reads::InvestigationRow, Box<Response>> {
    let not_found = || (StatusCode::NOT_FOUND, Json(json!({"error": "not_found"}))).into_response();

    let row = reads::get_investigation(pool, tenant_id, investigation_id)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "assist: failed to load investigation");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "internal"})),
            )
                .into_response()
        })?
        .ok_or_else(not_found)?;

    let Some(catalog_url) = config.catalog_url.as_deref() else {
        return Err(Box::new(not_found()));
    };
    let forwarded = access::forward_headers(headers);
    match access::service_visible(
        &config.client,
        catalog_url,
        &forwarded,
        row.scope_service_id,
    )
    .await
    {
        access::Visibility::Visible => Ok(row),
        access::Visibility::NotFound | access::Visibility::CatalogUnavailable => {
            Err(Box::new(not_found()))
        }
    }
}

#[derive(Deserialize)]
pub struct ListInvestigationsParams {
    pub scope_service_id: Option<Uuid>,
    pub state: Option<String>,
}

pub async fn list_investigations(
    Extension(pool): Extension<PgPool>,
    Extension(config): Extension<AssistAccessConfig>,
    Extension(tenant): Extension<TenantContext>,
    headers: HeaderMap,
    Query(params): Query<ListInvestigationsParams>,
) -> Response {
    let Some(catalog_url) = config.catalog_url.as_deref() else {
        return Json(json!({"items": []})).into_response();
    };
    let rows = match reads::list_investigations(
        &pool,
        tenant.tenant_id,
        params.scope_service_id,
        params.state.as_deref(),
    )
    .await
    {
        Ok(rows) => rows,
        Err(e) => {
            tracing::error!(error = %e, "assist: failed to list investigations");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "internal"})),
            )
                .into_response();
        }
    };

    let forwarded = access::forward_headers(&headers);
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        if matches!(
            access::service_visible(
                &config.client,
                catalog_url,
                &forwarded,
                row.scope_service_id
            )
            .await,
            access::Visibility::Visible
        ) {
            items.push(row);
        }
    }
    Json(json!({ "items": items })).into_response()
}

#[derive(Serialize)]
struct Budget {
    cost_used: i32,
    cost_limit_units: i32,
    elapsed_used_seconds: i32,
    elapsed_limit_seconds: i32,
    retries_used: i32,
    retry_limit: i32,
}

#[derive(Serialize)]
struct InvestigationDetail {
    investigation_id: Uuid,
    state: String,
    scope_service_id: Uuid,
    opened_at: chrono::DateTime<chrono::Utc>,
    closed_at: Option<chrono::DateTime<chrono::Utc>>,
    policy_missing: bool,
    budget: Budget,
    triggers: Vec<reads::TriggerRow>,
    hypotheses: Vec<reads::HypothesisRow>,
    /// Empty until W6b's proposal flow exists; kept as its own field, never merged with
    /// `hypotheses` (section 4.2 -- a verified-or-not cause is not a suggested action).
    suggested_actions: Vec<()>,
}

pub async fn get_investigation_detail(
    Extension(pool): Extension<PgPool>,
    Extension(config): Extension<AssistAccessConfig>,
    Extension(tenant): Extension<TenantContext>,
    headers: HeaderMap,
    Path(investigation_id): Path<Uuid>,
) -> Response {
    let row = match authorized_investigation(
        &pool,
        &config,
        &headers,
        tenant.tenant_id,
        investigation_id,
    )
    .await
    {
        Ok(row) => row,
        Err(resp) => return *resp,
    };

    let (triggers, hypotheses) = tokio::join!(
        reads::list_triggers(&pool, tenant.tenant_id, investigation_id),
        reads::list_hypotheses_with_evidence(&pool, tenant.tenant_id, investigation_id),
    );
    let (triggers, hypotheses) = match (triggers, hypotheses) {
        (Ok(t), Ok(h)) => (t, h),
        (Err(e), _) | (_, Err(e)) => {
            tracing::error!(error = %e, "assist: failed to load investigation detail");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "internal"})),
            )
                .into_response();
        }
    };

    Json(InvestigationDetail {
        investigation_id: row.investigation_id,
        state: row.state,
        scope_service_id: row.scope_service_id,
        opened_at: row.opened_at,
        closed_at: row.closed_at,
        policy_missing: row.policy_missing,
        budget: Budget {
            cost_used: row.cost_used,
            cost_limit_units: row.cost_limit_units,
            elapsed_used_seconds: row.elapsed_used_seconds,
            elapsed_limit_seconds: row.elapsed_limit_seconds,
            retries_used: row.retries_used,
            retry_limit: row.retry_limit,
        },
        triggers,
        hypotheses,
        suggested_actions: Vec::new(),
    })
    .into_response()
}

/// Investigations are never created by direct request in W6a -- only the discovery worker
/// creates them from a qualifying incident event (section 4.1).
pub async fn create_investigation_rejected() -> Response {
    (StatusCode::CONFLICT, Json(json!({"error": "worker_only"}))).into_response()
}

fn lifecycle_outcome_response(outcome: lifecycle::Outcome, new_state: &str) -> Response {
    match outcome {
        lifecycle::Outcome::Transitioned => Json(json!({"state": new_state})).into_response(),
        lifecycle::Outcome::InvalidTransition => (
            StatusCode::CONFLICT,
            Json(json!({"error": "invalid_transition"})),
        )
            .into_response(),
        lifecycle::Outcome::NotFound => {
            (StatusCode::NOT_FOUND, Json(json!({"error": "not_found"}))).into_response()
        }
    }
}

macro_rules! lifecycle_handler {
    ($name:ident, $call:path, $state:literal) => {
        pub async fn $name(
            Extension(pool): Extension<PgPool>,
            Extension(config): Extension<AssistAccessConfig>,
            Extension(tenant): Extension<TenantContext>,
            headers: HeaderMap,
            Path(investigation_id): Path<Uuid>,
        ) -> Response {
            if let Err(resp) =
                authorized_investigation(&pool, &config, &headers, tenant.tenant_id, investigation_id)
                    .await
            {
                return *resp;
            }
            match $call(&pool, tenant.tenant_id, investigation_id).await {
                Ok(outcome) => lifecycle_outcome_response(outcome, $state),
                Err(e) => {
                    tracing::error!(error = %e, "assist: lifecycle transition failed");
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"error": "internal"})),
                    )
                        .into_response()
                }
            }
        }
    };
}

lifecycle_handler!(pause_investigation, lifecycle::pause, "paused");
lifecycle_handler!(resume_investigation, lifecycle::resume, "open");
lifecycle_handler!(cancel_investigation, lifecycle::cancel, "cancelled");

pub async fn takeover_investigation(
    Extension(pool): Extension<PgPool>,
    Extension(config): Extension<AssistAccessConfig>,
    Extension(tenant): Extension<TenantContext>,
    headers: HeaderMap,
    Path(investigation_id): Path<Uuid>,
) -> Response {
    let Some(new_owner) = tenant.user_id else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"error": "principal_required"})),
        )
            .into_response();
    };
    if let Err(resp) =
        authorized_investigation(&pool, &config, &headers, tenant.tenant_id, investigation_id).await
    {
        return *resp;
    }
    match lifecycle::takeover(&pool, tenant.tenant_id, investigation_id, new_owner).await {
        Ok(outcome) => lifecycle_outcome_response(outcome, "unchanged"),
        Err(e) => {
            tracing::error!(error = %e, "assist: takeover failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "internal"})),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
pub struct AuditParams {
    pub investigation_id: Option<Uuid>,
}

pub async fn list_audit(
    Extension(pool): Extension<PgPool>,
    Extension(config): Extension<AssistAccessConfig>,
    Extension(tenant): Extension<TenantContext>,
    headers: HeaderMap,
    Query(params): Query<AuditParams>,
) -> Response {
    let Some(investigation_id) = params.investigation_id else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "investigation_id_required"})),
        )
            .into_response();
    };
    if let Err(resp) =
        authorized_investigation(&pool, &config, &headers, tenant.tenant_id, investigation_id).await
    {
        return *resp;
    }
    match reads::list_audit_entries(&pool, tenant.tenant_id, investigation_id).await {
        Ok(items) => Json(json!({ "items": items })).into_response(),
        Err(e) => {
            tracing::error!(error = %e, "assist: failed to list audit entries");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "internal"})),
            )
                .into_response()
        }
    }
}
