//! Read-only directory views of auth data for observable-control (internal token), so control
//! never queries `auth.*` tables directly:
//! - `GET /internal/key-environments?tenant_id=`: distinct environments of active API keys;
//! - `GET /internal/users/{user_id}/tenants`: a user's tenant memberships.

use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::authz::AuthzState;

#[derive(Deserialize)]
pub(crate) struct KeyEnvironmentsQuery {
    tenant_id: Uuid,
}

#[derive(Serialize)]
pub(crate) struct KeyEnvironments {
    environments: Vec<String>,
}

pub(crate) async fn list(
    State(state): State<AuthzState>,
    Query(q): Query<KeyEnvironmentsQuery>,
) -> Result<Json<KeyEnvironments>, StatusCode> {
    sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT environment FROM api_keys \
         WHERE tenant_id = $1 AND revoked_at IS NULL AND environment <> '' \
         ORDER BY environment",
    )
    .bind(q.tenant_id)
    .fetch_all(&state.db)
    .await
    .map(|environments| Json(KeyEnvironments { environments }))
    .map_err(|e| {
        tracing::warn!(error = %e, "api key environment store unavailable");
        StatusCode::SERVICE_UNAVAILABLE
    })
}

#[derive(Deserialize)]
pub(crate) struct UserPath {
    user_id: Uuid,
}

#[derive(Serialize)]
pub(crate) struct Membership {
    tenant_id: Uuid,
    role: String,
}

#[derive(Serialize)]
pub(crate) struct Memberships {
    tenants: Vec<Membership>,
}

/// `GET /internal/users/{user_id}/tenants` (internal token): the user's tenant memberships, so
/// observable-control can name a session's tenants without reading `auth.user_tenant_roles`.
pub(crate) async fn user_tenants(
    State(state): State<AuthzState>,
    axum::extract::Path(p): axum::extract::Path<UserPath>,
) -> Result<Json<Memberships>, StatusCode> {
    sqlx::query_as::<_, (Uuid, String)>(
        "SELECT tenant_id, role FROM user_tenant_roles WHERE user_id = $1 ORDER BY tenant_id",
    )
    .bind(p.user_id)
    .fetch_all(&state.db)
    .await
    .map(|rows| {
        Json(Memberships {
            tenants: rows
                .into_iter()
                .map(|(tenant_id, role)| Membership { tenant_id, role })
                .collect(),
        })
    })
    .map_err(|e| {
        tracing::warn!(error = %e, "membership store unavailable");
        StatusCode::SERVICE_UNAVAILABLE
    })
}

const VALID_TENANT_ROLES: &[&str] = &["tenant_admin", "member", "viewer"];

#[derive(Deserialize)]
pub(crate) struct TenantPath {
    tenant_id: Uuid,
}

#[derive(Deserialize)]
pub(crate) struct GrantMembershipRequest {
    user_id: Uuid,
    role: String,
    actor: String,
}

#[derive(Serialize)]
pub(crate) struct GrantMembershipResponse {
    tenant_id: Uuid,
    user_id: Uuid,
    role: String,
}

/// `POST /internal/tenants/{tenant_id}/memberships` (internal token): grants or updates a user's
/// role in a tenant and records the action in `auth.credential_audit_log`.
pub(crate) async fn grant_tenant_membership(
    State(state): State<AuthzState>,
    axum::extract::Path(p): axum::extract::Path<TenantPath>,
    Json(body): Json<GrantMembershipRequest>,
) -> Result<(StatusCode, Json<GrantMembershipResponse>), StatusCode> {
    let role = body.role.trim();
    let actor = body.actor.trim();
    if !VALID_TENANT_ROLES.contains(&role) || actor.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }

    let mut tx = state.db.begin().await.map_err(|e| {
        tracing::warn!(error = %e, "membership store unavailable");
        StatusCode::SERVICE_UNAVAILABLE
    })?;

    let user_exists: Option<i32> = sqlx::query_scalar("SELECT 1 FROM users WHERE id = $1")
        .bind(body.user_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| {
            tracing::warn!(error = %e, "user lookup failed");
            StatusCode::SERVICE_UNAVAILABLE
        })?;
    if user_exists.is_none() {
        return Err(StatusCode::NOT_FOUND);
    }

    sqlx::query(
        "INSERT INTO user_tenant_roles (user_id, tenant_id, role) \
         VALUES ($1, $2, $3) \
         ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role",
    )
    .bind(body.user_id)
    .bind(p.tenant_id)
    .bind(role)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        tracing::warn!(error = %e, "membership upsert failed");
        StatusCode::SERVICE_UNAVAILABLE
    })?;

    sqlx::query(
        "INSERT INTO credential_audit_log (action, outcome, credential_hash, tenant_id, auth_method) \
         VALUES ('tenant_membership_grant', 'allow', $1, $2, 'tenant_admin')",
    )
    .bind(actor)
    .bind(p.tenant_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        tracing::warn!(error = %e, "membership audit log write failed");
        StatusCode::SERVICE_UNAVAILABLE
    })?;

    tx.commit().await.map_err(|e| {
        tracing::warn!(error = %e, "membership commit failed");
        StatusCode::SERVICE_UNAVAILABLE
    })?;

    Ok((
        StatusCode::CREATED,
        Json(GrantMembershipResponse {
            tenant_id: p.tenant_id,
            user_id: body.user_id,
            role: role.to_owned(),
        }),
    ))
}
