use axum::{extract::State, http::StatusCode};

#[derive(Clone)]
pub struct StreamProcessorProbeState {
    pub queue_url: String,
    pub metrics_registry: Option<std::sync::Arc<prometheus::Registry>>,
}

/// Check queue broker connectivity by pinging the configured Iggy broker.
pub async fn readyz(State(state): State<StreamProcessorProbeState>) -> StatusCode {
    match observable_queue::probe_url(&state.queue_url).await {
        Ok(()) => StatusCode::OK,
        Err(e) => {
            tracing::warn!(error = %e, "stream-processor readiness queue check failed");
            StatusCode::SERVICE_UNAVAILABLE
        }
    }
}
