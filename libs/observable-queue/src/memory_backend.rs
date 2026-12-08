use crate::port::{
    CheckpointInner, QueueCheckpoint, QueueError, QueueMessage, StartPosition, TopicInfo, TopicSpec,
};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

fn partition_for_key(key: &str, partitions: u32) -> u32 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    (hash % u64::from(partitions.max(1))) as u32
}

#[derive(Default)]
struct MemoryTopic {
    info: Option<TopicInfo>,
    partitions: Vec<Vec<Vec<u8>>>,
}

#[derive(Default)]
struct BrokerState {
    unavailable: bool,
    topics: HashMap<String, MemoryTopic>,
    offsets: HashMap<(String, String, u32), u64>,
    notify: Arc<Notify>,
}

/// Cloneable in-memory queue broker matching durable consumer-group and broadcast semantics.
#[derive(Clone, Default)]
pub struct InMemoryBroker {
    state: Arc<Mutex<BrokerState>>,
}

impl InMemoryBroker {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Toggles simulated broker unavailability for negative readiness/retry tests.
    pub fn set_unavailable(&self, unavailable: bool) {
        let notify = {
            let mut guard = self.state.lock().expect("memory broker lock");
            guard.unavailable = unavailable;
            guard.notify.clone()
        };
        notify.notify_waiters();
    }

    pub(crate) fn ping(&self) -> Result<(), QueueError> {
        let guard = self.state.lock().expect("memory broker lock");
        if guard.unavailable {
            return Err(QueueError::Transient("in-memory broker unavailable".into()));
        }
        Ok(())
    }

    pub(crate) fn ensure_topic(&self, spec: &TopicSpec) -> Result<TopicInfo, QueueError> {
        let mut guard = self.state.lock().expect("memory broker lock");
        if guard.unavailable {
            return Err(QueueError::Transient("in-memory broker unavailable".into()));
        }
        let entry = guard.topics.entry(spec.name.clone()).or_default();
        if let Some(info) = &entry.info {
            return Ok(info.clone());
        }
        let partitions = spec.partitions.max(1);
        let info = TopicInfo {
            name: spec.name.clone(),
            partitions,
            durability: spec.durability,
            offset_durability: spec.offset_durability,
        };
        entry.info = Some(info.clone());
        entry.partitions = vec![Vec::new(); partitions as usize];
        Ok(info)
    }

    pub(crate) fn topic_info(&self, topic: &str) -> Option<TopicInfo> {
        let guard = self.state.lock().expect("memory broker lock");
        guard.topics.get(topic).and_then(|t| t.info.clone())
    }

    pub(crate) fn producer(&self, topic: &str) -> Result<MemoryBackendProducer, QueueError> {
        self.require_topic(topic)?;
        Ok(MemoryBackendProducer {
            state: self.state.clone(),
            topic: topic.to_string(),
        })
    }

    pub(crate) fn durable_consumer(
        &self,
        group: &str,
        topic: &str,
    ) -> Result<MemoryDurableConsumer, QueueError> {
        let info = self.require_topic(topic)?;
        let guard = self.state.lock().expect("memory broker lock");
        let mut cursors = Vec::with_capacity(info.partitions as usize);
        for p in 0..info.partitions {
            let next_offset = guard
                .offsets
                .get(&(group.to_string(), topic.to_string(), p))
                .copied()
                .unwrap_or(0);
            cursors.push(next_offset);
        }
        Ok(MemoryDurableConsumer {
            state: self.state.clone(),
            group: group.to_string(),
            topic: topic.to_string(),
            cursors,
            rr_index: 0,
        })
    }

    pub(crate) fn broadcast_consumer(
        &self,
        topic: &str,
        start: StartPosition,
    ) -> Result<MemoryBroadcastConsumer, QueueError> {
        let info = self.require_topic(topic)?;
        let guard = self.state.lock().expect("memory broker lock");
        let topic_state = guard
            .topics
            .get(topic)
            .ok_or_else(|| QueueError::NotFound(topic.to_string()))?;
        let mut cursors = Vec::with_capacity(info.partitions as usize);
        for p in 0..info.partitions as usize {
            let offset = match start {
                StartPosition::Earliest => 0,
                StartPosition::Latest => topic_state.partitions[p].len() as u64,
            };
            cursors.push(offset);
        }
        Ok(MemoryBroadcastConsumer {
            state: self.state.clone(),
            topic: topic.to_string(),
            cursors,
            rr_index: 0,
        })
    }

