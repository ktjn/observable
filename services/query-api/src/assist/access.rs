//! Investigation-level access control (the first half of OBS-18-07; docs/w6a-investigation-
//! contract.md section 4.4). Forwards the caller's credential to `manage-service-catalog` for
//! the investigation's `scope_service_id`, exactly as `GET /v1/review/services` and
//! `GET /v1/investigations/context` (OBS-09-01) already do -- a denial is identical to a
//! nonexistent service, never a different status or body.
//!
//! The second half of OBS-18-07 -- re-checking each evidence citation's underlying
//! ClickHouse row against the caller's grant via `decide-access` before including it in a
//! response -- needs its own dependency decision (a new `decide-access@^0.1` requirement on
//! `observable-query`, which is already at its just-raised budget of 12) and is deliberately
//! not implemented here.

use axum::http::{HeaderMap, HeaderName, header};
use uuid::Uuid;

const FORWARDED: [HeaderName; 2] = [header::AUTHORIZATION, header::COOKIE];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Visibility {
    Visible,
    /// Restricted or nonexistent -- the two are indistinguishable by design.
    NotFound,
    CatalogUnavailable,
}

/// Mirrors `investigation::forward_headers`: only the two credential-bearing headers cross
/// the service boundary, nothing else from the inbound request.
pub fn forward_headers(src: &HeaderMap) -> reqwest::header::HeaderMap {
    let mut out = reqwest::header::HeaderMap::new();
    for name in &FORWARDED {
        if let Some(val) = src.get(name)
            && let Ok(v) = reqwest::header::HeaderValue::from_bytes(val.as_bytes())
            && let Ok(n) = reqwest::header::HeaderName::from_bytes(name.as_str().as_bytes())
        {
            out.insert(n, v);
        }
    }
    out
}

pub async fn service_visible(
    client: &reqwest::Client,
    catalog_base_url: &str,
    forwarded: &reqwest::header::HeaderMap,
    service_id: Uuid,
) -> Visibility {
    let url = format!(
        "{}/v1/catalog/services/{service_id}",
        catalog_base_url.trim_end_matches('/')
    );
    let resp = match client.get(&url).headers(forwarded.clone()).send().await {
        Ok(r) => r,
        Err(_) => return Visibility::CatalogUnavailable,
    };
    match resp.status() {
        reqwest::StatusCode::OK => Visibility::Visible,
        reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::FORBIDDEN => Visibility::NotFound,
        _ => Visibility::CatalogUnavailable,
    }
}
