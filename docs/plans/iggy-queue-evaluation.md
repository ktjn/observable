# Evaluation: Apache Iggy as a replacement for Redpanda

**Date:** 2026-12-08
**Status:** Investigation (no decision; no code, spec or ADR change)
**Scope:** queue/stream backbone of ADR-009 (`telemetry.raw.v1`, `telemetry.normalized.v1` and the event topics)

Given (Tommy, 2026-12-08): Kafka wire compatibility is **not** a requirement. Nothing outside our own services
speaks Kafka to the broker, so the only Kafka coupling is our own `rdkafka` code, which a replacement rewrites anyway.
No finding below depends on Kafka compatibility.

Given (Tommy, 2026-12-08): the broker must not run on a garbage-collected runtime (JVM, Go, .NET, ...). Redpanda
(C++/Seastar) and Iggy (Rust) both satisfy this **[F]**; it rules out Apache Kafka, NATS JetStream, Pulsar and
similar. It does not change the recommendation.

Labels: **[F]** fact verified in this repository or a primary source, **[A]** assumption, **[I]** inference.

## Recommendation

Do not replace Redpanda now. Revisit when Iggy ships 1.0 (stable on-disk format, rolling upgrades) and after a
time-boxed spike produces measured numbers for this workload. Reasons, in severity order:

1. **Durability default would silently break the RPO 0 claim.** Iggy's default topic durability `replicated` acks
   before any stable-storage barrier; on a single node an acked message can sit in process memory until 1024 messages
   or 1 MiB accumulate, with no periodic flush **[F]**. `docs/capacity-recovery.md` promises RPO 0 for a broker outage.
   Fixable by creating every durable topic with `durability=persisted` and `consumer_offset_durability=persisted`
   (both create-only) **[F]**, but that removes the configuration that Iggy's headline latency numbers use **[I]**.
2. **Pre-1.0 upgrade model.** 0.9 and 0.10 each required a fresh data directory and lockstep client/server upgrades;
   0.10 clients refuse older servers and "rolling upgrades don't work" **[F]**. With Renovate bumping images and crates,
   every Iggy minor becomes a coordinated drain-and-wipe across 7 services, compose, Helm and the demo image **[I]**.
3. **io_uring and seccomp.** The server needs Linux ≥ 5.19 and the documented container setup is
   `seccomp:unconfined` plus `memlock: -1` and `SYS_NICE`/`IPC_LOCK` **[F]**. That weakens container isolation for
   the queue (io_uring is a known kernel attack surface **[I]**), and Kubernetes `RuntimeDefault` seccomp profiles or
   hardened node images may block it **[A, unverified per platform]**. The single-container demo (`docker run`) would
   need users to pass extra security flags **[I]**.
4. **Gains are unmeasured.** No primary source gives an idle memory figure for Iggy; throughput/latency claims are
   vendor-published and partly compare Iggy with itself **[F]**. Observable's queue load is modest (single partition,
   single replica, 512 MiB Redpanda) **[F]**, so throughput is not the bottleneck being solved **[I]**.

The only material gain that is near-certain is removing `rdkafka` (`cmake-build` compiles librdkafka from C and needs
`libcurl4-openssl-dev` in the cloud container) in favour of a pure-Rust client **[F for the current cost, I for the
gain size]**.

## How observable uses Redpanda today **[F]**

| Topic | Producer | Consumer | Key | Commit semantics |
|---|---|---|---|---|
| `telemetry.raw.v1` | ingest-gateway (`queue/producer.rs`), chunked to 900 KB | stream-processor (`consumer.rs`), group | `tenant_id` | manual async commit after batch handler succeeds; retry forever |
| `telemetry.normalized.v1` | stream-processor (`normalized_producer.rs`) | storage-writer (`normalized_consumer.rs`), group | tenant | manual commit only after ClickHouse durable insert |
| `deployment.markers.v1` | admin-service | ingest-gateway (`deployment_registry.rs`), group, `earliest` | yes | auto-commit (cache only) |
| `change.markers.v1`, `health.transitions.v1`, `alerting.state.v1`, watermarks (`TELEMETRY_WATERMARKS_TOPIC`, not set in compose/Helm) | admin-service, health-service, alert-evaluator, storage-writer | query-api SSE hub (`subscriptions/hub.rs`) | yes | per-process unique group, `latest`, no commit (broadcast) |

