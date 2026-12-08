use domain::NormalizedTelemetryBatch;
use domain::chunk::{MAX_QUEUE_MESSAGE_BYTES, serialize_chunked};
use observable_queue::{QueueClient, QueueProducer, TopicSpec};

/// Publishes normalized telemetry batches to `telemetry.normalized.v1`.
pub struct NormalizedProducer {
    producer: QueueProducer,
    topic: String,
}

impl NormalizedProducer {
    pub async fn connect(
        queue_url: &str,
        stream: Option<&str>,
        topic: &str,
    ) -> anyhow::Result<Self> {
        let client = QueueClient::connect_url(queue_url, stream).await?;
        client.ensure_topic(&TopicSpec::persisted(topic, 1)).await?;
        let producer = client.producer(topic).await?;
        Ok(Self {
            producer,
            topic: topic.into(),
        })
    }

    /// Publishes `batch`, split into as many records as needed to stay under
    /// the broker's message size limit.
    pub async fn publish(&self, batch: &NormalizedTelemetryBatch, key: &str) -> anyhow::Result<()> {
        let chunks = serialize_chunked(batch.clone(), MAX_QUEUE_MESSAGE_BYTES).inspect_err(
            |e| tracing::error!(error = %e, topic = %self.topic, "normalized batch chunking failed"),
        )?;
        for payload in &chunks {
            self.producer.send(key, payload).await.map_err(|e| {
                tracing::error!(error = %e, topic = %self.topic, bytes = payload.len(), "queue send failed");
                anyhow::anyhow!("queue send error: {e}")
            })?;
        }
        Ok(())
    }
}
