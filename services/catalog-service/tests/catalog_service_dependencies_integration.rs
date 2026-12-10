//! Confirmed service-to-service dependencies and the internal dependency-exposure enrichment
//! consumed by observable-query (`map-dependencies-and-impact`, OBS-10-01/02/07/09).

mod common;

use axum::http::StatusCode;
use common::{Harness, INTERNAL_TOKEN};
use serde_json::json;

async fn bind(h: &Harness, service_id: uuid::Uuid, service_name: &str) {
    let (status, _, raw) = h
        .call(
            "PUT",
            &format!("/v1/catalog/services/{service_id}/bindings"),
            Some("admin"),
            Some(json!({ "bindings": [{ "service_name": service_name, "environment": "" }] })),
        )
        .await;
    assert_eq!(status, 200, "{raw}");
}

async fn exposure(h: &Harness, depends_on: &str, caller_names: &str) -> serde_json::Value {
    let (status, body, raw) = h
        .call_with(
            "GET",
            &format!(
                "/internal/catalog/dependency-exposure?tenant_id={}&depends_on={depends_on}&caller_names={caller_names}",
                h.tenant
            ),
            None,
            Some(INTERNAL_TOKEN),
            None,
        )
        .await;
    assert_eq!(status, 200, "{raw}");
    body
}

#[tokio::test]
async fn undeclared_edge_is_reported_unconfirmed_until_either_owner_confirms_it() {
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
    bind(&h, checkout, "checkout-svc").await;
    bind(&h, payments, "payments-svc").await;

    let body = exposure(&h, "payments-svc", "checkout-svc").await;
    let items = body["items"].as_array().expect("items");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["caller_name"], "checkout-svc");
    assert_eq!(items[0]["business_service_id"], checkout.to_string());
    assert_eq!(items[0]["business_service_name"], "Checkout");
    assert_eq!(items[0]["criticality"], "critical");
    assert_eq!(items[0]["confirmed"], false);

    let (status, _, raw) = h
        .call(
            "POST",
            &format!("/v1/catalog/services/{checkout}/dependencies/{payments}/confirm"),
            Some("member"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{raw}");

    let body = exposure(&h, "payments-svc", "checkout-svc").await;
    assert_eq!(body["items"][0]["confirmed"], true);

    let (status, _, raw) = h
        .call(
            "DELETE",
            &format!("/v1/catalog/services/{checkout}/dependencies/{payments}"),
            Some("member"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{raw}");

    let body = exposure(&h, "payments-svc", "checkout-svc").await;
    assert_eq!(body["items"][0]["confirmed"], false);
}

#[tokio::test]
async fn confirmation_may_come_from_either_side_owner_but_not_an_unrelated_viewer() {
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

    let (status, _, raw) = h
        .call(
            "POST",
            &format!("/v1/catalog/services/{checkout}/dependencies/{payments}/confirm"),
            Some("viewer"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{raw}");

    // The depended-on service's owner (not just the dependent's) may also confirm.
    let (status, _, raw) = h
        .call(
            "POST",
            &format!("/v1/catalog/services/{payments}/dependencies/{checkout}/confirm"),
            Some("member"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{raw}");
}

#[tokio::test]
async fn a_service_cannot_declare_a_dependency_on_itself() {
    let h = Harness::start().await;
    let checkout = h
        .service(json!({
            "business_name": "Checkout",
            "operational_name": "checkout",
            "criticality": "critical",
        }))
        .await;

    let (status, _, raw) = h
        .call(
            "POST",
            &format!("/v1/catalog/services/{checkout}/dependencies/{checkout}/confirm"),
            Some("member"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{raw}");
}

#[tokio::test]
async fn dependency_exposure_requires_the_internal_token() {
    let h = Harness::start().await;
    let (status, _, raw) = h
        .call(
            "GET",
            &format!(
                "/internal/catalog/dependency-exposure?tenant_id={}&depends_on=payments-svc&caller_names=checkout-svc",
                h.tenant
            ),
            None,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{raw}");
}

#[tokio::test]
async fn an_unbound_caller_name_is_omitted_not_fabricated() {
    let h = Harness::start().await;
    let payments = h
        .service(json!({
            "business_name": "Payments",
            "operational_name": "payments",
            "criticality": "critical",
        }))
        .await;
    bind(&h, payments, "payments-svc").await;

    let body = exposure(&h, "payments-svc", "ghost-caller").await;
    assert!(body["items"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn critical_journey_membership_is_reported_on_the_caller_side() {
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
    bind(&h, checkout, "checkout-svc").await;
    bind(&h, payments, "payments-svc").await;

    let (status, _, raw) = h
        .call(
            "POST",
            "/v1/catalog/journeys",
            Some("admin"),
            Some(json!({
                "name": "Place order",
                "criticality": "critical",
                "service_ids": [checkout],
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{raw}");

    let body = exposure(&h, "payments-svc", "checkout-svc").await;
    let journeys = body["items"][0]["journeys"].as_array().expect("journeys");
    assert_eq!(journeys, &vec![json!("Place order")]);
}
