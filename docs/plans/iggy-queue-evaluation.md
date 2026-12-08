# Evaluation: Apache Iggy as a replacement for Redpanda

**Date:** 2026-12-08
**Status:** Stage 1 complete; [ADR-050](../../spec/adr/ADR-050-iggy-queue-backbone.md) Accepted (2026-12-08); ready for Stage 2
**Scope:** queue/stream backbone of ADR-009 (`telemetry.raw.v1`, `telemetry.normalized.v1` and the event topics)

Requirements given by Tommy (2026-12-08):

- **R1** Kafka wire compatibility is **not** required. Nothing outside our own services speaks Kafka to the broker, so
  the only Kafka coupling is our own `rdkafka` code, which a replacement rewrites anyway.
- **R2** The broker must not run on a garbage-collected runtime. Redpanda (C++/Seastar) and Iggy (Rust) satisfy this;
  Apache Kafka, Pulsar (JVM) and NATS JetStream (Go) are excluded **[F]**.
- **R3** The Redpanda licence is unacceptable. Licensing is a first-class criterion: the broker must be under an
  OSI-approved permissive licence compatible with shipping it alongside MIT-licensed Observable.

Labels: **[F]** fact verified in this repository or a primary source, **[A]** assumption, **[I]** inference.

## Recommendation

