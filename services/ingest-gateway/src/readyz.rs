use axum::{extract::State, http::StatusCode};
use std::sync::Arc;

#[derive(Clone)]
pub struct IngestGatewayProbeState {
    pub queue_url: String,
    pub metrics_registry: Option<Arc<prometheus::Registry>>,
}

/// Check queue broker connectivity by pinging the configured Iggy broker.
pub async fn readyz(State(state): State<IngestGatewayProbeState>) -> StatusCode {
    match observable_queue::probe_url(&state.queue_url).await {
        Ok(()) => StatusCode::OK,
        Err(e) => {
            tracing::warn!(error = %e, "ingest-gateway readiness queue check failed");
            StatusCode::SERVICE_UNAVAILABLE
        }
    }
}
