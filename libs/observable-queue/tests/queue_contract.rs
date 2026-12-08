use observable_queue::{
    InMemoryBroker, QueueClient, QueueConfig, StartPosition, TopicDurability, TopicSpec,
};
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use test_support::iggy::IsolatedIggy;
use uuid::Uuid;

fn unique_name(prefix: &str) -> String {
    format!("{prefix}-{}", Uuid::new_v4().simple())
}

fn now_micros() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock")
        .as_micros()
}

async fn connect_all_backends() -> Vec<(&'static str, QueueClient)> {
    let mem = QueueClient::connect(QueueConfig::InMemory(InMemoryBroker::new()))
        .await
        .expect("in-memory connect");
    let pg = QueueClient::connect(QueueConfig::PostgresPool(
        test_support::postgres::shared_pool().await,
    ))
    .await
    .expect("postgres connect");
    let iggy = QueueClient::connect(QueueConfig::Iggy {
        url: test_support::iggy::shared_url().await.to_string(),
        stream: QueueConfig::DEFAULT_IGGY_STREAM.to_string(),
    })
    .await
    .expect("iggy connect");
    vec![("memory", mem), ("postgres", pg), ("iggy", iggy)]
}

async fn assert_ensure_topic_contract(name: &str, client: &QueueClient) {
    let persisted_name = unique_name("persisted");
    let persisted_spec = TopicSpec::persisted(&persisted_name, 2);
    let info = client
        .ensure_topic(&persisted_spec)
        .await
        .unwrap_or_else(|e| panic!("{name}: ensure persisted failed: {e}"));
    assert_eq!(info.name, persisted_name, "{name}");
    assert_eq!(info.partitions, 2, "{name}");
    assert_eq!(info.durability, TopicDurability::Persisted, "{name}");
    assert_eq!(info.offset_durability, TopicDurability::Persisted, "{name}");

    let second = client
        .ensure_topic(&persisted_spec)
        .await
        .unwrap_or_else(|e| panic!("{name}: idempotent ensure persisted failed: {e}"));
    assert_eq!(second, info, "{name}");

    let replicated_name = unique_name("replicated");
    let replicated_info = client
        .ensure_topic(&TopicSpec::replicated(&replicated_name, 1))
        .await
        .unwrap_or_else(|e| panic!("{name}: ensure replicated failed: {e}"));
    assert_eq!(
        replicated_info.durability,
        TopicDurability::Replicated,
        "{name}"
    );
}

async fn assert_keyed_partitioning_contract(name: &str, client: &QueueClient) {
    let topic = unique_name("keyed");
    client
        .ensure_topic(&TopicSpec::persisted(&topic, 4))
        .await
        .unwrap_or_else(|e| panic!("{name}: ensure failed: {e}"));
    let producer = client
        .producer(&topic)
        .await
        .unwrap_or_else(|e| panic!("{name}: producer failed: {e}"));

    for tenant in ["tenant-alpha", "tenant-beta"] {
        for seq in 0..8_u32 {
            let payload = format!("{tenant}:{seq:02}");
            producer
                .send(tenant, payload.as_bytes())
                .await
                .unwrap_or_else(|e| panic!("{name}: send failed: {e}"));
        }
    }

    let group = unique_name("grp-keyed");
    let mut consumer = client
        .durable_consumer(&group, &topic)
        .await
        .unwrap_or_else(|e| panic!("{name}: consumer failed: {e}"));

    let mut per_key_partitions: BTreeMap<String, BTreeSet<u32>> = BTreeMap::new();
    let mut per_key_seqs: BTreeMap<String, Vec<u32>> = BTreeMap::new();

    for _ in 0..16 {
        let msg = tokio::time::timeout(Duration::from_secs(10), consumer.recv())
            .await
            .unwrap_or_else(|_| panic!("{name}: recv timeout"))
            .unwrap_or_else(|e| panic!("{name}: recv err: {e}"));
        let text = String::from_utf8(msg.payload.clone()).expect("utf8 payload");
        let (key, seq_str) = text.split_once(':').expect("key:seq");
        let seq: u32 = seq_str.parse().expect("seq");
        per_key_partitions
            .entry(key.to_string())
            .or_default()
            .insert(msg.partition_id);
        per_key_seqs.entry(key.to_string()).or_default().push(seq);
        consumer
            .commit(msg.checkpoint())
            .await
            .unwrap_or_else(|e| panic!("{name}: commit failed: {e}"));
    }

    consumer.shutdown().await.expect("shutdown");

    for tenant in ["tenant-alpha", "tenant-beta"] {
        assert_eq!(
            per_key_partitions.get(tenant).map(BTreeSet::len),
            Some(1),
            "{name}: key {tenant} mapped across partitions: {per_key_partitions:?}"
        );
        assert_eq!(
            per_key_seqs.get(tenant),
            Some(&(0..8_u32).collect::<Vec<_>>()),
            "{name}: key {tenant} out of order"
        );
    }
}

