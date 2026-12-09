mod retention;

use axum::{Router, http::StatusCode, routing::get};
use clickhouse::Client;
use std::sync::Arc;
use storage_writer::{AppState, buffer, normalized_consumer, observability};
use tower_http::trace::TraceLayer;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _telemetry = observable_telemetry::init_self_observability_telemetry("storage-writer")?;
    let ch_url = observable_config::require_env("CLICKHOUSE_URL")?;
    let ch_user = observable_config::require_env("CLICKHOUSE_USER")?;
    let ch_password = observable_config::require_env_or("CLICKHOUSE_PASSWORD", "");
    let ch = Client::default()
        .with_url(ch_url)
        .with_user(ch_user)
        .with_password(ch_password)
        .with_database("observable")
        // clickhouse-rs 0.15.2's LZ4 response decoder is incompatible with
        // ClickHouse 26.9's compressed block framing (decompression error:
        // incorrect magic number) -- see docs/agent-context.md. Remove this
        // once a clickhouse-rs release fixes it.
        .with_compression(clickhouse::Compression::None);
    let port: u16 = std::env::var("STORAGE_WRITER_PORT")
        .unwrap_or_else(|_| "4320".into())
        .parse()?;
    let flush_max_rows: usize = std::env::var("STORAGE_WRITER_FLUSH_MAX_ROWS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5_000);
    let flush_interval = std::time::Duration::from_millis(
        std::env::var("STORAGE_WRITER_FLUSH_INTERVAL_MS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(500),
    );
    // Consumes telemetry.normalized.v1 unconditionally -- the sole Phase 2
    // ingress path (docs/component-decomposition.md).
    let queue_url = observable_config::require_env("QUEUE_URL")?;
    let iggy_stream = std::env::var("IGGY_STREAM").ok();
    let normalized_topic = observable_config::require_env("NORMALIZED_TOPIC")?;
    let watermark_publisher: Option<Arc<dyn storage_writer::watermark::WatermarkPublisher>> =
        match std::env::var("TELEMETRY_WATERMARKS_TOPIC")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
        {
            Some(topic) => {
                match storage_writer::watermark::TelemetryWatermarkProducer::connect(
                    &queue_url,
                    iggy_stream.as_deref(),
                    &topic,
                )
                .await
                {
                    Ok(producer) => {
                        tracing::info!(topic = %topic, "telemetry watermark publisher enabled");
                        Some(Arc::new(producer))
                    }
                    Err(e) => {
                        tracing::warn!(error = %e, "failed to create telemetry watermark publisher");
                        None
                    }
                }
            }
            None => None,
        };
    let buffer = Arc::new(buffer::WriteBuffer::with_watermark_publisher(
        ch.clone(),
        flush_max_rows,
        flush_interval,
        watermark_publisher,
    ));
    let retention_config = retention::RetentionConfig::from_env();
    tokio::spawn(retention::start_retention_worker(
        ch.clone(),
        retention_config,
    ));

    let normalized_buffer = buffer.clone();
    tokio::spawn(async move {
        match normalized_consumer::NormalizedConsumer::connect(
            &queue_url,
            iggy_stream.as_deref(),
            "storage-writer",
            &normalized_topic,
        )
        .await
        {
            Ok(mut consumer) => {
                if let Err(e) = consumer.run(&normalized_buffer).await {
                    tracing::error!(error = %e, "normalized consumer stopped");
                }
            }
            Err(e) => tracing::error!(error = %e, "failed to start normalized consumer"),
        }
    });

    let state = AppState {
        buffer,
        ch,
        metrics: Arc::new(observability::StorageWriterMetrics::new()),
    };
    let app = Router::new()
        .route("/health", get(|| async { StatusCode::OK }))
        .route("/readyz", get(observability::readyz))
        .route("/metrics", get(observability::metrics))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            observability::record_http_metrics,
        ))
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &axum::extract::Request| {
                use tracing_opentelemetry::OpenTelemetrySpanExt as _;

                // Suppress span creation when processing observable-environment data to
                // prevent feedback loops: observable spans going through the pipeline
                // would generate new observable spans, which would loop indefinitely.
                let is_observable = request
                    .headers()
                    .get("x-observable-environment")
                    .and_then(|v| v.to_str().ok())
                    .map(|v| v == observable_telemetry::SELF_TELEMETRY_ENV)
                    .unwrap_or(false);
                if is_observable {
                    return tracing::Span::none();
                }

                // Extract incoming W3C traceparent before creating the span so
                // set_parent succeeds (SpanBuilder not yet consumed at this point).
                let carrier: std::collections::HashMap<String, String> = request
                    .headers()
                    .iter()
                    .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_string())))
                    .collect();
                let parent_cx =
                    opentelemetry::global::get_text_map_propagator(|p| p.extract(&carrier));
                let span = tracing::info_span!(
                    "request",
                    method = %request.method(),
                    uri = %request.uri().path(),
                );
                let _ = span.set_parent(parent_cx);
                span
            }),
        )
        .with_state(state);
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(port, "storage-writer listening");
    axum::serve(listener, app).await?;
    Ok(())
}