- Client: `rdkafka 0.40` (`tokio`, `cmake-build`) in 7 service crates; 12 source files and 10 test files reference it.
- Readiness: ingest-gateway and stream-processor fetch broker metadata via `BaseConsumer` (`readyz.rs`).
- Kafka features used: producer `acks` default, keyed partitioning, consumer groups, manual offset commit,
  `auto.offset.reset`. **Not used:** transactions, idempotent producer, compaction, headers, Kafka Connect,
  Schema Registry. Payloads are JSON (`serde_json`).
- Exactly-once is handled downstream: ClickHouse dedup tokens / ReplacingMergeTree (`spec/system.yaml`, crash-window
  redelivery criterion). At-least-once from the broker is sufficient.
- No Kafka wire dependency outside our own services: the OTel collector chart has no kafka receiver/exporter; the
  `kafka` in `demos/otel-demo` is the upstream demo's own broker, unrelated.
- Deployment: compose (`redpanda:v26.3.1`, `--smp=1 --memory=512M`), Helm infra chart (single replica,
  `developer_mode: true`, creates only `telemetry.raw.v1`), single-container demo (`Dockerfile.demo`,
  `deploy/demo/supervision`, `auto_create_topics_enabled: true`), kind drills, `dependency-failure-test.sh`.
- Tests: Testcontainers `GenericImage` Redpanda fixtures plus `OBSERVABLE_TEST_KAFKA_BROKERS` reuse of the local stack
  (`libs/test-support/src/kafka.rs`).
- Spec: `spec/system.yaml` has 11 Kafka/Redpanda mentions, including criteria worded as "Kafka offsets" and three
  evidence provenances whose test names contain `redpanda`. ADR-009 says "e.g. Redpanda or Kafka"; ADR-010, ADR-025
  and `formal/tla/README.md` (`Commit` = Redpanda offset ack) name it.

Parity target is therefore **a single-node, at-least-once, keyed, consumer-group log with manual commits**, not a
replicated Kafka cluster. That lowers the bar Iggy has to clear on clustering.

## Apache Iggy status (as of 2026-12-08) **[F]**

| Area | State |
|---|---|
| Governance | ASF top-level project since 2026-08-19; >120 contributors during incubation; code donated by LaserData. No named production users on the graduation post. |
| Release | Server 0.10.0 (2026-11-09); Rust SDK `iggy` 0.12.0; Kafka gateway 0.2.0. Apache-2.0. |
| Protocols | Native binary over TCP and QUIC, WebSocket, HTTP REST. TLS. |
| Kafka compatibility | Separate gateway (0.10.0): 24 API keys, needs the bridge enabled; no transactions, no KIP-848 groups, no fetch sessions, SASL/PLAIN only. |
| Model | Streams → topics → partitions; consumer groups with server-side offsets; poll by offset/timestamp/next; idempotent producer (0.10.0); server-side dedup. |
| Commit | `CommitPolicy::Manual` (default in Rust high-level consumer), `Auto` (10k msgs or 5 s), `OnRead` (advances before processing). Poll auto-commit is not awaited/durable. |
| Durability | Per-topic `durability` and `consumer_offset_durability`, default `replicated` (no fsync barrier); `persisted` syncs `.log`/`.index` before ack. |
| Clustering | VSR in the standard binary since 0.9.0, opt-in, 3 nodes minimum for HA; per-topic replication factor (0.10.0). No production-readiness statement. Helm chart `replicaCount` must not exceed 1. |
| Retention | Time/size expiry; no key compaction. Tiered storage still RFC. No server-side compression. |
| Observability | Prometheus `/metrics` on server; OTel only in the connectors runtime. |
| Runtime | Thread-per-core, io_uring via compio; kernel ≥ 5.19; seccomp unconfined in documented Docker setup. |
| Limits | Rust consumer poll reply capped at 1 MiB; direct send ≤ 1000 msgs/request. Our 900 KB chunks fit **[I]**. |

