//! Confirmed service-to-service dependencies (`map-dependencies-and-impact`, OBS-10-01/02/07/09).
//!
//! An edge observed in live telemetry topology is never stored here: observable-query
//! recomputes it from the ClickHouse topology lookback window on each read, so an
//! observed-but-unconfirmed edge "expires" on its own once the services stop calling each
//! other, with no separate cleanup. Only a confirmed edge -- an explicit act by the owner of
//! either the dependent or the depended-on service -- is persisted, in
//! `catalog.service_dependencies` (migration 096).

use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use observable_auth::authz::Classification;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::CatalogState;
use crate::api::{ApiError, ApiResult, SERVICE, WRITE, decide, readable_service};
use crate::coverage::internal_auth;
use crate::ports::Caller;

/// Either side of a dependency may confirm or withdraw it; both services must at least be
/// readable by the caller (existence-hiding applies to both ends, not just one).
async fn require_write_on_either_service(
    state: &CatalogState,
    caller: &Caller,
    a: Uuid,
    b: Uuid,
) -> ApiResult<()> {
    let row_a = readable_service(state, caller, a).await?;
    let row_b = readable_service(state, caller, b).await?;
    let write_a = decide(
        state,
        caller,
        WRITE,
        SERVICE,
        &a.to_string(),
        Classification::parse(&row_a.classification),
    )
    .await?;
    let write_b = decide(
        state,
        caller,
        WRITE,
        SERVICE,
        &b.to_string(),
        Classification::parse(&row_b.classification),
    )
    .await?;
    if write_a || write_b {
        Ok(())
    } else {
        Err(ApiError::Forbidden)
    }
}

