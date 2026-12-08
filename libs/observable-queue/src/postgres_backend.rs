use crate::port::{
    CheckpointInner, QueueCheckpoint, QueueError, QueueMessage, StartPosition, TopicDurability,
    TopicInfo, TopicSpec, partition_for_key,
};
use sqlx::{PgPool, Row, postgres::PgListener};
use std::collections::VecDeque;
use std::time::Duration;

const NOTIFY_CHANNEL: &str = "observable_queue_events";
const BATCH_LIMIT: i64 = 256;
const POLL_FALLBACK_INTERVAL: Duration = Duration::from_millis(200);

fn map_sqlx_error(err: sqlx::Error) -> QueueError {
    match &err {
        sqlx::Error::Io(_)
        | sqlx::Error::PoolTimedOut
        | sqlx::Error::PoolClosed
        | sqlx::Error::WorkerCrashed => QueueError::Transient(err.to_string()),
        sqlx::Error::RowNotFound => QueueError::NotFound(err.to_string()),
        sqlx::Error::Configuration(_) => QueueError::Config(err.to_string()),
        _ => QueueError::Other(err.to_string()),
    }
}

fn durability_to_str(d: TopicDurability) -> &'static str {
    match d {
        TopicDurability::Persisted => "persisted",
        TopicDurability::Replicated => "replicated",
    }
}

fn str_to_durability(s: &str) -> Result<TopicDurability, QueueError> {
    match s {
        "persisted" => Ok(TopicDurability::Persisted),
        "replicated" => Ok(TopicDurability::Replicated),
        other => Err(QueueError::Protocol(format!(
            "unknown topic durability: {other}"
        ))),
    }
}

#[derive(Clone)]
pub(crate) struct PostgresBackendClient {
    pool: PgPool,
}

impl PostgresBackendClient {
    pub(crate) async fn connect(url: &str) -> Result<Self, QueueError> {
        let pool = PgPool::connect(url).await.map_err(map_sqlx_error)?;
        Ok(Self { pool })
    }

    pub(crate) fn from_pool(pool: PgPool) -> Self {
        Self { pool }
    }

    pub(crate) async fn ping(&self) -> Result<(), QueueError> {
        sqlx::query("SELECT 1")
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_error)?;
        Ok(())
    }

    pub(crate) async fn ensure_topic(&self, spec: &TopicSpec) -> Result<TopicInfo, QueueError> {
        let partitions = i32::try_from(spec.partitions.max(1))
            .map_err(|_| QueueError::Config("partition count exceeds i32".into()))?;
        sqlx::query(
            "INSERT INTO queue.topics (name, partitions_count, durability, consumer_offset_durability)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (name) DO NOTHING",
        )
        .bind(&spec.name)
        .bind(partitions)
        .bind(durability_to_str(spec.durability))
        .bind(durability_to_str(spec.offset_durability))
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_error)?;

        self.topic_info(&spec.name)
            .await?
            .ok_or_else(|| QueueError::Other(format!("topic {} missing after insert", spec.name)))
    }

    pub(crate) async fn topic_info(&self, topic: &str) -> Result<Option<TopicInfo>, QueueError> {
        let row = sqlx::query(
            "SELECT name, partitions_count, durability, consumer_offset_durability
             FROM queue.topics
             WHERE name = $1",
        )
        .bind(topic)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_error)?;

        let Some(row) = row else {
            return Ok(None);
        };
        let partitions = row.get::<i32, _>("partitions_count").max(1) as u32;
        Ok(Some(TopicInfo {
            name: row.get("name"),
            partitions,
            durability: str_to_durability(row.get("durability"))?,
            offset_durability: str_to_durability(row.get("consumer_offset_durability"))?,
        }))
    }

    pub(crate) async fn producer(
        &self,
        topic: &str,
    ) -> Result<PostgresBackendProducer, QueueError> {
        let info = self
            .topic_info(topic)
            .await?
            .ok_or_else(|| QueueError::NotFound(format!("topic {topic} does not exist")))?;
        Ok(PostgresBackendProducer {
            pool: self.pool.clone(),
            topic: info.name,
            partitions: info.partitions,
        })
    }

    pub(crate) async fn durable_consumer(
        &self,
        group: &str,
        topic: &str,
    ) -> Result<PostgresDurableConsumer, QueueError> {
        self.topic_info(topic)
            .await?
            .ok_or_else(|| QueueError::NotFound(format!("topic {topic} does not exist")))?;
        let listener = make_listener(&self.pool, topic).await?;
        Ok(PostgresDurableConsumer {
            pool: self.pool.clone(),
            listener,
            group: group.to_string(),
            topic: topic.to_string(),
            cursor_id: 0,
            buffer: VecDeque::new(),
        })
    }

    pub(crate) async fn broadcast_consumer(
        &self,
        topic: &str,
        start: StartPosition,
    ) -> Result<PostgresBroadcastConsumer, QueueError> {
        self.topic_info(topic)
            .await?
            .ok_or_else(|| QueueError::NotFound(format!("topic {topic} does not exist")))?;
        let cursor_id: i64 = match start {
            StartPosition::Earliest => 0,
            StartPosition::Latest => sqlx::query_scalar(
                "SELECT COALESCE(MAX(id), 0) FROM queue.messages WHERE topic = $1",
            )
            .bind(topic)
            .fetch_one(&self.pool)
            .await
            .map_err(map_sqlx_error)?,
        };
        let listener = make_listener(&self.pool, topic).await?;
        Ok(PostgresBroadcastConsumer {
            pool: self.pool.clone(),
            listener,
            topic: topic.to_string(),
            cursor_id,
            buffer: VecDeque::new(),
        })
    }
}