async fn assert_manual_commit_replay_contract(name: &str, client: &QueueClient) {
    let topic = unique_name("manual");
    client
        .ensure_topic(&TopicSpec::persisted(&topic, 2))
        .await
        .unwrap_or_else(|e| panic!("{name}: ensure failed: {e}"));
    let producer = client.producer(&topic).await.expect("producer");

    let mut expected = BTreeSet::new();
    for key in ["key-one", "key-two"] {
        for seq in 0..6_u32 {
            let item = format!("{key}:{seq:02}");
            expected.insert(item.clone());
            producer
                .send(key, item.as_bytes())
                .await
                .unwrap_or_else(|e| panic!("{name}: send failed: {e}"));
        }
    }

    let group = unique_name("grp-manual");
    let mut committed = BTreeSet::new();
    {
        let mut consumer = client.durable_consumer(&group, &topic).await.expect("c1");
        for _ in 0..6 {
            let msg = tokio::time::timeout(Duration::from_secs(10), consumer.recv())
                .await
                .unwrap_or_else(|_| panic!("{name}: c1 timeout"))
                .expect("c1 recv");
            let text = String::from_utf8(msg.payload.clone()).expect("utf8");
            committed.insert(text);
            consumer.commit(msg.checkpoint()).await.expect("c1 commit");
        }
        consumer.shutdown().await.expect("c1 shutdown");
    }
    assert_eq!(committed.len(), 6, "{name}: committed count");

    let mut replayed = BTreeSet::new();
    {
        let mut consumer = client.durable_consumer(&group, &topic).await.expect("c2");
        for _ in 0..6 {
            let msg = tokio::time::timeout(Duration::from_secs(10), consumer.recv())
                .await
                .unwrap_or_else(|_| panic!("{name}: c2 timeout"))
                .expect("c2 recv");
            let text = String::from_utf8(msg.payload.clone()).expect("utf8");
            assert!(
                !committed.contains(&text),
                "{name}: committed item {text} was redelivered"
            );
            replayed.insert(text);
            consumer.commit(msg.checkpoint()).await.expect("c2 commit");
        }
        consumer.shutdown().await.expect("c2 shutdown");
    }

    let combined: BTreeSet<String> = committed.union(&replayed).cloned().collect();
    assert_eq!(combined, expected, "{name}: combined delivery mismatch");
}

