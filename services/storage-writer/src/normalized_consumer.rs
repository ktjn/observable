use domain::{LogRecord, MetricPoint, MetricSeries, NormalizedTelemetryBatch, Span};
use rdkafka::{
    ClientConfig, Message, Offset, TopicPartitionList,
    consumer::{CommitMode, Consumer, StreamConsumer},
};
use std::collections::HashMap;
use std::time::Duration;

const MAX_CONSUME_BATCH_MESSAGES: usize = 256;
const MAX_CONSUME_BATCH_ROWS: usize = 5_000;
const BATCH_DRAIN_IDLE_TIMEOUT: Duration = Duration::from_millis(5);

#[derive(Default)]
struct AccumulatedBatch {
    spans: Vec<Span>,
    logs: Vec<LogRecord>,
    series: Vec<MetricSeries>,
    points: Vec<MetricPoint>,
    offsets: HashMap<i32, i64>,
}

impl AccumulatedBatch {
    fn push_payload(&mut self, partition: i32, offset: i64, payload: Option<&[u8]>) {
        self.offsets
            .entry(partition)
            .and_modify(|prev| *prev = (*prev).max(offset))
            .or_insert(offset);

        let Some(bytes) = payload else {
            return;
        };

        match serde_json::from_slice::<NormalizedTelemetryBatch>(bytes) {
            Ok(batch) => {
                self.spans.extend(batch.spans);
                self.logs.extend(batch.logs);
                self.series.extend(batch.series);
                self.points.extend(batch.points);
            }
            // Not retryable -- this payload can never parse -- so still
            // record its offset rather than getting stuck on it forever.
            Err(e) => tracing::warn!(error = %e, "normalized batch deserialise failed"),
        }
    }

    fn total_rows(&self) -> usize {
        self.spans.len() + self.logs.len() + self.points.len()
    }
}

/// Consumes `telemetry.normalized.v1` and forwards drained batches into the
/// existing `WriteBuffer` via its durable ("awaits actual ClickHouse
/// persistence") methods, committing Kafka offsets only once all signals in
/// the batch succeed.
///
/// Draining ready messages into a batch before awaiting `WriteBuffer` prevents
/// blocking one `flush_interval` per individual Kafka message while still
/// translating any ClickHouse outage into Kafka backpressure (`WriteBuffer`
/// retries indefinitely and never acks a failed insert).
pub struct NormalizedConsumer {
    consumer: StreamConsumer,
    topic: String,
}

impl NormalizedConsumer {
    pub fn new(brokers: &str, group_id: &str, topic: &str) -> anyhow::Result<Self> {
        let consumer: StreamConsumer = ClientConfig::new()
            .set("bootstrap.servers", brokers)
            .set("group.id", group_id)
            .set("auto.offset.reset", "earliest")
            .set("enable.auto.commit", "false")
            .create()?;
        consumer.subscribe(&[topic])?;
        Ok(Self {
            consumer,
            topic: topic.to_string(),
        })
    }

    /// See `QueueConsumer::commit` (stream-processor) for why `CommitMode::Async`.
    fn commit_offsets(&self, offsets: &HashMap<i32, i64>) -> anyhow::Result<()> {
        if offsets.is_empty() {
            return Ok(());
        }
        let mut tpl = TopicPartitionList::new();
        for (&partition, &offset) in offsets {
            tpl.add_partition_offset(&self.topic, partition, Offset::Offset(offset + 1))?;
        }
        self.consumer.commit(&tpl, CommitMode::Async)?;
        Ok(())
    }

    pub async fn run(&self, buffer: &crate::buffer::WriteBuffer) -> anyhow::Result<()> {
        loop {
            let first = self.consumer.recv().await?;
            let mut batch = AccumulatedBatch::default();
            batch.push_payload(first.partition(), first.offset(), first.payload());

            for _ in 1..MAX_CONSUME_BATCH_MESSAGES {
                if batch.total_rows() >= MAX_CONSUME_BATCH_ROWS {
                    break;
                }
                match tokio::time::timeout(BATCH_DRAIN_IDLE_TIMEOUT, self.consumer.recv()).await {
                    Ok(Ok(msg)) => {
                        batch.push_payload(msg.partition(), msg.offset(), msg.payload());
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
            self.commit_offsets(&batch.offsets)?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accumulated_batch_merges_valid_payloads_and_tracks_max_offsets() {
        let mut acc = AccumulatedBatch::default();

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

        acc.push_payload(0, 10, Some(&b1));
        acc.push_payload(0, 11, Some(b"not-valid-json"));
        acc.push_payload(0, 12, None);
        acc.push_payload(1, 5, Some(&b2));

        assert_eq!(acc.spans.len(), 3);
        assert_eq!(acc.logs.len(), 1);
        assert_eq!(acc.total_rows(), 4);
        assert_eq!(acc.offsets.get(&0), Some(&12));
        assert_eq!(acc.offsets.get(&1), Some(&5));
    }
}