async fn make_listener(pool: &PgPool, _topic: &str) -> Result<PgListener, QueueError> {
    let mut listener = PgListener::connect_with(pool)
        .await
        .map_err(map_sqlx_error)?;
    listener
        .listen(NOTIFY_CHANNEL)
        .await
        .map_err(map_sqlx_error)?;
    Ok(listener)
}

async fn wait_for_notification(listener: &mut PgListener, topic: &str) -> Result<(), QueueError> {
    let deadline = tokio::time::sleep(POLL_FALLBACK_INTERVAL);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            _ = &mut deadline => return Ok(()),
            res = listener.recv() => match res {
                Ok(n) if n.payload() == topic => return Ok(()),
                Ok(_) => continue,
                Err(e) => return Err(map_sqlx_error(e)),
            }
        }
    }
}

pub(crate) struct PostgresBackendProducer {
    pool: PgPool,
    topic: String,
    partitions: u32,
}

impl PostgresBackendProducer {
    pub(crate) async fn send(&self, key: &str, payload: &[u8]) -> Result<(), QueueError> {
        self.send_batch(key, &[payload.to_vec()]).await
    }

    pub(crate) async fn send_batch(
        &self,
        key: &str,
        payloads: &[Vec<u8>],
    ) -> Result<(), QueueError> {
        if payloads.is_empty() {
            return Ok(());
        }
        let partition_id = partition_for_key(key, self.partitions) as i32;
        let mut tx = self.pool.begin().await.map_err(map_sqlx_error)?;
        for payload in payloads {
            sqlx::query(
                "INSERT INTO queue.messages (topic, partition_id, partition_key, payload)
                 VALUES ($1, $2, $3, $4)",
            )
            .bind(&self.topic)
            .bind(partition_id)
            .bind(key)
            .bind(payload)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx_error)?;
        }
        sqlx::query("SELECT pg_notify($1, $2)")
            .bind(NOTIFY_CHANNEL)
            .bind(&self.topic)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx_error)?;
        tx.commit().await.map_err(map_sqlx_error)?;
        Ok(())
    }
}

pub(crate) struct PostgresDurableConsumer {
    pool: PgPool,
    listener: PgListener,
    group: String,
    topic: String,
    cursor_id: i64,
    buffer: VecDeque<QueueMessage>,
}

