use std::env;

pub fn is_dev_mode() -> bool {
    env::var("OBSERVABLE_ENV").as_deref() == Ok("dev")
}

pub fn require_env(name: &str) -> anyhow::Result<String> {
    if is_dev_mode() {
        return Ok(env::var(name).unwrap_or_else(|_| dev_default(name)));
    }
    env::var(name).map_err(|_| {
        anyhow::anyhow!(
            "{name} must be set when OBSERVABLE_ENV is not \"dev\". \
             Set it explicitly or use OBSERVABLE_ENV=dev for local development."
        )
    })
}

pub fn require_env_or(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.into())
}

fn dev_default(name: &str) -> String {
    match name {
        "DATABASE_URL" => "postgres://observable:observable@localhost:5432/observable".into(),
        "AUTH_DATABASE_URL" => {
            "postgres://observable_auth:observable_auth@localhost:5432/observable".into()
        }
        "CONTROL_DATABASE_URL" => {
            "postgres://observable_control:observable_control@localhost:5432/observable".into()
        }
        "ALERTING_DATABASE_URL" => {
            "postgres://observable_alerting:observable_alerting@localhost:5432/observable".into()
        }
        "CATALOG_DATABASE_URL" => {
            "postgres://observable_catalog:observable_catalog@localhost:5432/observable".into()
        }
        "CLICKHOUSE_URL" => "http://localhost:8123".into(),
        "CLICKHOUSE_USER" => "default".into(),
        "CLICKHOUSE_PASSWORD" => String::new(),
        "QUEUE_URL" => "iggy://iggy:iggy@localhost:8091".into(),
        "IGGY_STREAM" => "observable".into(),
        "INGEST_TOPIC" => "telemetry.raw.v1".into(),
        "NORMALIZED_TOPIC" => "telemetry.normalized.v1".into(),
        "AUTH_SERVICE_URL" => "http://localhost:4319".into(),
        "ZITADEL_ISSUER" => "http://localhost:8082".into(),
        "ZITADEL_API_BASE" => "http://localhost:8082".into(),
        "ZITADEL_CLIENT_ID" => "dev-client-id".into(),
        "ZITADEL_REDIRECT_URI" => "http://localhost:5173/auth/callback".into(),
        _ => String::new(),
    }
}

pub fn warn_default(name: &str, value: &str) {
    if is_dev_mode() && env::var(name).is_err() {
        tracing::info!("{name} not set, using dev default: {value}");
    }
}

/// Appends the component-ownership schemas' `search_path` to a PostgreSQL
/// connection URL via libpq's `options` startup parameter, so every
/// connection resolves unqualified table references (`FROM tenants`, `INSERT
/// INTO alert_rules`, ...) across `auth`/`control`/`alerting` regardless of
/// when the connection is opened relative to any prior migration run. This
/// must go through the connection string rather than a server-side `ALTER
/// DATABASE ... SET search_path` alone: pooled connections opened before
/// that statement runs never pick up the new default, which broke every
/// integration test harness that runs migrations and then queries through
/// the same pool.
///
/// The owner schemas come *before* `public` so application code always
/// resolves directly to the real, moved tables. This is deliberately the
/// opposite order from the database-level default search_path that
/// `migrations/postgres/040_component_ownership_schemas.sql` sets (`public`
/// first) -- that migration leaves replay-safety placeholder tables behind
/// in `public` under the original names, and needs `public` to stay the
/// default CREATE target for historical migrations to keep no-opping
/// correctly on replay. See that migration file for the full explanation
/// and docs/component-decomposition.md Phase 3.
pub fn with_search_path(database_url: &str) -> String {
    let sep = if database_url.contains('?') { '&' } else { '?' };
    format!("{database_url}{sep}options=-c%20search_path%3Dauth,control,alerting,public")
}

/// `require_env("DATABASE_URL")` with the component-ownership search_path
/// appended. All production PostgreSQL connections in this codebase should
/// go through this rather than `require_env("DATABASE_URL")` directly.
pub fn require_database_url() -> anyhow::Result<String> {
    Ok(with_search_path(&require_env("DATABASE_URL")?))
}

