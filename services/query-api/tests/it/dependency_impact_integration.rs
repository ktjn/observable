//! `ClickHouseDependencyImpactSource`: observed topology is read live from ClickHouse (never
//! persisted) and enriched/marked confirmed via a catalog-service double
//! (`map-dependencies-and-impact`, OBS-10-01/02/09).

use clickhouse::Client;
use observable_storage_contracts::SpanRow;
use query_api::impact::{ClickHouseDependencyImpactSource, DependencyImpactSource};
use uuid::Uuid;
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const INTERNAL_TOKEN: &str = "test-internal-token";

fn make_span(
    tenant_id: Uuid,
    trace_id: &str,
    span_id: &str,
    parent_span_id: Option<&str>,
    service_name: &str,
) -> SpanRow {
    let now_ns = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    SpanRow {
        tenant_id,
        trace_id: trace_id.into(),
        span_id: span_id.into(),
        parent_span_id: parent_span_id.map(String::from),
        service_name: service_name.into(),
        service_namespace: String::new(),
        service_version: String::new(),
        operation_name: "op".into(),
        span_kind: "INTERNAL".into(),
        start_time_unix_nano: now_ns,
        end_time_unix_nano: now_ns + 1_000_000,
        duration_ns: 1_000_000,
        status_code: "OK".into(),
        status_message: String::new(),
        attributes: "{}".into(),
        resource_attributes: "{}".into(),
        environment: "test".into(),
        host_id: "host-1".into(),
        workload: String::new(),
        deployment_id: String::new(),
    }
}

async fn insert_span(ch: &Client, row: SpanRow) {
    let mut ins = ch
        .insert::<SpanRow>("spans")
        .await
        .expect("insert handle created");
    ins.write(&row).await.expect("row written");
    ins.end().await.expect("insert committed");
}

#[tokio::test]
async fn an_observed_edge_with_no_declared_dependency_is_reported_unconfirmed() {
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();
    let trace_id = Uuid::new_v4().to_string();
    insert_span(
        &ch,
        make_span(
            tenant_id,
            &trace_id,
            "parent-1",
            None,
            "checkout-undeclared",
        ),
    )
    .await;
    insert_span(
        &ch,
        make_span(
            tenant_id,
            &trace_id,
            "child-1",
            Some("parent-1"),
            "payments-undeclared",
        ),
    )
    .await;

    let catalog = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/catalog/dependency-exposure"))
        .and(header("X-Internal-Token", INTERNAL_TOKEN))
        .and(query_param("depends_on", "payments-undeclared"))
        .and(query_param("caller_names", "checkout-undeclared"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "items": [{
                "caller_name": "checkout-undeclared",
                "business_service_id": "00000000-0000-0000-0000-00000000c0de",
                "business_service_name": "Checkout",
                "criticality": "critical",
                "journeys": ["Place order"],
                "confirmed": false
            }]
        })))
        .mount(&catalog)
        .await;

    let source = ClickHouseDependencyImpactSource {
        ch: ch.clone(),
        catalog_url: catalog.uri(),
        internal_service_token: INTERNAL_TOKEN.into(),
        http_client: reqwest::Client::new(),
    };

    let edges = source
        .dependents_of(tenant_id, "payments-undeclared")
        .await
        .expect("dependents_of succeeds");
    assert_eq!(edges.len(), 1);
    assert_eq!(edges[0].business_service_name, "Checkout");
    assert_eq!(edges[0].criticality, "critical");
    assert_eq!(edges[0].journeys, vec!["Place order".to_string()]);
    assert_eq!(
        edges[0].business_service_id.to_string(),
        "00000000-0000-0000-0000-00000000c0de"
    );
    assert!(!edges[0].mapping_confirmed);
    assert_eq!(edges[0].mapping_source, "observed_unconfirmed");
}

#[tokio::test]
async fn a_confirmed_edge_is_reported_as_declared() {
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();
    let trace_id = Uuid::new_v4().to_string();
    insert_span(
        &ch,
        make_span(tenant_id, &trace_id, "parent-2", None, "checkout-declared"),
    )
    .await;
    insert_span(
        &ch,
        make_span(
            tenant_id,
            &trace_id,
            "child-2",
            Some("parent-2"),
            "payments-declared",
        ),
    )
    .await;

    let catalog = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/catalog/dependency-exposure"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "items": [{
                "caller_name": "checkout-declared",
                "business_service_id": "00000000-0000-0000-0000-00000000c0de",
                "business_service_name": "Checkout",
                "criticality": "critical",
                "journeys": [],
                "confirmed": true
            }]
        })))
        .mount(&catalog)
        .await;

    let source = ClickHouseDependencyImpactSource {
        ch: ch.clone(),
        catalog_url: catalog.uri(),
        internal_service_token: INTERNAL_TOKEN.into(),
        http_client: reqwest::Client::new(),
    };

    let edges = source
        .dependents_of(tenant_id, "payments-declared")
        .await
        .expect("dependents_of succeeds");
    assert_eq!(edges.len(), 1);
    assert!(edges[0].mapping_confirmed);
    assert_eq!(edges[0].mapping_source, "declared");
}

#[tokio::test]
async fn no_observed_callers_means_no_catalog_call_and_an_empty_result() {
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();

    // No spans inserted for this dependency name at all.
    let catalog = MockServer::start().await;
    // No Mock registered: any request would fail the test via wiremock's unexpected-request panic
    // on drop, proving the catalog is never called when there is nothing observed.

    let source = ClickHouseDependencyImpactSource {
        ch: ch.clone(),
        catalog_url: catalog.uri(),
        internal_service_token: INTERNAL_TOKEN.into(),
        http_client: reqwest::Client::new(),
    };

    let edges = source
        .dependents_of(tenant_id, "nothing-calls-this-service")
        .await
        .expect("dependents_of succeeds");
    assert!(edges.is_empty());
}

#[tokio::test]
async fn service_exposure_reads_the_subjects_own_catalog_identity() {
    let ch = test_support::clickhouse::shared_client().await;
    let tenant_id = Uuid::new_v4();

    let catalog = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/internal/catalog/dependency-exposure"))
        .and(query_param("depends_on", "checkout-exposure"))
        .and(query_param("caller_names", "checkout-exposure"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "items": [{
                "caller_name": "checkout-exposure",
                "business_service_id": "00000000-0000-0000-0000-00000000c0de",
                "business_service_name": "Checkout",
                "criticality": "critical",
                "journeys": ["Place order"],
                "confirmed": false
            }]
        })))
        .mount(&catalog)
        .await;

    let source = ClickHouseDependencyImpactSource {
        ch: ch.clone(),
        catalog_url: catalog.uri(),
        internal_service_token: INTERNAL_TOKEN.into(),
        http_client: reqwest::Client::new(),
    };

    let exposure = source
        .service_exposure(tenant_id, "checkout-exposure")
        .await
        .expect("service_exposure succeeds")
        .expect("exposure found");
    assert_eq!(exposure.criticality, "critical");
    assert_eq!(exposure.critical_journeys, vec!["Place order".to_string()]);
    assert!(exposure.critical_processes.is_empty());
}