    fn require_topic(&self, topic: &str) -> Result<TopicInfo, QueueError> {
        let guard = self.state.lock().expect("memory broker lock");
        if guard.unavailable {
            return Err(QueueError::Transient("in-memory broker unavailable".into()));
        }
        guard
            .topics
            .get(topic)
            .and_then(|t| t.info.clone())
            .ok_or_else(|| QueueError::NotFound(format!("topic {topic} does not exist")))
    }
}

pub(crate) struct MemoryBackendProducer {
    state: Arc<Mutex<BrokerState>>,
    topic: String,
}

impl MemoryBackendProducer {
    pub(crate) fn send(&self, key: &str, payload: &[u8]) -> Result<(), QueueError> {
        self.send_batch(key, &[payload.to_vec()])
    }

    pub(crate) fn send_batch(&self, key: &str, payloads: &[Vec<u8>]) -> Result<(), QueueError> {
        if payloads.is_empty() {
            return Ok(());
        }
        let notify = {
            let mut guard = self.state.lock().expect("memory broker lock");
            if guard.unavailable {
                return Err(QueueError::Transient("in-memory broker unavailable".into()));
            }
            let topic = guard.topics.get_mut(&self.topic).ok_or_else(|| {
                QueueError::NotFound(format!("topic {} does not exist", self.topic))
            })?;
            let partitions = topic.partitions.len() as u32;
            let partition_id = partition_for_key(key, partitions) as usize;
            for payload in payloads {
                topic.partitions[partition_id].push(payload.clone());
            }
            guard.notify.clone()
        };
        notify.notify_waiters();
        Ok(())
    }
}

pub(crate) struct MemoryDurableConsumer {
    state: Arc<Mutex<BrokerState>>,
    group: String,
    topic: String,
    cursors: Vec<u64>,
    rr_index: usize,
}

impl MemoryDurableConsumer {
    pub(crate) async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        poll_next_from_memory(
            &self.state,
            &self.topic,
            &mut self.cursors,
            &mut self.rr_index,
        )
        .await
    }

    pub(crate) fn commit(&self, checkpoint: &QueueCheckpoint) -> Result<(), QueueError> {
        let mut guard = self.state.lock().expect("memory broker lock");
        if guard.unavailable {
            return Err(QueueError::Transient("in-memory broker unavailable".into()));
        }
        let next = checkpoint.offset().saturating_add(1);
        guard
            .offsets
            .entry((
                self.group.clone(),
                self.topic.clone(),
                checkpoint.partition_id(),
            ))
            .and_modify(|prev| *prev = (*prev).max(next))
            .or_insert(next);
        Ok(())
    }
}

pub(crate) struct MemoryBroadcastConsumer {
    state: Arc<Mutex<BrokerState>>,
    topic: String,
    cursors: Vec<u64>,
    rr_index: usize,
}

impl MemoryBroadcastConsumer {
    pub(crate) async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        poll_next_from_memory(
            &self.state,
            &self.topic,
            &mut self.cursors,
            &mut self.rr_index,
        )
        .await
    }
}

async fn poll_next_from_memory(
    state: &Arc<Mutex<BrokerState>>,
    topic_name: &str,
    cursors: &mut [u64],
    rr_index: &mut usize,
) -> Result<QueueMessage, QueueError> {
    let mut pending: VecDeque<QueueMessage> = VecDeque::new();
    loop {
        if let Some(msg) = pending.pop_front() {
            return Ok(msg);
        }
        let notify = {
            let guard = state.lock().expect("memory broker lock");
            if guard.unavailable {
                return Err(QueueError::Transient("in-memory broker unavailable".into()));
            }
            let topic = guard.topics.get(topic_name).ok_or_else(|| {
                QueueError::NotFound(format!("topic {topic_name} does not exist"))
            })?;
            let count = topic.partitions.len();
            for step in 0..count {
                let p = (*rr_index + step) % count;
                let cursor = cursors[p] as usize;
                if let Some(payload) = topic.partitions[p].get(cursor) {
                    let offset = cursor as u64;
                    cursors[p] = offset + 1;
                    *rr_index = (p + 1) % count;
                    pending.push_back(QueueMessage {
                        topic: topic_name.to_string(),
                        partition_id: p as u32,
                        offset,
                        payload: payload.clone(),
                        checkpoint: QueueCheckpoint {
                            inner: CheckpointInner::Offset {
                                partition_id: p as u32,
                                offset,
                            },
                        },
                    });
                    break;
                }
            }
            guard.notify.clone()
        };
        if pending.is_empty() {
            notify.notified().await;
        }
    }
}