## Gap analysis: what would change

| Area | Change | Effort |
|---|---|---|
| Producers (6 services) | Replace `FutureProducer` with Iggy producer; partition by message key (`Partitioning::messages_key` in the SDK source **[F, not re-verified on 0.12]**); await send for ack. | S |
| Durable consumers (stream-processor, storage-writer) | Consumer group with `CommitPolicy::Manual`, `commit(checkpoint)` after flush; map transient-error classification (`retryable_receive_error`) to Iggy errors incl. `OperationUncertain`. | M; this is the correctness-critical slice |
| Broadcast consumers (query-api hub, deployment registry) | Standalone consumer from latest / earliest offset; no group needed for the hub. | S |
| Readiness | Replace metadata fetch with `ping` / stream lookup. | S |
| Topic provisioning | Streams/topics must be created with `persisted` durability up front (create-only), in compose, Helm, demo supervisor; Iggy root credentials now mandatory. | S–M |
| Auth | New Iggy users/PATs per service (today Redpanda runs unauthenticated). Net security gain if done **[I]**. | S |
| Tests | New `GenericImage` fixtures (no testcontainers module for Iggy **[F]**), seccomp/ulimit options on containers; rename tests; re-run evidence. | M |
| Spec/docs | ADR-009 alternatives, ADR-010/025, `spec/system.yaml` criteria wording and 3 provenances, TLA mapping, AGENTS.md, ~70 docs/scripts/chart files. | M |
| Ops | kind drills, dependency-failure script, runbooks, capacity formula, Grafana/Prometheus scraping. | S–M |

Overall: roughly 4–6 PR slices; the code surface is small because every use goes through ~10 thin queue modules
**[I]**. Breaking changes are allowed, so no dual-write or data migration is needed.

## What is gained or lost

| Dimension | Iggy vs Redpanda |
|---|---|
| Build | Gain: no librdkafka C build or libcurl dev dependency **[F/I]**. |
| Memory / startup | Unknown. Plausibly lower than Redpanda's 512 MiB reservation **[A]**; must be measured. |
| Latency | Irrelevant at our load once `persisted` is set; storage-writer batching and ClickHouse dominate **[I]**. |
| Local CI | Possible faster container start **[A]**; seccomp-unconfined Testcontainers needed. |
| License | Gain: Apache-2.0 vs Redpanda Community License (no offering as a managed streaming service; 50-core limit) **[F]**. Matters only if Observable is offered as SaaS with the broker, or exceeds 50 cores. |
| Ecosystem | Not weighed: Kafka compatibility is not required. Remaining operational difference is tooling maturity (Iggy CLI/Web UI vs `rpk`), and ADR-010's mention of a Strimzi/Redpanda operator would need rewording. |
| HA path | Loss of a proven one: Redpanda Raft replication is mature; Iggy VSR is months old with no readiness statement and a single-replica Helm chart **[F]**. Today's Helm posture is single-replica anyway **[F]**. |
| Stability | Loss: pre-1.0 wipe-on-upgrade and protocol lockstep **[F]**. |

## Risks if adopted (by severity)

1. **High** – Acked data loss if any topic is created with default durability, or if poll auto-commit is used on the
   durable consumers. Mitigation: provisioning test asserting `persisted` on raw/normalized topics and offsets; forbid
   `OnRead`/`Auto` in those two consumers.
2. **High** – Upgrade churn: fresh data dir per minor until 1.0. Mitigation: pin, drain-before-upgrade runbook, disable
   Renovate automerge for Iggy.
