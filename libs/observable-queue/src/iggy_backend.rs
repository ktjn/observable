use crate::port::{
    CheckpointInner, QueueCheckpoint, QueueError, QueueMessage, StartPosition, TopicDurability,
    TopicInfo, TopicSpec,
};
use futures_util::StreamExt;
use futures_util::stream::SelectAll;
use iggy::prelude::*;
use std::sync::Arc;
use std::time::Duration;

const PING_TIMEOUT: Duration = Duration::from_secs(2);
const POLL_WAIT: Duration = Duration::from_secs(5);

fn map_iggy_error(err: IggyError) -> QueueError {
    match err {
        IggyError::Disconnected
        | IggyError::CannotEstablishConnection
        | IggyError::NotConnected
        | IggyError::TcpError
        | IggyError::QuicError
        | IggyError::TransientNotCommitted
        | IggyError::TransientNotAccepted
        | IggyError::BackgroundSendTimeout
        | IggyError::BackgroundWorkerDisconnected
        | IggyError::TaskTimeout
        | IggyError::OperationUncertain(_)
        | IggyError::LaneBlocked(_)
        | IggyError::PartitionLaneBlocked(_, _) => QueueError::Transient(err.to_string()),
        IggyError::InvalidConfiguration
        | IggyError::InvalidIdentifier
        | IggyError::InvalidServerAddress
        | IggyError::InvalidClientAddress
        | IggyError::InvalidCredentials
        | IggyError::Unauthenticated
        | IggyError::Unauthorized => QueueError::Config(err.to_string()),
        IggyError::ResourceNotFound(_)
        | IggyError::StreamIdNotFound(_)
        | IggyError::StreamNameNotFound(_)
        | IggyError::TopicIdNotFound(_, _)
        | IggyError::TopicNameNotFound(_, _) => QueueError::NotFound(err.to_string()),
        other => QueueError::Protocol(other.to_string()),
    }
}

fn to_iggy_durability(d: TopicDurability) -> Durability {
    match d {
        TopicDurability::Persisted => Durability::Persisted,
        TopicDurability::Replicated => Durability::Replicated,
    }
}

fn from_iggy_durability(d: Durability) -> TopicDurability {
    match d {
        Durability::Persisted => TopicDurability::Persisted,
        Durability::Replicated => TopicDurability::Replicated,
    }
}

fn topic_details_to_info(details: &TopicDetails) -> TopicInfo {
    let resolved = details.resolved_options();
    TopicInfo {
        name: details.name.clone(),
        partitions: details.partitions_count,
        durability: from_iggy_durability(resolved.runtime.durability),
        offset_durability: from_iggy_durability(resolved.runtime.consumer_offset_durability),
    }
}

async fn connect_raw(url: &str) -> Result<IggyClient, QueueError> {
    let client = IggyClient::from_connection_string(url).map_err(map_iggy_error)?;
    client.connect().await.map_err(map_iggy_error)?;
    Ok(client)
}

#[derive(Clone)]
pub(crate) struct IggyBackendClient {
    url: String,
    stream: String,
    client: Arc<IggyClient>,
}

impl IggyBackendClient {
    pub(crate) async fn connect(url: &str, stream: &str) -> Result<Self, QueueError> {
        let client = Arc::new(connect_raw(url).await?);
        Ok(Self {
            url: url.to_string(),
            stream: stream.to_string(),
            client,
        })
    }

