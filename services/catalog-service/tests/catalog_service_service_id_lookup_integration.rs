//! `GET /internal/catalog/service-id` -- resolves a telemetry service name to a catalog service
//! id for observable-query's W6b discovery worker (docs/w6a-investigation-contract.md D1/D2).

mod common;

use common::{Harness, INTERNAL_TOKEN};
use serde_json::json;

async fn bind(h: &Harness, service_id: uuid::Uuid, service_name: &str) {
    bind_env(h, service_id, service_name, "").await;
}

async fn bind_env(h: &Harness, service_id: uuid::Uuid, service_name: &str, environment: &str) {
    let (status, _, raw) = h
        .call(
            "PUT",
            &format!("/v1/catalog/services/{service_id}/bindings"),
            Some("admin"),
            Some(json!({ "bindings": [{ "service_name": service_name, "environment": environment }] })),
        )
        .await;
    assert_eq!(status, 200, "{raw}");
}

async fn lookup(h: &Harness, name: &str) -> (u16, serde_json::Value) {
    let (status, body, _raw) = h
        .call_with(
            "GET",
            &format!(
                "/internal/catalog/service-id?tenant_id={}&name={name}",
                h.tenant
            ),
            None,
            Some(INTERNAL_TOKEN),
            None,
        )
        .await;
    (status, body)
}

#[tokio::test]
async fn resolves_a_bound_telemetry_name_to_its_catalog_service_id() {
    let h = Harness::start().await;
    let checkout = h
        .service(json!({
            "business_name": "Checkout",
            "operational_name": "checkout",
            "criticality": "critical",
        }))
        .await;
    bind(&h, checkout, "checkout-svc").await;

    let (status, body) = lookup(&h, "checkout-svc").await;
    assert_eq!(status, 200);
    assert_eq!(body["service_id"], checkout.to_string());
}

#[tokio::test]
async fn unknown_name_answers_not_found() {
    let h = Harness::start().await;

    let (status, _) = lookup(&h, "never-bound-svc").await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn name_bound_to_two_services_is_ambiguous_and_answers_not_found() {
    let h = Harness::start().await;
    let checkout = h
        .service(json!({
            "business_name": "Checkout",
            "operational_name": "checkout",
            "criticality": "critical",
        }))
        .await;
    let payments = h
        .service(json!({
            "business_name": "Payments",
            "operational_name": "payments",
            "criticality": "critical",
        }))
        .await;
    bind_env(&h, checkout, "shared-svc", "prod").await;
    bind_env(&h, payments, "shared-svc", "staging").await;

    let (status, _) = lookup(&h, "shared-svc").await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn rejects_requests_without_the_internal_token() {
    let h = Harness::start().await;
    let (status, _, _raw) = h
        .call_with(
            "GET",
            &format!(
                "/internal/catalog/service-id?tenant_id={}&name=checkout-svc",
                h.tenant
            ),
            None,
            None,
            None,
        )
        .await;
    assert_eq!(status, 401);
}