impl PostgresDurableConsumer {
    pub(crate) async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        loop {
            if let Some(msg) = self.buffer.pop_front() {
                return Ok(msg);
            }
            let rows = sqlx::query(
                "SELECT m.id, m.partition_id, m.payload
                 FROM queue.messages m
                 LEFT JOIN queue.consumer_offsets o
                   ON o.group_id = $1 AND o.topic = m.topic AND o.partition_id = m.partition_id
                 WHERE m.topic = $2
                   AND m.id > GREATEST(COALESCE(o.committed_offset, 0), $3)
                 ORDER BY m.id ASC
                 LIMIT $4",
            )
            .bind(&self.group)
            .bind(&self.topic)
            .bind(self.cursor_id)
            .bind(BATCH_LIMIT)
            .fetch_all(&self.pool)
            .await
            .map_err(map_sqlx_error)?;

            if rows.is_empty() {
                wait_for_notification(&mut self.listener, &self.topic).await?;
                continue;
            }
            for row in rows {
                let id = row.get::<i64, _>("id");
                let partition_id = row.get::<i32, _>("partition_id") as u32;
                let payload = row.get::<Vec<u8>, _>("payload");
                self.cursor_id = self.cursor_id.max(id);
                let offset = id as u64;
                self.buffer.push_back(QueueMessage {
                    topic: self.topic.clone(),
                    partition_id,
                    offset,
                    payload,
                    checkpoint: QueueCheckpoint {
                        inner: CheckpointInner::Offset {
                            partition_id,
                            offset,
                        },
                    },
                });
            }
        }
    }

    pub(crate) async fn commit(&self, checkpoint: &QueueCheckpoint) -> Result<(), QueueError> {
        let partition_id = checkpoint.partition_id() as i32;
        let offset = i64::try_from(checkpoint.offset())
            .map_err(|_| QueueError::Protocol("offset exceeds i64".into()))?;
        sqlx::query(
            "INSERT INTO queue.consumer_offsets (group_id, topic, partition_id, committed_offset)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (group_id, topic, partition_id) DO UPDATE
             SET committed_offset = GREATEST(queue.consumer_offsets.committed_offset, EXCLUDED.committed_offset),
                 updated_at = now()",
        )
        .bind(&self.group)
        .bind(&self.topic)
        .bind(partition_id)
        .bind(offset)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_error)?;
        Ok(())
    }
}

pub(crate) struct PostgresBroadcastConsumer {
    pool: PgPool,
    listener: PgListener,
    topic: String,
    cursor_id: i64,
    buffer: VecDeque<QueueMessage>,
}

impl PostgresBroadcastConsumer {
    pub(crate) async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        loop {
            if let Some(msg) = self.buffer.pop_front() {
                return Ok(msg);
            }
            let rows = sqlx::query(
                "SELECT id, partition_id, payload
                 FROM queue.messages
                 WHERE topic = $1 AND id > $2
                 ORDER BY id ASC
                 LIMIT $3",
            )
            .bind(&self.topic)
            .bind(self.cursor_id)
            .bind(BATCH_LIMIT)
            .fetch_all(&self.pool)
            .await
            .map_err(map_sqlx_error)?;

            if rows.is_empty() {
                wait_for_notification(&mut self.listener, &self.topic).await?;
                continue;
            }
            for row in rows {
                let id = row.get::<i64, _>("id");
                let partition_id = row.get::<i32, _>("partition_id") as u32;
                let payload = row.get::<Vec<u8>, _>("payload");
                self.cursor_id = self.cursor_id.max(id);
                let offset = id as u64;
                self.buffer.push_back(QueueMessage {
                    topic: self.topic.clone(),
                    partition_id,
                    offset,
                    payload,
                    checkpoint: QueueCheckpoint {
                        inner: CheckpointInner::Offset {
                            partition_id,
                            offset,
                        },
                    },
                });
            }
        }
    }
}