    pub(crate) async fn ping(&self) -> Result<(), QueueError> {
        match tokio::time::timeout(PING_TIMEOUT, self.client.ping()).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(e)) => Err(map_iggy_error(e)),
            Err(_) => Err(QueueError::Transient("iggy ping timed out".into())),
        }
    }

    pub(crate) async fn probe_url(url: &str) -> Result<(), QueueError> {
        let client = match tokio::time::timeout(PING_TIMEOUT, connect_raw(url)).await {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => return Err(e),
            Err(_) => return Err(QueueError::Transient("iggy probe connect timed out".into())),
        };
        let ping_res = match tokio::time::timeout(PING_TIMEOUT, client.ping()).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(e)) => Err(map_iggy_error(e)),
            Err(_) => Err(QueueError::Transient("iggy probe ping timed out".into())),
        };
        let _ = client.disconnect().await;
        ping_res
    }

    pub(crate) async fn ensure_topic(&self, spec: &TopicSpec) -> Result<TopicInfo, QueueError> {
        let stream_id = Identifier::named(&self.stream).map_err(map_iggy_error)?;
        if self
            .client
            .get_stream(&stream_id)
            .await
            .map_err(map_iggy_error)?
            .is_none()
        {
            match self
                .client
                .create_stream(&self.stream, &StreamCreateOptions::default())
                .await
            {
                Ok(_) => {}
                Err(IggyError::StreamNameAlreadyExists(_)) => {}
                Err(e) => return Err(map_iggy_error(e)),
            }
        }

        let topic_id = Identifier::named(&spec.name).map_err(map_iggy_error)?;
        if let Some(existing) = self
            .client
            .get_topic(&stream_id, &topic_id)
            .await
            .map_err(map_iggy_error)?
        {
            return Ok(topic_details_to_info(&existing));
        }

        let options = TopicCreateOptions {
            partitions_count: Some(spec.partitions.max(1)),
            durability: to_iggy_durability(spec.durability),
            consumer_offset_durability: to_iggy_durability(spec.offset_durability),
            ..Default::default()
        };
        match self
            .client
            .create_topic(&stream_id, &spec.name, &options)
            .await
        {
            Ok(created) => Ok(topic_details_to_info(&created)),
            Err(IggyError::TopicNameAlreadyExists(_, _)) => self
                .topic_info(&spec.name)
                .await?
                .ok_or_else(|| QueueError::NotFound(spec.name.clone())),
            Err(e) => Err(map_iggy_error(e)),
        }
    }

    pub(crate) async fn topic_info(&self, topic: &str) -> Result<Option<TopicInfo>, QueueError> {
        let stream_id = Identifier::named(&self.stream).map_err(map_iggy_error)?;
        if self
            .client
            .get_stream(&stream_id)
            .await
            .map_err(map_iggy_error)?
            .is_none()
        {
            return Ok(None);
        }
        let topic_id = Identifier::named(topic).map_err(map_iggy_error)?;
        let details = self
            .client
            .get_topic(&stream_id, &topic_id)
            .await
            .map_err(map_iggy_error)?;
        Ok(details.as_ref().map(topic_details_to_info))
    }

    pub(crate) async fn producer(&self, topic: &str) -> Result<IggyBackendProducer, QueueError> {
        let producer = self
            .client
            .producer(&self.stream, topic)
            .map_err(map_iggy_error)?
            .do_not_create_stream_if_not_exists()
            .do_not_create_topic_if_not_exists()
            .direct(DirectConfig::builder().build())
            .build();
        producer.init().await.map_err(map_iggy_error)?;
        Ok(IggyBackendProducer { producer })
    }

    pub(crate) async fn durable_consumer(
        &self,
        group: &str,
        topic: &str,
    ) -> Result<IggyDurableConsumer, QueueError> {
        let client = connect_raw(&self.url).await?;
        let poll_options = PollOptions {
            commit: CommitPolicy::Manual,
            ..PollOptions::wait(IggyDuration::from(POLL_WAIT))
        };
        let mut consumer = client
            .consumer_group(group, &self.stream, topic)
            .map_err(map_iggy_error)?
            .poll_options(poll_options)
            .polling_strategy(PollingStrategy::next())
            .build();
        consumer.init().await.map_err(map_iggy_error)?;
        Ok(IggyDurableConsumer {
            client,
            consumer,
            topic: topic.to_string(),
        })
    }

    pub(crate) async fn broadcast_consumer(
        &self,
        subscriber: &str,
        topic: &str,
        start: StartPosition,
    ) -> Result<IggyBroadcastConsumer, QueueError> {
        let stream_id = Identifier::named(&self.stream).map_err(map_iggy_error)?;
        let topic_id = Identifier::named(topic).map_err(map_iggy_error)?;
        let details = self
            .client
            .get_topic(&stream_id, &topic_id)
            .await
            .map_err(map_iggy_error)?
            .ok_or_else(|| QueueError::NotFound(format!("topic {topic} does not exist")))?;

        let client = connect_raw(&self.url).await?;
        let mut streams = SelectAll::new();
        for p in &details.partitions {
            let start_offset = match start {
                StartPosition::Earliest => 0,
                StartPosition::Latest => {
                    if p.messages_count == 0 {
                        0
                    } else {
                        p.current_offset.saturating_add(1)
                    }
                }
            };
            let poll_options = PollOptions {
                commit: CommitPolicy::Manual,
                ..PollOptions::wait(IggyDuration::from(POLL_WAIT))
            };
            let mut consumer = client
                .consumer(&format!("{subscriber}-p{}", p.id), &self.stream, topic)
                .map_err(map_iggy_error)?
                .partitions([p.id])
                .polling_strategy(PollingStrategy::offset(start_offset))
                .poll_options(poll_options)
                .build();
            consumer.init().await.map_err(map_iggy_error)?;
            streams.push(consumer);
        }

        Ok(IggyBroadcastConsumer {
            client,
            streams,
            topic: topic.to_string(),
        })
    }
}

