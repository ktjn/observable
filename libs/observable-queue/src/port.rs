use crate::{iggy_backend, memory_backend, postgres_backend};
use std::fmt;

/// Message or consumer-offset durability guarantee for a topic.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TopicDurability {
    /// Fsync segment/offset data before acknowledging writes and commits.
    Persisted,
    /// Acknowledge once buffered/replicated without an fsync barrier.
    Replicated,
}

/// Desired topic configuration passed to [`QueueClient::ensure_topic`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TopicSpec {
    pub name: String,
    pub partitions: u32,
    pub durability: TopicDurability,
    pub offset_durability: TopicDurability,
}

impl TopicSpec {
    /// Topic spec with `Persisted` durability for both messages and consumer offsets.
    #[must_use]
    pub fn persisted(name: impl Into<String>, partitions: u32) -> Self {
        Self {
            name: name.into(),
            partitions: partitions.max(1),
            durability: TopicDurability::Persisted,
            offset_durability: TopicDurability::Persisted,
        }
    }

    /// Topic spec with `Replicated` durability for low-latency ephemeral events.
    #[must_use]
    pub fn replicated(name: impl Into<String>, partitions: u32) -> Self {
        Self {
            name: name.into(),
            partitions: partitions.max(1),
            durability: TopicDurability::Replicated,
            offset_durability: TopicDurability::Replicated,
        }
    }
}

/// Effective topic metadata read back from the backing queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TopicInfo {
    pub name: String,
    pub partitions: u32,
    pub durability: TopicDurability,
    pub offset_durability: TopicDurability,
}

/// Initial offset position for a non-committed [`BroadcastConsumer`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartPosition {
    Earliest,
    Latest,
}

#[derive(Debug, Clone)]
pub(crate) enum CheckpointInner {
    Iggy(iggy::prelude::Checkpoint),
    Offset { partition_id: u32, offset: u64 },
}

/// Opaque per-partition progress marker passed to [`DurableConsumer::commit`].
#[derive(Debug, Clone)]
pub struct QueueCheckpoint {
    pub(crate) inner: CheckpointInner,
}

impl QueueCheckpoint {
    #[must_use]
    pub fn partition_id(&self) -> u32 {
        match &self.inner {
            CheckpointInner::Iggy(cp) => cp.partition_id(),
            CheckpointInner::Offset { partition_id, .. } => *partition_id,
        }
    }

    #[must_use]
    pub fn offset(&self) -> u64 {
        match &self.inner {
            CheckpointInner::Iggy(cp) => cp.offset(),
            CheckpointInner::Offset { offset, .. } => *offset,
        }
    }
}

/// Message yielded by [`DurableConsumer::recv`] or [`BroadcastConsumer::recv`].
#[derive(Debug, Clone)]
pub struct QueueMessage {
    pub topic: String,
    pub partition_id: u32,
    pub offset: u64,
    pub payload: Vec<u8>,
    pub(crate) checkpoint: QueueCheckpoint,
}

impl QueueMessage {
    #[must_use]
    pub fn checkpoint(&self) -> &QueueCheckpoint {
        &self.checkpoint
    }
}

/// Errors returned by queue operations, classified for retry handling.
#[derive(Debug, thiserror::Error)]
pub enum QueueError {
    #[error("transient queue error: {0}")]
    Transient(String),
    #[error("queue configuration error: {0}")]
    Config(String),
    #[error("queue resource not found: {0}")]
    NotFound(String),
    #[error("queue protocol error: {0}")]
    Protocol(String),
    #[error("queue error: {0}")]
    Other(String),
}

impl QueueError {
    #[must_use]
    pub fn is_retryable(&self) -> bool {
        matches!(self, Self::Transient(_))
    }
}

/// Connection configuration selecting Apache Iggy, PostgreSQL demo queue, or InMemory mock.
#[derive(Clone)]
pub enum QueueConfig {
    Iggy { url: String, stream: String },
    Postgres { url: String },
    PostgresPool(sqlx::PgPool),
    InMemory(memory_backend::InMemoryBroker),
}

impl fmt::Debug for QueueConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Iggy { stream, .. } => f
                .debug_struct("QueueConfig::Iggy")
                .field("url", &"[redacted]")
                .field("stream", stream)
                .finish(),
            Self::Postgres { .. } => f
                .debug_struct("QueueConfig::Postgres")
                .field("url", &"[redacted]")
                .finish(),
            Self::PostgresPool(_) => f.write_str("QueueConfig::PostgresPool(..)"),
            Self::InMemory(_) => f.write_str("QueueConfig::InMemory(..)"),
        }
    }
}

impl QueueConfig {
    pub const DEFAULT_IGGY_STREAM: &'static str = "observable";

