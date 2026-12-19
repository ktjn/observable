//! W6b D1/D2 incident-discovery worker (docs/w6a-investigation-contract.md section 6):
//! observable-alerting's incidents become assist investigations without a human starting them
//! (OBS-38-01/08/09/10). Two legs feed the same `investigations::create_or_link`: a queue
//! consumer on `alerting.state.v1` (fast path, best-effort) and a periodic since-cursor poll of
//! `GET /internal/incidents` per tenant (reconciliation leg, catching anything the stream
//! missed). Neither leg has an end-user credential -- both call alert-evaluator's and
//! observable-catalog's internal, token-gated routes (D1).

use crate::assist::investigations::{self, Outcome};
use chrono::{DateTime, SecondsFormat, Utc};
use observable_queue::{DurableConsumer, QueueClient, TopicSpec};
use reqwest::header::HeaderMap;
use serde::Deserialize;
use sqlx::PgPool;
use std::time::Duration;
use uuid::Uuid;

/// A full incident row as returned by alert-evaluator's internal discovery routes.
#[derive(Debug, Clone, Deserialize)]
pub struct IncidentRef {
    pub incident_id: Uuid,
    pub tenant_id: Uuid,
    pub severity: String,
    pub status: String,
    pub affected_services: Vec<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct IncidentListResponse {
    items: Vec<IncidentRef>,
}

#[derive(Deserialize)]
struct ServiceIdLookupResponse {
    service_id: Uuid,
}

/// Clients the worker needs: alert-evaluator's internal routes (incident reads) and
/// observable-catalog's internal route (telemetry name -> catalog service id). `catalog_url` is
/// `None` when `CATALOG_URL` is unset, matching the rest of query-api's optional-provider
/// pattern (`investigation::InvestigationProviders::disabled()`) -- the worker then skips every
/// incident, since it cannot resolve a scope.
#[derive(Clone)]
pub struct DiscoveryClients {
    pub http: reqwest::Client,
    pub alert_evaluator_url: String,
    pub catalog_url: Option<String>,
    pub internal_service_token: String,
}

fn internal_headers(token: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        "X-Internal-Token",
        token
            .parse()
            .expect("internal service token is a valid header value"),
    );
    headers
}

/// Deterministic trigger reference for an incident's current state. Redelivery of the exact same
/// state (status + updated_at) dedupes via `assist.investigation_triggers`'s unique constraint; a
/// later status change produces a new, distinct reference (OBS-38-10 traceability).
pub fn event_ref_for(incident: &IncidentRef) -> String {
    format!(
        "{}:{}",
        incident.status,
        incident
            .updated_at
            .to_rfc3339_opts(SecondsFormat::Nanos, true)
    )
}

/// Resolves an incident's first affected-service telemetry name to a catalog service id.
/// `None` when there is no affected service, no catalog provider is configured, the name is
/// unbound, or it is ambiguously bound to more than one service -- the caller then skips the
/// incident rather than guessing a scope (OBS-38-10 negative: no resolvable trigger, no record).
pub async fn resolve_scope_service_id(
    clients: &DiscoveryClients,
    tenant_id: Uuid,
    incident: &IncidentRef,
) -> Option<Uuid> {
    let catalog_url = clients.catalog_url.as_deref()?;
    let name = incident.affected_services.first()?;
    let resp = clients
        .http
        .get(format!("{catalog_url}/internal/catalog/service-id"))
        .query(&[("tenant_id", tenant_id.to_string()), ("name", name.clone())])
        .headers(internal_headers(&clients.internal_service_token))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<ServiceIdLookupResponse>()
        .await
        .ok()
        .map(|r| r.service_id)
}

/// Resolves scope and creates/links/dedups the investigation. `None` means the incident was
/// skipped (no resolvable scope) or the write failed -- distinct from `investigations::Outcome`,
/// which already needed a scope to be computed.
pub async fn process_incident(
    pool: &PgPool,
    clients: &DiscoveryClients,
    incident: &IncidentRef,
) -> Option<Outcome> {
    let scope_service_id = resolve_scope_service_id(clients, incident.tenant_id, incident).await?;
    let event_ref = event_ref_for(incident);
    match investigations::create_or_link(
        pool,
        incident.tenant_id,
        incident.incident_id,
        &event_ref,
        &incident.severity,
        scope_service_id,
    )
    .await
    {
        Ok(outcome) => Some(outcome),
        Err(e) => {
            tracing::error!(
                error = %e,
                incident_id = %incident.incident_id,
                "assist discovery: create_or_link failed"
            );
            None
        }
    }
}

async fn checkpoint(pool: &PgPool, tenant_id: Uuid) -> sqlx::Result<DateTime<Utc>> {
    sqlx::query_scalar(
        "INSERT INTO assist.discovery_checkpoints (tenant_id) VALUES ($1) \
         ON CONFLICT (tenant_id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id \
         RETURNING last_seen_at",
    )
    .bind(tenant_id)
    .fetch_one(pool)
    .await
}

async fn advance_checkpoint(
    pool: &PgPool,
    tenant_id: Uuid,
    last_seen_at: DateTime<Utc>,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE assist.discovery_checkpoints SET last_seen_at = $2, updated_at = now() \
         WHERE tenant_id = $1",
    )
    .bind(tenant_id)
    .bind(last_seen_at)
    .execute(pool)
    .await?;
    Ok(())
}