With R3, Redpanda is disqualified and **Apache Iggy is the only candidate that meets R1-R3 with an active, governed
project** (see [Licensing](#licensing) and [Alternatives](#alternatives-considered)). Recommendation: **adopt Iggy,
staged and gated** (see [Staged plan](#staged-adoption-plan)), not as a one-shot swap. The earlier objections do not
go away; they become adoption requirements:

| Earlier objection | Status under R3 | Adoption requirement |
|---|---|---|
| Default `replicated` durability acks before fsync; can break RPO 0 **[F]** | Stands; fully mitigable | Create raw/normalized topics with `durability=persisted` and `consumer_offset_durability=persisted` (create-only), enforced by a provisioning check and an integration test. Event topics may stay `replicated`. |
| Pre-1.0: fresh data dir and lockstep client/server per minor **[F]** | Stands; manageable because the queue holds only in-flight data | Pin server image and `iggy` crate together; Renovate groups them and never automerges; upgrade runbook = stop ingest, drain consumers to lag 0, wipe, recreate topics, upgrade, restart. |
| io_uring needs kernel ≥ 5.19 and `seccomp:unconfined` in documented Docker setup **[F]** | Stands; the main residual risk | Ship a custom seccomp profile allowing only the io_uring syscalls instead of `unconfined`; verify on Docker Desktop (WSL2), kind, and the target managed Kubernetes before switching defaults. If a target blocks io_uring, that target cannot run Iggy. |
| Benefits unmeasured **[F]** | No longer decisive (licence decides), but sizing still needed | Measure in Stage 1; update `docs/resource-requirements.md` with real numbers. |

What R3 does **not** change: Iggy clustering has no production-readiness statement and its Helm chart is
single-replica **[F]**. Today's Redpanda deployment is also single-replica **[F]**, so this is parity, not a regression,
but HA for the queue stays out of scope until Iggy clustering matures.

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

## Licensing

| Broker | Licence | Effect on Observable (MIT) |
|---|---|---|
| Redpanda core | Business Source License 1.1, Licensor Redpanda Data; Additional Use Grant: "you may not use the Licensed Work for a Streaming or Queuing Service"; each release converts to Apache-2.0 four years after release **[F]** | Not OSI open source. Every shipped topology (compose, Helm, `Dockerfile.demo` which copies the Redpanda binaries into our image) bundles a source-available component, so the distribution as a whole is not permissively licensed **[I]**. |
| Redpanda enterprise features | Redpanda Community Edition / Enterprise terms; 30-day trial licence on every new cluster; after expiry enterprise features are disabled or restricted and "Redpanda refuses upgrades to new feature releases until you add a valid license" **[F]** | We use no enterprise features today **[F]**. But from 26.3 "a cluster without a valid license that runs more than 50 cores counts as using an enterprise feature", counted across the operator's whole organisation **[F]**. A large self-hosted Observable user would hit a licence gate in the queue tier **[I]**. |
| Apache Iggy | Apache-2.0, ASF top-level project **[F]** | No restriction; redistribution needs only NOTICE/licence files. |
| Fluvio | Apache-2.0 **[F]** | Licence fine; see maturity in Alternatives. |

The "Streaming or Queuing Service" clause targets offering the broker itself to third parties; an observability product
that uses it internally is probably outside it **[A, not legal advice]**. The 50-core gate and non-OSI status apply
regardless, which is enough to fail R3.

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
| Producers (6 services) | Replace `FutureProducer` with Iggy producer; partition by message key (`Partitioning::messages_key` / `messages_key_str` verified on `iggy` 0.12.0 **[F]**); await send for ack. | S |
| Durable consumers (stream-processor, storage-writer) | Consumer group with `CommitPolicy::Manual`, `commit(checkpoint)` after flush; map transient-error classification (`retryable_receive_error`) to Iggy errors incl. `OperationUncertain`. | M; this is the correctness-critical slice |
| Broadcast consumers (query-api hub, deployment registry) | Standalone consumer from latest / earliest offset; no group needed for the hub. | S |
| Readiness | Replace metadata fetch with `ping` / stream lookup. | S |
| Topic provisioning | Streams/topics must be created with `persisted` durability up front (`TopicCreateOptions` in `iggy` 0.12.0 supports `durability` and `consumer_offset_durability` over binary TCP **[F]**), in compose and Helm; Iggy root credentials now mandatory. `Dockerfile.demo` uses a zero-flag adapter behind the Stage 2 queue port instead of Iggy. | S–M |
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
| Memory / startup | At 1 shard (`IGGY_SHARDS=1`): `67.97 MiB` idle RAM (`0.67%` CPU) and `697 ms` startup vs Redpanda `--smp=1 --memory=512M` (`147.4 MiB` RAM, `0.17%` CPU, `2102 ms` startup). Default 8 shards: `190.3 MiB` RAM (`2.49%` CPU), `717 ms` startup **[F]**. |
| Latency | Irrelevant at our load once `persisted` is set; storage-writer batching and ClickHouse dominate **[I]**. |
| Local CI | Possible faster container start **[A]**; seccomp-unconfined Testcontainers needed. |
| License | Decisive gain (R3): Apache-2.0 vs BSL 1.1 core plus enterprise licence gating (50-core rule from 26.3). See [Licensing](#licensing). |
| Ecosystem | Not weighed: Kafka compatibility is not required. Remaining operational difference is tooling maturity (Iggy CLI/Web UI vs `rpk`), and ADR-010's mention of a Strimzi/Redpanda operator would need rewording. |
| HA path | Loss of a proven one: Redpanda Raft replication is mature; Iggy VSR is months old with no readiness statement and a single-replica Helm chart **[F]**. Today's Helm posture is single-replica anyway **[F]**. |
| Stability | Loss: pre-1.0 wipe-on-upgrade and protocol lockstep **[F]**. |

## Risks if adopted (by severity, before mitigation)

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

## Stage 1 spike status

Harness: `scripts/spike/iggy/run.sh` (bash, curl, docker; results to `.local-ci/iggy-spike-results.md`), plus throwaway `kind` and Rust `iggy` 0.12.0 SDK checks.

| Environment / Check | Result |
|---|---|
| Cloud container (Docker 29.9.3, kernel 6.18) | Default seccomp blocks `io_uring_setup` (`EPERM`); `iggy-seccomp.json` permits `io_uring` without `memlock` or extra capabilities **[F]**. |
| Docker Desktop (Docker 29.10.1, WSL2 kernel 6.18.58.1): seccomp | Default seccomp panics (`EPERM`); `iggy-seccomp.json` starts cleanly with no `--ulimit memlock` and no `SYS_NICE` **[F]**. |
| Docker Desktop: startup & idle RAM/CPU (60s idle) | Iggy `IGGY_SHARDS=1`: `697 ms` to `/ping`, `67.97 MiB` RAM, `0.67%` CPU; default 8 shards: `717 ms`, `190.3 MiB` RAM, `2.49%` CPU; Redpanda `--smp=1 --memory=512M`: `2102 ms` healthy, `147.4 MiB` RAM, `0.17%` CPU **[F]**. |
| Docker Desktop: RPO under `SIGKILL` (200 sends) | `persisted` (`durability=persisted`, `consumer_offset_durability=persisted`): `200/200` kept after `SIGKILL + restart` (RPO 0 for process crash); default `replicated`: `0/200` kept **[F]**. |
| `kind` (`kindest/node:v1.37.0`) | `RuntimeDefault` pod crashes (`io_uring` `EPERM`); `Localhost` (`profiles/iggy-seccomp.json` via `extraMounts`, no `SYS_NICE`/no `memlock`) reaches `Ready` in ~2s **[F]**. |
| Rust `iggy` 0.12.0 binary TCP SDK (`IGGY_SHARDS=1`) | Binary `create_topic` natively sets `durability=persisted` and `consumer_offset_durability=persisted`; `Partitioning::messages_key_str` deterministically partitions keys; `CommitPolicy::Manual` + `persisted` offsets across `SIGKILL` yielded 0 redeliveries of 10 committed messages and 10/10 uncommitted resumed; standalone broadcast (`PollOptions::wait(5s)`, `PollingStrategy::offset(messages_count)`) skipped 5 pre-existing messages and delivered 20/20 events at `p50=0.90 ms`, `p95=1.40 ms`, `max=1.46 ms` (ADR-046 budget `<= 2000 ms`) **[F]**. |

## Alternatives considered

| Option | R1-R3 | Verdict |
|---|---|---|
| **Apache Iggy** | Meets all | Recommended, staged. |
| Stay on Redpanda | Fails R3 | Rejected by requirement. Technically the lowest-risk option. |
| Fluvio (Rust, Apache-2.0) | Meets all | Not recommended: repository moved to `fluvio-community` after InfinyOn with a stated "transitioning" build/release process; last push seen 2025-12-16 in an aggregator snapshot **[F, snapshot date unknown]**. Maintenance continuity is the risk; Iggy has ASF governance and active releases (0.9 Sep, 0.10 Nov 2026) **[F]**. |
| Apache Kafka, Pulsar, NATS JetStream | Fail R2 | Excluded. |
| No broker: durable queue in PostgreSQL (e.g. `SKIP LOCKED` tables) | Meets all | Fallback only. Licence-clean and already deployed, but moves telemetry write volume into the metadata database that ADR-009 deliberately kept out; needs its own capacity proof **[I]**. Consider only if Iggy fails Stage 1 on io_uring/seccomp. |
| Pure-Rust Kafka client on Redpanda | Fails R3 | Irrelevant once Redpanda is excluded. |

## Staged adoption plan

Each stage is a PR slice; breaking changes are allowed, so no dual-write or data migration. No CI steps are added;
verification runs through `scripts/local-ci.sh` and local scripts.

| Stage | Content | Exit gate |
|---|---|---|
| 0. Decision | ADR-050 superseding ADR-009's technology choice: R1-R3, durability, upgrade, seccomp, auth, and `Dockerfile.demo` zero-flag adapter policies. `spec/system.yaml` wording ("Kafka offsets" → "consumer offsets"), ADR-010/025 and AGENTS.md change in Stage 2 together with the code, so spec and implementation never disagree. | Done: ADR-050 Accepted (2026-12-08). |
| 1. Spike (local verification) | Fixed `scripts/spike/iggy/run.sh` (`IGGY_HTTP_ADDRESS=0.0.0.0:3000`, `IGGY_SHARDS=1`); verified seccomp, startup, idle RAM/CPU, SIGKILL RPO on Docker Desktop (WSL2) and `kind`; verified `iggy` 0.12.0 binary TCP SDK manual commit, offset RPO, keyed partitioning, and broadcast latency. | Done: all Stage 1 checks passed (results recorded above). |
| 2. Queue port + adapters | Small internal queue port (keyed publish, group consume with manual commit, broadcast-from-latest, ping) in a shared lib; Iggy implementation (`iggy` 0.12.0) plus a zero-flag adapter (e.g., PostgreSQL or embedded) for `Dockerfile.demo`; Testcontainers `GenericImage` fixture with seccomp profile; replace `test-support/kafka.rs`. Remove `rdkafka`. | All queue integration tests (10 files) pass on Iggy, incl. offset-gap, redelivery and tenant-preservation tests mapped in `formal/tla/README.md`, and zero-flag adapter contract tests pass. |
| 3. Topologies | compose (`IGGY_SHARDS=1` or tuned), `local-stack.sh`, Helm infra chart (StatefulSet with `Localhost` seccomp profile installed on nodes / `extraMounts` in `kind`, topic provisioning with `persisted`, root credentials via Secret, per-service users), `Dockerfile.demo` zero-flag queue wiring, `dependency-failure-test.sh`, `demo-smoke.sh`. | `local-ci.sh` full lane green; `kind` drills pass; demo image boots without extra `--security-opt` flags. |
| 4. Docs, evidence and cleanup | Runbooks, capacity formulas, resource numbers from Stage 1, renamed evidence provenances, Renovate grouping rule, upgrade runbook. Remove all Redpanda references. | Spec gate passes; no Redpanda/rdkafka references outside archive. |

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
- Redpanda BSL text: <https://github.com/redpanda-data/redpanda/blob/dev/licenses/bsl.md>
- Redpanda Community/Enterprise licence text (ScanCode copy): <https://scancode-licensedb.aboutcode.org/redpanda-community-la.html>
- Fluvio repository metadata: <https://awesome.ecosyste.ms/projects/github.com%2Ffluvio-community%2Ffluvio>
- Redpanda modes / write caching: <https://docs.redpanda.com/streaming/26.1/reference/rpk/rpk-redpanda/rpk-redpanda-mode.md>,
  <https://redpanda.com/blog/redpanda-24-1-general-availability-write-caching>