async fn assert_broadcast_latest_and_earliest_contract(name: &str, client: &QueueClient) {
    let topic = unique_name("broadcast");
    client
        .ensure_topic(&TopicSpec::replicated(&topic, 2))
        .await
        .unwrap_or_else(|e| panic!("{name}: ensure failed: {e}"));
    let producer = client.producer(&topic).await.expect("producer");

    for i in 0..6_u32 {
        let key = if i % 2 == 0 { "t1" } else { "t2" };
        producer
            .send(key, format!("pre:{i}").as_bytes())
            .await
            .expect("seed send");
    }

    let mut live_sub = client
        .broadcast_consumer(&unique_name("sub-live"), &topic, StartPosition::Latest)
        .await
        .unwrap_or_else(|e| panic!("{name}: broadcast Latest failed: {e}"));

    let recv_task = tokio::spawn(async move {
        let mut latencies_us = Vec::with_capacity(10);
        while latencies_us.len() < 10 {
            let msg = tokio::time::timeout(Duration::from_secs(10), live_sub.recv())
                .await
                .expect("live recv timeout")
                .expect("live recv");
            let text = String::from_utf8(msg.payload.clone()).expect("utf8");
            assert!(
                !text.starts_with("pre:"),
                "Latest subscriber received pre-existing message: {text}"
            );
            let sent_us: u128 = text
                .strip_prefix("live:")
                .expect("live prefix")
                .parse()
                .expect("timestamp micros");
            latencies_us.push(now_micros().saturating_sub(sent_us));
        }
        live_sub.shutdown().await.expect("live shutdown");
        latencies_us
    });

    tokio::time::sleep(Duration::from_millis(80)).await;
    for i in 0..10_u32 {
        let key = if i % 2 == 0 { "t1" } else { "t2" };
        let payload = format!("live:{}", now_micros());
        producer
            .send(key, payload.as_bytes())
            .await
            .expect("live send");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let mut latencies_us = recv_task.await.expect("recv_task");
    latencies_us.sort_unstable();
    let p95_ms = latencies_us[latencies_us.len() - 1] as f64 / 1000.0;
    assert!(
        p95_ms < 2000.0,
        "{name}: broadcast max/p95 latency {p95_ms:.2}ms exceeded 2000ms"
    );

    let mut earliest_sub = client
        .broadcast_consumer(&unique_name("sub-early"), &topic, StartPosition::Earliest)
        .await
        .expect("broadcast Earliest");
    let mut seen_pre = 0_u32;
    for _ in 0..16 {
        let msg = tokio::time::timeout(Duration::from_secs(10), earliest_sub.recv())
            .await
            .expect("earliest timeout")
            .expect("earliest recv");
        if String::from_utf8_lossy(&msg.payload).starts_with("pre:") {
            seen_pre += 1;
        }
    }
    earliest_sub.shutdown().await.expect("earliest shutdown");
    assert_eq!(
        seen_pre, 6,
        "{name}: Earliest subscriber should see all 6 pre-seeded messages"
    );
}

#[test]
fn config_from_url_validates_schemes() {
    assert!(matches!(
        QueueConfig::from_url("iggy://iggy:iggy@localhost:8090", None).unwrap(),
        QueueConfig::Iggy { stream, .. } if stream == "observable"
    ));
    assert!(matches!(
        QueueConfig::from_url("iggy+tcp://user:pw@host:8090", Some("custom")).unwrap(),
        QueueConfig::Iggy { stream, .. } if stream == "custom"
    ));
    assert!(matches!(
        QueueConfig::from_url("postgres://u:p@localhost:5432/db", None).unwrap(),
        QueueConfig::Postgres { .. }
    ));
    assert!(!QueueConfig::from_url("", None).unwrap_err().is_retryable());
    assert!(QueueConfig::from_url("kafka://localhost:9092", None).is_err());
}

#[tokio::test]
async fn memory_broker_reports_retryable_failure_when_unavailable() {
    let broker = InMemoryBroker::new();
    let client = QueueClient::connect(QueueConfig::InMemory(broker.clone()))
        .await
        .expect("connect");
    client.ping().await.expect("healthy ping");
    client
        .ensure_topic(&TopicSpec::persisted("t1", 1))
        .await
        .expect("topic");

    broker.set_unavailable(true);
    let err = client.ping().await.expect_err("unavailable ping must fail");
    assert!(err.is_retryable(), "expected transient error, got {err}");
    let send_err = client
        .producer("t1")
        .await
        .expect_err("unavailable producer must fail");
    assert!(send_err.is_retryable());

    broker.set_unavailable(false);
    client.ping().await.expect("recovered ping");
}

#[tokio::test]
async fn shared_contract_suite_passes_across_all_backends() {
    let backends = connect_all_backends().await;
    for (name, client) in &backends {
        client
            .ping()
            .await
            .unwrap_or_else(|e| panic!("{name}: ping failed: {e}"));
        assert_ensure_topic_contract(name, client).await;
        assert_keyed_partitioning_contract(name, client).await;
        assert_manual_commit_replay_contract(name, client).await;
        assert_broadcast_latest_and_earliest_contract(name, client).await;
    }
}

#[tokio::test]
async fn iggy_persisted_messages_and_offsets_survive_sigkill() {
    let iggy = IsolatedIggy::start().await;
    let topic = unique_name("sigkill");
    let group = unique_name("grp-sigkill");
    let cfg = QueueConfig::Iggy {
        url: iggy.tcp_url().to_string(),
        stream: "sigkill-stream".to_string(),
    };

    let client = QueueClient::connect(cfg.clone()).await.expect("connect");
    let info = client
        .ensure_topic(&TopicSpec::persisted(&topic, 4))
        .await
        .expect("persisted topic");
    assert_eq!(info.durability, TopicDurability::Persisted);
    assert_eq!(info.offset_durability, TopicDurability::Persisted);

    let producer = client.producer(&topic).await.expect("producer");
    let mut expected = BTreeSet::new();
    for key in ["tenant-a", "tenant-b"] {
        for seq in 0..10_u32 {
            let item = format!("{key}:{seq:02}");
            expected.insert(item.clone());
            producer.send(key, item.as_bytes()).await.expect("send");
        }
    }

    let mut committed = BTreeSet::new();
    {
        let mut consumer = client.durable_consumer(&group, &topic).await.expect("c1");
        for _ in 0..10 {
            let msg = tokio::time::timeout(Duration::from_secs(10), consumer.recv())
                .await
                .expect("c1 timeout")
                .expect("c1 recv");
            let text = String::from_utf8(msg.payload.clone()).expect("utf8");
            committed.insert(text);
            consumer.commit(msg.checkpoint()).await.expect("c1 commit");
        }
        consumer.shutdown().await.expect("c1 shutdown");
    }
    drop(client);

    iggy.kill_and_restart().await;

    let resumed_client = QueueClient::connect(cfg).await.expect("reconnect");
    let mut resumed_consumer = resumed_client
        .durable_consumer(&group, &topic)
        .await
        .expect("c2");
    let mut after_kill = BTreeSet::new();
    for _ in 0..10 {
        let msg = tokio::time::timeout(Duration::from_secs(10), resumed_consumer.recv())
            .await
            .expect("c2 timeout")
            .expect("c2 recv");
        let text = String::from_utf8(msg.payload.clone()).expect("utf8");
        assert!(
            !committed.contains(&text),
            "committed message {text} redelivered after SIGKILL"
        );
        after_kill.insert(text);
        resumed_consumer
            .commit(msg.checkpoint())
            .await
            .expect("c2 commit");
    }
    resumed_consumer.shutdown().await.expect("c2 shutdown");

    let combined: BTreeSet<String> = committed.union(&after_kill).cloned().collect();
    assert_eq!(combined, expected);
}
