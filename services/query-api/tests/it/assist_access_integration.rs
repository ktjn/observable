// assist::access against a wiremock stand-in for observable-catalog. Evidence for the
// investigation-level half of OBS-18-07.

use axum::http::{HeaderMap, HeaderValue, header};
use query_api::assist::access::{self, Visibility};
use uuid::Uuid;
use wiremock::matchers::{header as header_matcher, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[tokio::test]
async fn a_visible_service_is_visible() {
    let catalog = MockServer::start().await;
    let service_id = Uuid::new_v4();
    Mock::given(method("GET"))
        .and(path(format!("/v1/catalog/services/{service_id}")))
        .and(header_matcher("authorization", "Bearer caller-token"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({"id": service_id})),
        )
        .mount(&catalog)
        .await;

    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer caller-token"),
    );
    let fwd = access::forward_headers(&headers);

    let visibility =
        access::service_visible(&reqwest::Client::new(), &catalog.uri(), &fwd, service_id).await;
    assert_eq!(visibility, Visibility::Visible);
}

#[tokio::test]
async fn a_restricted_service_and_a_nonexistent_one_are_indistinguishable() {
    let catalog = MockServer::start().await;
    let restricted_id = Uuid::new_v4();
    let missing_id = Uuid::new_v4();
    Mock::given(method("GET"))
        .and(path(format!("/v1/catalog/services/{restricted_id}")))
        .respond_with(ResponseTemplate::new(403))
        .mount(&catalog)
        .await;
    Mock::given(method("GET"))
        .and(path(format!("/v1/catalog/services/{missing_id}")))
        .respond_with(ResponseTemplate::new(404))
        .mount(&catalog)
        .await;

    let fwd = reqwest::header::HeaderMap::new();
    let client = reqwest::Client::new();
    assert_eq!(
        access::service_visible(&client, &catalog.uri(), &fwd, restricted_id).await,
        Visibility::NotFound
    );
    assert_eq!(
        access::service_visible(&client, &catalog.uri(), &fwd, missing_id).await,
        Visibility::NotFound
    );
}

#[tokio::test]
async fn an_unreachable_catalog_is_reported_as_unavailable_not_denied() {
    // Port 0 on localhost never accepts a connection.
    let client = reqwest::Client::new();
    let visibility = access::service_visible(
        &client,
        "http://127.0.0.1:0",
        &reqwest::header::HeaderMap::new(),
        Uuid::new_v4(),
    )
    .await;
    assert_eq!(visibility, Visibility::CatalogUnavailable);
}

#[tokio::test]
async fn only_the_credential_headers_are_forwarded() {
    let mut headers = HeaderMap::new();
    headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer t"));
    headers.insert(header::COOKIE, HeaderValue::from_static("session=abc"));
    headers.insert(header::USER_AGENT, HeaderValue::from_static("curl/8"));
    headers.insert(header::HOST, HeaderValue::from_static("attacker.example"));

    let fwd = access::forward_headers(&headers);
    assert_eq!(fwd.len(), 2);
    assert!(fwd.contains_key("authorization"));
    assert!(fwd.contains_key("cookie"));
}