    /// Parses a `QUEUE_URL` (`iggy://...`, `iggy+tcp://...`, `postgres://...`, `postgresql://...`).
    pub fn from_url(url: &str, stream: Option<&str>) -> Result<Self, QueueError> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err(QueueError::Config("queue URL must not be empty".into()));
        }
        if trimmed.starts_with("iggy://") || trimmed.starts_with("iggy+tcp://") {
            let stream_name = stream
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(Self::DEFAULT_IGGY_STREAM)
                .to_string();
            return Ok(Self::Iggy {
                url: trimmed.to_string(),
                stream: stream_name,
            });
        }
        if trimmed.starts_with("postgres://") || trimmed.starts_with("postgresql://") {
            return Ok(Self::Postgres {
                url: trimmed.to_string(),
            });
        }
        Err(QueueError::Config(
            "unsupported queue URL scheme (expected iggy://, iggy+tcp://, postgres://, or postgresql://)"
                .to_string(),
        ))
    }

    /// Reads `QUEUE_URL` (and optional `IGGY_STREAM`) from the environment.
    pub fn from_env() -> Result<Option<Self>, QueueError> {
        let Some(url) = std::env::var("QUEUE_URL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
        else {
            return Ok(None);
        };
        let stream = std::env::var("IGGY_STREAM").ok();
        Self::from_url(&url, stream.as_deref()).map(Some)
    }
}

/// Shared FNV-1a key-to-partition mapper for backends without server-side key hashing.
pub(crate) fn partition_for_key(key: &str, partitions: u32) -> u32 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    (hash % u64::from(partitions.max(1))) as u32
}

/// Unified client handle for topic management, readiness checks, producers, and consumers.
#[derive(Clone)]
pub struct QueueClient {
    inner: QueueClientInner,
}

impl fmt::Debug for QueueClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("QueueClient(..)")
    }
}

#[derive(Clone)]
enum QueueClientInner {
    Iggy(iggy_backend::IggyBackendClient),
    Postgres(postgres_backend::PostgresBackendClient),
    Memory(memory_backend::InMemoryBroker),
}

impl QueueClient {
    pub async fn connect(config: QueueConfig) -> Result<Self, QueueError> {
        let inner = match config {
            QueueConfig::Iggy { url, stream } => QueueClientInner::Iggy(
                iggy_backend::IggyBackendClient::connect(&url, &stream).await?,
            ),
            QueueConfig::Postgres { url } => QueueClientInner::Postgres(
                postgres_backend::PostgresBackendClient::connect(&url).await?,
            ),
            QueueConfig::PostgresPool(pool) => {
                QueueClientInner::Postgres(postgres_backend::PostgresBackendClient::from_pool(pool))
            }
            QueueConfig::InMemory(broker) => QueueClientInner::Memory(broker),
        };
        Ok(Self { inner })
    }

    pub async fn ping(&self) -> Result<(), QueueError> {
        match &self.inner {
            QueueClientInner::Iggy(c) => c.ping().await,
            QueueClientInner::Postgres(c) => c.ping().await,
            QueueClientInner::Memory(c) => c.ping(),
        }
    }

    pub async fn ensure_topic(&self, spec: &TopicSpec) -> Result<TopicInfo, QueueError> {
        match &self.inner {
            QueueClientInner::Iggy(c) => c.ensure_topic(spec).await,
            QueueClientInner::Postgres(c) => c.ensure_topic(spec).await,
            QueueClientInner::Memory(c) => c.ensure_topic(spec),
        }
    }

    pub async fn topic_info(&self, topic: &str) -> Result<Option<TopicInfo>, QueueError> {
        match &self.inner {
            QueueClientInner::Iggy(c) => c.topic_info(topic).await,
            QueueClientInner::Postgres(c) => c.topic_info(topic).await,
            QueueClientInner::Memory(c) => Ok(c.topic_info(topic)),
        }
    }

    pub async fn producer(&self, topic: &str) -> Result<QueueProducer, QueueError> {
        let inner = match &self.inner {
            QueueClientInner::Iggy(c) => QueueProducerInner::Iggy(c.producer(topic).await?),
            QueueClientInner::Postgres(c) => QueueProducerInner::Postgres(c.producer(topic).await?),
            QueueClientInner::Memory(c) => QueueProducerInner::Memory(c.producer(topic)?),
        };
        Ok(QueueProducer { inner })
    }

    pub async fn durable_consumer(
        &self,
        group: &str,
        topic: &str,
    ) -> Result<DurableConsumer, QueueError> {
        let inner = match &self.inner {
            QueueClientInner::Iggy(c) => {
                DurableConsumerInner::Iggy(Box::new(c.durable_consumer(group, topic).await?))
            }
            QueueClientInner::Postgres(c) => {
                DurableConsumerInner::Postgres(c.durable_consumer(group, topic).await?)
            }
            QueueClientInner::Memory(c) => {
                DurableConsumerInner::Memory(c.durable_consumer(group, topic)?)
            }
        };
        Ok(DurableConsumer { inner })
    }