/// Reconciliation leg (D2): polls incidents updated since the tenant's durable checkpoint, oldest
/// first, processes each, and only advances the checkpoint past a row once its write (or
/// deliberate skip) has completed -- a crash mid-batch re-processes from the last committed
/// checkpoint rather than losing a gap.
pub async fn run_reconciliation_once(
    pool: &PgPool,
    clients: &DiscoveryClients,
    tenant_id: Uuid,
) -> anyhow::Result<()> {
    let since = checkpoint(pool, tenant_id).await?;
    let resp: IncidentListResponse = clients
        .http
        .get(format!(
            "{}/internal/incidents",
            clients.alert_evaluator_url
        ))
        .query(&[
            ("tenant_id", tenant_id.to_string()),
            ("since", since.to_rfc3339_opts(SecondsFormat::Nanos, true)),
        ])
        .headers(internal_headers(&clients.internal_service_token))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    for incident in resp.items {
        let updated_at = incident.updated_at;
        process_incident(pool, clients, &incident).await;
        advance_checkpoint(pool, tenant_id, updated_at).await?;
    }
    Ok(())
}

/// Loops the reconciliation leg over every tenant with an assist policy (no policy, no
/// automatic evidence gathering -- `investigations::create_or_link` enforces this too, but
/// skipping here avoids a pointless poll for tenants that can never create an investigation).
pub async fn run_reconciliation_worker(
    pool: PgPool,
    clients: DiscoveryClients,
    poll_interval: Duration,
) {
    loop {
        let tenants: sqlx::Result<Vec<Uuid>> =
            sqlx::query_scalar("SELECT DISTINCT tenant_id FROM assist.investigation_policies")
                .fetch_all(&pool)
                .await;
        match tenants {
            Ok(tenants) => {
                for tenant_id in tenants {
                    if let Err(e) = run_reconciliation_once(&pool, &clients, tenant_id).await {
                        tracing::warn!(
                            error = %e,
                            %tenant_id,
                            "assist discovery: reconciliation poll failed"
                        );
                    }
                }
            }
            Err(e) => {
                tracing::error!(error = %e, "assist discovery: failed to list policy tenants")
            }
        }
        tokio::time::sleep(poll_interval).await;
    }
}

#[derive(Deserialize)]
struct AlertStateChangeEvent {
    tenant_id: Uuid,
    incident_id: Uuid,
}

async fn fetch_incident(
    clients: &DiscoveryClients,
    tenant_id: Uuid,
    incident_id: Uuid,
) -> anyhow::Result<Option<IncidentRef>> {
    let resp = clients
        .http
        .get(format!(
            "{}/internal/incidents/{incident_id}",
            clients.alert_evaluator_url
        ))
        .query(&[("tenant_id", tenant_id.to_string())])
        .headers(internal_headers(&clients.internal_service_token))
        .send()
        .await?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    Ok(Some(resp.error_for_status()?.json().await?))
}

/// Stream fast-path leg (D2): the queue event carries no `affected_services`, so this always
/// re-fetches the full incident before processing it.
pub async fn handle_stream_event(
    pool: &PgPool,
    clients: &DiscoveryClients,
    event_payload: &[u8],
) -> anyhow::Result<()> {
    let event: AlertStateChangeEvent = serde_json::from_slice(event_payload)?;
    if let Some(incident) = fetch_incident(clients, event.tenant_id, event.incident_id).await? {
        process_incident(pool, clients, &incident).await;
    }
    Ok(())
}

const STREAM_RETRY_DELAY: Duration = Duration::from_millis(500);

/// Connects a durable consumer on `alerting.state.v1` and processes events forever. A handling
/// failure (deserialize error, alerting/catalog unavailable, etc.) is logged and the offset is
/// still committed -- the reconciliation leg is the gap-filling backstop, so this leg stays
/// best-effort rather than blocking on, or endlessly retrying, one bad message.
pub async fn run_stream_worker(
    pool: PgPool,
    clients: DiscoveryClients,
    queue_url: String,
    stream: Option<String>,
    topic: String,
) -> anyhow::Result<()> {
    let client = QueueClient::connect_url(&queue_url, stream.as_deref()).await?;
    client
        .ensure_topic(&TopicSpec::persisted(&topic, 1))
        .await?;
    let mut consumer: DurableConsumer = client.durable_consumer("assist-discovery", &topic).await?;
    loop {
        let msg = match consumer.recv().await {
            Ok(msg) => msg,
            Err(e) if e.is_retryable() => {
                tracing::warn!(
                    error = %e,
                    "transient queue error in assist discovery consumer; retrying"
                );
                tokio::time::sleep(STREAM_RETRY_DELAY).await;
                continue;
            }
            Err(e) => return Err(e.into()),
        };

        if let Err(e) = handle_stream_event(&pool, &clients, &msg.payload).await {
            tracing::warn!(error = %e, "assist discovery: stream event handling failed");
        }
        if let Err(e) = consumer.commit(msg.checkpoint()).await {
            tracing::error!(error = %e, "assist discovery: failed to commit stream offset");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn incident(status: &str, updated_at: DateTime<Utc>) -> IncidentRef {
        IncidentRef {
            incident_id: Uuid::new_v4(),
            tenant_id: Uuid::new_v4(),
            severity: "critical".into(),
            status: status.into(),
            affected_services: vec!["checkout".into()],
            updated_at,
        }
    }

    #[test]
    fn event_ref_is_stable_for_the_same_status_and_timestamp() {
        let at = Utc::now();
        let a = incident("triggered", at);
        let b = IncidentRef {
            incident_id: Uuid::new_v4(),
            ..incident("triggered", at)
        };
        assert_eq!(event_ref_for(&a), event_ref_for(&b));
    }

    #[test]
    fn event_ref_differs_for_a_later_status_change() {
        let at = Utc::now();
        let triggered = incident("triggered", at);
        let resolved = incident("resolved", at + chrono::Duration::minutes(5));
        assert_ne!(event_ref_for(&triggered), event_ref_for(&resolved));
    }
}