3. **Medium** – io_uring/seccomp blocked or disallowed on target clusters and in Docker Desktop setups. Mitigation:
   verify on kind, Docker Desktop (WSL2) and the intended managed Kubernetes before committing.
4. **Medium** – `OperationUncertain` / unknown-outcome writes require idempotent producers or downstream dedup; we
   already dedup in ClickHouse, so mostly covered **[I]**.
5. **Low** – Bus factor/vendor concentration (LaserData) despite ASF governance **[I]**.

## Alternatives considered

| Option | Verdict |
|---|---|
| **Stay on Redpanda** (recommended now) | Mature, fits the Kafka-shaped code, fsyncs on `acks=all` unless write caching is enabled (write caching is opt-in, introduced in 24.1 **[F]**). Cost: 512 MiB, BSL-style community licence, C client build. |
| Iggy now | Rejected for the reasons above. |
| NATS JetStream, Apache Kafka, Pulsar | Excluded: garbage-collected runtimes (Go, JVM). |
| Fluvio (Rust) | Non-GC alternative not assessed here; maturity, durability defaults and Rust client fit would need the same primary-source check before it could enter a spike **[A]**. |
| Pure-Rust Kafka client on Redpanda (e.g. `rskafka`) | Would remove librdkafka without changing the broker, but `rskafka` has no consumer-group support **[A, verify]**; likely not a fit for stream-processor/storage-writer. |

## If you want to keep the option open

1. Optional, cheap and reversible: extract a small queue port (publish keyed, consume-group-with-manual-commit,
   broadcast-from-latest, ping) used by the ~10 queue modules. Only worth doing if a spike is planned.
2. Spike (local, no CI steps): run Iggy 0.10 with `persisted` topics in compose next to Redpanda; measure idle RSS,
   startup time, p99 ingest-to-ClickHouse latency at demo load, and `dependency-failure-test.sh` RPO behaviour.
   Decide adopt/reject on those numbers.
3. Re-evaluate at Iggy 1.0.

## Unrelated findings (not acted on)

- Helm infra chart creates only `telemetry.raw.v1`; compose does not create `alerting.state.v1`; other topics rely on broker auto-create or are missing **[F]**.
- `TELEMETRY_WATERMARKS_TOPIC` is not set in compose, `local-stack.sh` or Helm, so watermark push to read-only views is off in every shipped topology **[F]**.
- Topics are created with default partitions (1), so `docs/capacity-recovery.md` scale-out advice for
  stream-processor/storage-writer is not realisable as deployed **[I]**.
- `docs/resource-requirements.md` says default queue retention is 24h; no retention is configured on topic creation,
  so the broker default applies (Redpanda's documented default is 7 days **[A, not checked for 26.3]**).

## Sources

- Iggy README: <https://github.com/apache/iggy>
- Iggy 0.10.0 release: <https://iggy.apache.org/blogs/2026/11/09/release-0.10.0/>
- Iggy 0.9.0 release: <https://iggy.apache.org/blogs/2026/09/21/release-0.9.0/>
- TLP graduation: <https://iggy.apache.org/blogs/2026/08/24/apache-iggy-top-level-project-tlp-graduation/>
- Durability (server): <https://iggy.apache.org/docs/server/durability.md>
- Durability (cluster): <https://iggy.apache.org/docs/clustering/durability.md>
- Docker & Helm: <https://iggy.apache.org/docs/server/docker.md>
- Rust high-level SDK: <https://iggy.apache.org/docs/sdk/rust/high-level-sdk.md>
- Independent comparison (SoftwareMill, 2026-09-02): <https://softwaremill.com/apache-kafka-vs-apache-iggy-same-log-different-engine/>
- Redpanda licensing: <https://docs.redpanda.com/current/get-started/licensing/overview>
- Redpanda modes / write caching: <https://docs.redpanda.com/streaming/26.1/reference/rpk/rpk-redpanda/rpk-redpanda-mode.md>,
  <https://redpanda.com/blog/redpanda-24-1-general-availability-write-caching>