    pub async fn broadcast_consumer(
        &self,
        subscriber: &str,
        topic: &str,
        start: StartPosition,
    ) -> Result<BroadcastConsumer, QueueError> {
        let inner = match &self.inner {
            QueueClientInner::Iggy(c) => {
                BroadcastConsumerInner::Iggy(c.broadcast_consumer(subscriber, topic, start).await?)
            }
            QueueClientInner::Postgres(c) => {
                BroadcastConsumerInner::Postgres(c.broadcast_consumer(topic, start).await?)
            }
            QueueClientInner::Memory(c) => {
                BroadcastConsumerInner::Memory(c.broadcast_consumer(topic, start)?)
            }
        };
        Ok(BroadcastConsumer { inner })
    }
}

/// Keyed topic producer.
pub struct QueueProducer {
    inner: QueueProducerInner,
}

impl fmt::Debug for QueueProducer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("QueueProducer(..)")
    }
}

enum QueueProducerInner {
    Iggy(iggy_backend::IggyBackendProducer),
    Postgres(postgres_backend::PostgresBackendProducer),
    Memory(memory_backend::MemoryBackendProducer),
}

impl QueueProducer {
    pub async fn send(&self, key: &str, payload: &[u8]) -> Result<(), QueueError> {
        match &self.inner {
            QueueProducerInner::Iggy(p) => p.send(key, payload).await,
            QueueProducerInner::Postgres(p) => p.send(key, payload).await,
            QueueProducerInner::Memory(p) => p.send(key, payload),
        }
    }

    pub async fn send_batch(&self, key: &str, payloads: &[Vec<u8>]) -> Result<(), QueueError> {
        match &self.inner {
            QueueProducerInner::Iggy(p) => p.send_batch(key, payloads).await,
            QueueProducerInner::Postgres(p) => p.send_batch(key, payloads).await,
            QueueProducerInner::Memory(p) => p.send_batch(key, payloads),
        }
    }
}

/// Consumer-group handle enforcing explicit manual checkpoint commits.
pub struct DurableConsumer {
    inner: DurableConsumerInner,
}

impl fmt::Debug for DurableConsumer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DurableConsumer(..)")
    }
}

enum DurableConsumerInner {
    Iggy(Box<iggy_backend::IggyDurableConsumer>),
    Postgres(postgres_backend::PostgresDurableConsumer),
    Memory(memory_backend::MemoryDurableConsumer),
}

impl DurableConsumer {
    pub async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        match &mut self.inner {
            DurableConsumerInner::Iggy(c) => c.recv().await,
            DurableConsumerInner::Postgres(c) => c.recv().await,
            DurableConsumerInner::Memory(c) => c.recv().await,
        }
    }

    pub async fn commit(&self, checkpoint: &QueueCheckpoint) -> Result<(), QueueError> {
        match &self.inner {
            DurableConsumerInner::Iggy(c) => c.commit(checkpoint).await,
            DurableConsumerInner::Postgres(c) => c.commit(checkpoint).await,
            DurableConsumerInner::Memory(c) => c.commit(checkpoint),
        }
    }

    pub async fn shutdown(self) -> Result<(), QueueError> {
        match self.inner {
            DurableConsumerInner::Iggy(c) => c.shutdown().await,
            DurableConsumerInner::Postgres(_) | DurableConsumerInner::Memory(_) => Ok(()),
        }
    }
}

/// Process-local fan-out consumer starting from [`StartPosition`] without committing offsets.
pub struct BroadcastConsumer {
    inner: BroadcastConsumerInner,
}

impl fmt::Debug for BroadcastConsumer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("BroadcastConsumer(..)")
    }
}

enum BroadcastConsumerInner {
    Iggy(iggy_backend::IggyBroadcastConsumer),
    Postgres(postgres_backend::PostgresBroadcastConsumer),
    Memory(memory_backend::MemoryBroadcastConsumer),
}

impl BroadcastConsumer {
    pub async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        match &mut self.inner {
            BroadcastConsumerInner::Iggy(c) => c.recv().await,
            BroadcastConsumerInner::Postgres(c) => c.recv().await,
            BroadcastConsumerInner::Memory(c) => c.recv().await,
        }
    }

    pub async fn shutdown(self) -> Result<(), QueueError> {
        match self.inner {
            BroadcastConsumerInner::Iggy(c) => c.shutdown().await,
            BroadcastConsumerInner::Postgres(_) | BroadcastConsumerInner::Memory(_) => Ok(()),
        }
    }
}
