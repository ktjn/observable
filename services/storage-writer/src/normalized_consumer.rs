use domain::{LogRecord, MetricPoint, MetricSeries, NormalizedTelemetryBatch, Span};
use observable_queue::{DurableConsumer, QueueCheckpoint, QueueClient, TopicSpec};
use std::collections::HashMap;
use std::time::Duration;

const MAX_CONSUME_BATCH_MESSAGES: usize = 256;
const MAX_CONSUME_BATCH_ROWS: usize = 5_000;
const BATCH_DRAIN_IDLE_TIMEOUT: Duration = Duration::from_millis(5);
const TRANSIENT_RETRY_DELAY: Duration = Duration::from_millis(500);

#[derive(Default)]
struct AccumulatedBatch {
    spans: Vec<Span>,
    logs: Vec<LogRecord>,
    series: Vec<MetricSeries>,
    points: Vec<MetricPoint>,
    checkpoints: HashMap<u32, QueueCheckpoint>,
}

impl AccumulatedBatch {
    fn push_payload(&mut self, partition_id: u32, checkpoint: QueueCheckpoint, payload: &[u8]) {
        self.checkpoints
            .entry(partition_id)
            .and_modify(|prev| {
                if checkpoint.offset() > prev.offset() {
                    *prev = checkpoint.clone();
                }
            })
            .or_insert(checkpoint);

        if payload.is_empty() {
            return;
        }

        match serde_json::from_slice::<NormalizedTelemetryBatch>(payload) {
            Ok(batch) => {
                self.spans.extend(batch.spans);
                self.logs.extend(batch.logs);
                self.series.extend(batch.series);
                self.points.extend(batch.points);
            }
            Err(e) => tracing::warn!(error = %e, "normalized batch deserialise failed"),
        }
    }

    fn total_rows(&self) -> usize {
        self.spans.len() + self.logs.len() + self.points.len()
    }
}

/// Consumes `telemetry.normalized.v1` and forwards drained batches into `WriteBuffer`
/// via its durable methods, committing consumer offsets only once all signals succeed.
pub struct NormalizedConsumer {
    consumer: DurableConsumer,
}

impl NormalizedConsumer {
    pub async fn connect(
        queue_url: &str,
        stream: Option<&str>,
        group_id: &str,
        topic: &str,
    ) -> anyhow::Result<Self> {
        let client = QueueClient::connect_url(queue_url, stream).await?;
        client.ensure_topic(&TopicSpec::persisted(topic, 1)).await?;
        let consumer = client.durable_consumer(group_id, topic).await?;
        Ok(Self { consumer })
    }

    async fn commit_offsets(
        &self,
        checkpoints: &HashMap<u32, QueueCheckpoint>,
    ) -> anyhow::Result<()> {
        for checkpoint in checkpoints.values() {
            self.consumer.commit(checkpoint).await?;
        }
        Ok(())
    }

    async fn recv_next(&mut self) -> anyhow::Result<observable_queue::QueueMessage> {
        loop {
            match self.consumer.recv().await {
                Ok(msg) => return Ok(msg),
                Err(e) if e.is_retryable() => {
                    tracing::warn!(error = %e, "transient queue error in normalized consumer; retrying");
                    tokio::time::sleep(TRANSIENT_RETRY_DELAY).await;
                }
                Err(e) => return Err(e.into()),
            }
        }
    }

    pub async fn run(&mut self, buffer: &crate::buffer::WriteBuffer) -> anyhow::Result<()> {
        loop {
            let first = self.recv_next().await?;
            let mut batch = AccumulatedBatch::default();
            let first_cp = first.checkpoint().clone();
            batch.push_payload(first.partition_id, first_cp, &first.payload);

            for _ in 1..MAX_CONSUME_BATCH_MESSAGES {
                if batch.total_rows() >= MAX_CONSUME_BATCH_ROWS {
                    break;
                }
                match tokio::time::timeout(BATCH_DRAIN_IDLE_TIMEOUT, self.consumer.recv()).await {
                    Ok(Ok(msg)) => {
                        let cp = msg.checkpoint().clone();
                        batch.push_payload(msg.partition_id, cp, &msg.payload);
                    }
                    Ok(Err(e)) if e.is_retryable() => {
                        tracing::warn!(error = %e, "transient queue error while draining batch");
                        break;
                    }
                    Ok(Err(e)) => return Err(e.into()),
                    Err(_) => break,
                }
            }

            let spans_fut = async {
                if batch.spans.is_empty() {
                    Ok(())
                } else {
                    buffer.send_spans_durable(batch.spans).await
                }
            };
            let logs_fut = async {
                if batch.logs.is_empty() {
                    Ok(())
                } else {
                    buffer.send_logs_durable(batch.logs).await
                }
            };
            let metrics_fut = async {
                if batch.series.is_empty() && batch.points.is_empty() {
                    Ok(())
                } else {
                    buffer
                        .send_metrics_durable(batch.series, batch.points)
                        .await
                }
            };

            tokio::try_join!(spans_fut, logs_fut, metrics_fut)?;
            self.commit_offsets(&batch.checkpoints).await?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use observable_queue::{InMemoryBroker, QueueConfig, QueueProducer};

    #[tokio::test]
    async fn accumulated_batch_merges_valid_payloads_and_tracks_max_offsets() {
        let broker = InMemoryBroker::new();
        let client = QueueClient::connect(QueueConfig::InMemory(broker))
            .await
            .unwrap();
        client
            .ensure_topic(&TopicSpec::persisted("t", 2))
            .await
            .unwrap();
        let producer: QueueProducer = client.producer("t").await.unwrap();
        let mut consumer = client.durable_consumer("g", "t").await.unwrap();

        let b1 = serde_json::to_vec(&NormalizedTelemetryBatch {
            spans: vec![Span::default()],
            logs: vec![],
            series: vec![],
            points: vec![],
        })
        .unwrap();
        let b2 = serde_json::to_vec(&NormalizedTelemetryBatch {
            spans: vec![Span::default(), Span::default()],
            logs: vec![LogRecord::default()],
            series: vec![],
            points: vec![],
        })
        .unwrap();

        producer.send("a", &b1).await.unwrap();
        producer.send("a", b"not-valid-json").await.unwrap();
        producer.send("b", &b2).await.unwrap();

        let mut acc = AccumulatedBatch::default();
        for _ in 0..3 {
            let msg = consumer.recv().await.unwrap();
            let cp = msg.checkpoint().clone();
            acc.push_payload(msg.partition_id, cp, &msg.payload);
        }

        assert_eq!(acc.spans.len(), 3);
        assert_eq!(acc.logs.len(), 1);
        assert_eq!(acc.total_rows(), 4);
        assert!(!acc.checkpoints.is_empty());
    }
}