/// Fetches the PostgreSQL URL for `observable-auth` (`AUTH_DATABASE_URL` with
/// fallback to `DATABASE_URL`).
pub fn require_auth_database_url() -> anyhow::Result<String> {
    require_scoped_database_url("AUTH_DATABASE_URL")
}

/// Fetches the PostgreSQL URL for `observable-control` (`CONTROL_DATABASE_URL` with
/// fallback to `DATABASE_URL`).
pub fn require_control_database_url() -> anyhow::Result<String> {
    require_scoped_database_url("CONTROL_DATABASE_URL")
}

/// Fetches the PostgreSQL URL for `observable-alerting` (`ALERTING_DATABASE_URL` with
/// fallback to `DATABASE_URL`).
pub fn require_alerting_database_url() -> anyhow::Result<String> {
    require_scoped_database_url("ALERTING_DATABASE_URL")
}

/// Fetches the PostgreSQL URL for `observable-catalog` (`CATALOG_DATABASE_URL` with
/// fallback to `DATABASE_URL`). The search path names only the `catalog` schema,
/// which the catalog owns exclusively.
pub fn require_catalog_database_url() -> anyhow::Result<String> {
    let url = match env::var("CATALOG_DATABASE_URL") {
        Ok(val) if !val.trim().is_empty() => val,
        _ => require_env("DATABASE_URL")?,
    };
    Ok(with_catalog_search_path(&url))
}

/// Appends `search_path=catalog,public` to a PostgreSQL connection URL.
pub fn with_catalog_search_path(database_url: &str) -> String {
    let sep = if database_url.contains('?') { '&' } else { '?' };
    format!("{database_url}{sep}options=-c%20search_path%3Dcatalog,public")
}

/// Fetches the PostgreSQL URL for `observable-response` (`RESPONSE_DATABASE_URL`, login
/// `observable_response`). No fallback: the response schema is reachable only by its own
/// role, so falling back to another component's credentials would fail or widen access.
pub fn require_response_database_url() -> anyhow::Result<String> {
    let url = require_env("RESPONSE_DATABASE_URL")?;
    let sep = if url.contains('?') { '&' } else { '?' };
    Ok(format!(
        "{url}{sep}options=-c%20search_path%3Dresponse,public"
    ))
}

/// Fetches the PostgreSQL URL for `observable-query`'s `assist` schema
/// (`ASSIST_DATABASE_URL`, login `observable_assist`). No fallback: the assist
/// schema is reachable only by its own role, so falling back to another
/// component's credentials would fail or widen access.
pub fn require_assist_database_url() -> anyhow::Result<String> {
    let url = require_env("ASSIST_DATABASE_URL")?;
    let sep = if url.contains('?') { '&' } else { '?' };
    Ok(format!(
        "{url}{sep}options=-c%20search_path%3Dassist,public"
    ))
}

fn require_scoped_database_url(scoped_var: &str) -> anyhow::Result<String> {
    let url = match env::var(scoped_var) {
        Ok(val) if !val.trim().is_empty() => val,
        _ => require_env("DATABASE_URL")?,
    };
    Ok(with_search_path(&url))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_search_path_appends_options_correctly() {
        let base = "postgres://user:pass@localhost:5432/db";
        let with_opts = with_search_path(base);
        assert_eq!(
            with_opts,
            "postgres://user:pass@localhost:5432/db?options=-c%20search_path%3Dauth,control,alerting,public"
        );

        let base_with_query = "postgres://user:pass@localhost:5432/db?sslmode=disable";
        let with_opts2 = with_search_path(base_with_query);
        assert_eq!(
            with_opts2,
            "postgres://user:pass@localhost:5432/db?sslmode=disable&options=-c%20search_path%3Dauth,control,alerting,public"
        );
    }

    #[test]
    fn with_catalog_search_path_names_only_the_catalog_schema() {
        assert_eq!(
            with_catalog_search_path("postgres://u:p@h:5432/db"),
            "postgres://u:p@h:5432/db?options=-c%20search_path%3Dcatalog,public"
        );
        assert_eq!(
            with_catalog_search_path("postgres://u:p@h:5432/db?sslmode=disable"),
            "postgres://u:p@h:5432/db?sslmode=disable&options=-c%20search_path%3Dcatalog,public"
        );
    }
}