pub(crate) struct IggyBackendProducer {
    producer: IggyProducer,
}

impl IggyBackendProducer {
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
        let partitioning = Arc::new(Partitioning::messages_key_str(key).map_err(map_iggy_error)?);
        let mut msgs = Vec::with_capacity(payloads.len());
        for bytes in payloads {
            let msg = IggyMessage::builder()
                .payload(bytes::Bytes::copy_from_slice(bytes))
                .build()
                .map_err(map_iggy_error)?;
            msgs.push(msg);
        }
        self.producer
            .send_with_partitioning(msgs, Some(partitioning))
            .await
            .map_err(map_iggy_error)?;
        Ok(())
    }
}

pub(crate) struct IggyDurableConsumer {
    client: IggyClient,
    consumer: IggyConsumer,
    topic: String,
}

impl IggyDurableConsumer {
    pub(crate) async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        match self.consumer.next().await {
            Some(Ok(received)) => Ok(to_queue_message(&self.topic, received)),
            Some(Err(read_err)) => Err(map_iggy_error(read_err.error)),
            None => Err(QueueError::Transient("consumer stream closed".into())),
        }
    }

    pub(crate) async fn commit(&self, checkpoint: &QueueCheckpoint) -> Result<(), QueueError> {
        match &checkpoint.inner {
            CheckpointInner::Iggy(cp) => self.consumer.commit(*cp).await.map_err(map_iggy_error),
            CheckpointInner::Offset { .. } => {
                Err(QueueError::Config("mismatched checkpoint backend".into()))
            }
        }
    }

    pub(crate) async fn shutdown(self) -> Result<(), QueueError> {
        let mut consumer = self.consumer;
        consumer.shutdown().await.map_err(map_iggy_error)?;
        self.client.disconnect().await.map_err(map_iggy_error)?;
        Ok(())
    }
}

pub(crate) struct IggyBroadcastConsumer {
    client: IggyClient,
    streams: SelectAll<IggyConsumer>,
    topic: String,
}

impl IggyBroadcastConsumer {
    pub(crate) async fn recv(&mut self) -> Result<QueueMessage, QueueError> {
        match self.streams.next().await {
            Some(Ok(received)) => Ok(to_queue_message(&self.topic, received)),
            Some(Err(read_err)) => Err(map_iggy_error(read_err.error)),
            None => Err(QueueError::Transient("broadcast stream closed".into())),
        }
    }

    pub(crate) async fn shutdown(self) -> Result<(), QueueError> {
        for mut consumer in self.streams.into_iter() {
            consumer.shutdown().await.map_err(map_iggy_error)?;
        }
        self.client.disconnect().await.map_err(map_iggy_error)?;
        Ok(())
    }
}

fn to_queue_message(topic: &str, received: ReceivedMessage) -> QueueMessage {
    let offset = received.message.header.offset;
    let partition_id = received.partition_id;
    let checkpoint = QueueCheckpoint {
        inner: CheckpointInner::Iggy(received.checkpoint()),
    };
    let payload = received.message.payload.to_vec();
    QueueMessage {
        topic: topic.to_string(),
        partition_id,
        offset,
        payload,
        checkpoint,
    }
}