/// `POST /v1/catalog/services/{id}/dependencies/{depends_on_id}/confirm` (OBS-10-09): the owner
/// of either service declares an observed edge as a confirmed dependency.
pub async fn confirm_dependency(
    State(state): State<CatalogState>,
    Extension(caller): Extension<Caller>,
    Path((id, depends_on_id)): Path<(Uuid, Uuid)>,
) -> ApiResult<impl IntoResponse> {
    if id == depends_on_id {
        return Err(ApiError::BadRequest(
            "a service cannot depend on itself".into(),
        ));
    }
    require_write_on_either_service(&state, &caller, id, depends_on_id).await?;
    let Some(confirmed_by) = caller.user_id else {
        return Err(ApiError::BadRequest(
            "a human session is required to confirm a dependency".into(),
        ));
    };
    sqlx::query(
        "INSERT INTO catalog.service_dependencies \
         (tenant_id, dependent_service_id, depends_on_service_id, confirmed_by) \
         VALUES ($1, $2, $3, $4) \
         ON CONFLICT (tenant_id, dependent_service_id, depends_on_service_id) DO UPDATE SET \
             confirmed_by = EXCLUDED.confirmed_by, confirmed_at = now()",
    )
    .bind(caller.tenant_id)
    .bind(id)
    .bind(depends_on_id)
    .bind(confirmed_by)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /v1/catalog/services/{id}/dependencies/{depends_on_id}` — withdraws a confirmation.
pub async fn delete_dependency(
    State(state): State<CatalogState>,
    Extension(caller): Extension<Caller>,
    Path((id, depends_on_id)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    require_write_on_either_service(&state, &caller, id, depends_on_id).await?;
    sqlx::query(
        "DELETE FROM catalog.service_dependencies \
         WHERE tenant_id = $1 AND dependent_service_id = $2 AND depends_on_service_id = $3",
    )
    .bind(caller.tenant_id)
    .bind(id)
    .bind(depends_on_id)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct DependencyExposureQuery {
    pub tenant_id: Uuid,
    pub depends_on: String,
    /// Comma-separated telemetry caller names observed in the topology window.
    pub caller_names: String,
}

#[derive(FromRow)]
struct BindingLookup {
    service_name: String,
    service_id: Uuid,
}

#[derive(Serialize)]
pub struct DependencyExposureItem {
    pub caller_name: String,
    pub business_service_id: Uuid,
    pub business_service_name: String,
    pub criticality: String,
    pub journeys: Vec<String>,
    pub confirmed: bool,
}

#[derive(Serialize)]
pub struct DependencyExposureResponse {
    pub items: Vec<DependencyExposureItem>,
}

/// `GET /internal/catalog/dependency-exposure` (internal token): observable-query enrichment
/// for `GET /v1/impact/dependencies`. Resolves each observed caller telemetry name to its
/// catalog business service, criticality and critical journeys, and reports whether that edge
/// is a confirmed dependency on `depends_on`. A caller name (or `depends_on` itself) that
/// resolves to no catalog binding is omitted — there is no business service to report
/// (OBS-10-01 negative: shown as unconfirmed by the caller, never a fabricated business name).
pub async fn internal_dependency_exposure(
    State(state): State<CatalogState>,
    headers: HeaderMap,
    Query(q): Query<DependencyExposureQuery>,
) -> ApiResult<Json<DependencyExposureResponse>> {
    internal_auth(&state, &headers)?;
    let caller_names: Vec<&str> = q
        .caller_names
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if caller_names.is_empty() {
        return Ok(Json(DependencyExposureResponse { items: Vec::new() }));
    }

    let depends_on_service_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT service_id FROM catalog.service_bindings WHERE tenant_id = $1 AND service_name = $2 LIMIT 1",
    )
    .bind(q.tenant_id)
    .bind(q.depends_on.trim())
    .fetch_optional(&state.db)
    .await?;

    let bindings: Vec<BindingLookup> = sqlx::query_as(
        "SELECT DISTINCT service_name, service_id FROM catalog.service_bindings \
         WHERE tenant_id = $1 AND service_name = ANY($2)",
    )
    .bind(q.tenant_id)
    .bind(&caller_names)
    .fetch_all(&state.db)
    .await?;

    let mut items = Vec::with_capacity(bindings.len());
    for binding in bindings {
        let Some((business_service_name, criticality)): Option<(String, String)> = sqlx::query_as(
            "SELECT business_name, criticality FROM catalog.services WHERE tenant_id = $1 AND id = $2",
        )
        .bind(q.tenant_id)
        .bind(binding.service_id)
        .fetch_optional(&state.db)
        .await?
        else {
            continue;
        };

        let journeys: Vec<String> = sqlx::query_scalar(
            "SELECT j.name FROM catalog.journey_services js \
             JOIN catalog.journeys j ON j.id = js.journey_id \
             WHERE js.tenant_id = $1 AND js.service_id = $2",
        )
        .bind(q.tenant_id)
        .bind(binding.service_id)
        .fetch_all(&state.db)
        .await?;

        let confirmed = match depends_on_service_id {
            Some(target) => {
                sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT 1 FROM catalog.service_dependencies \
                     WHERE tenant_id = $1 AND dependent_service_id = $2 AND depends_on_service_id = $3)",
                )
                .bind(q.tenant_id)
                .bind(binding.service_id)
                .bind(target)
                .fetch_one(&state.db)
                .await?
            }
            None => false,
        };

        items.push(DependencyExposureItem {
            caller_name: binding.service_name,
            business_service_id: binding.service_id,
            business_service_name,
            criticality,
            journeys,
            confirmed,
        });
    }

    Ok(Json(DependencyExposureResponse { items }))
}

#[derive(Deserialize)]
pub struct ServiceIdLookupQuery {
    pub tenant_id: Uuid,
    pub name: String,
}

#[derive(Serialize)]
pub struct ServiceIdLookupResponse {
    pub service_id: Uuid,
}

/// `GET /internal/catalog/service-id?tenant_id=&name=` (internal token): resolves a telemetry
/// service name to its catalog business service id, when every matching binding names the same
/// service. Used by `observable-query`'s W6b discovery worker (docs/w6a-investigation-contract.md
/// D1/D2) to set `assist.investigations.scope_service_id` from an incident's `affected_services`
/// entry -- incidents store telemetry names (migration 077), not catalog ids. An unknown or
/// ambiguous name answers 404: no investigation is created rather than guessing a scope.
pub async fn internal_service_id_lookup(
    State(state): State<CatalogState>,
    headers: HeaderMap,
    Query(q): Query<ServiceIdLookupQuery>,
) -> ApiResult<Json<ServiceIdLookupResponse>> {
    internal_auth(&state, &headers)?;
    let name = q.name.trim();
    if name.is_empty() {
        return Err(ApiError::NotFound);
    }

    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT service_id FROM catalog.service_bindings \
         WHERE tenant_id = $1 AND service_name = $2",
    )
    .bind(q.tenant_id)
    .bind(name)
    .fetch_all(&state.db)
    .await?;

    match ids.as_slice() {
        [only] => Ok(Json(ServiceIdLookupResponse { service_id: *only })),
        _ => Err(ApiError::NotFound),
    }
}
