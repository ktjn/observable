# ADR-050: Apache Iggy as the Queue/Stream Backbone

**Date:** 2026-12-08  
**Status:** Accepted  
**Authors:** Claude (for Tommy)  
**Deciders:** Tommy  
**Superseded by:**  
**Review date:** Stage 2 implementation  

This ADR supersedes the technology choice in [ADR-009](ADR-009-queue-stream-backbone.md). ADR-009's
architectural decision (a durable, at-least-once queue between ingest and storage, idempotent storage writes) stays.

## Context

ADR-009 named Redpanda/Kafka as the backbone. Requirements set on 2026-12-08:

- **R1** Kafka wire compatibility is not required. Only Observable's own services talk to the broker.
- **R2** No garbage-collected broker runtime (excludes Apache Kafka, Pulsar, NATS JetStream).
- **R3** OSI-approved permissive licence, compatible with shipping the broker alongside MIT-licensed Observable.
  Redpanda's core is BSL 1.1 with a "Streaming or Queuing Service" use restriction, and from 26.3 a cluster on more than
  50 cores without a licence counts as using an enterprise feature, after which Redpanda refuses feature-release
  upgrades. It fails R3.

Evaluation and sources: [docs/plans/iggy-queue-evaluation.md](../../docs/plans/iggy-queue-evaluation.md).

What Observable needs from the broker (current Redpanda usage): keyed partitioning by tenant, consumer groups with
manual offset commit after downstream success (stream-processor, storage-writer), broadcast consumers from the latest
offset (query-api SSE hub), auto-committed cache consumers (deployment registry), single-node deployment, at-least-once
delivery with storage-side deduplication. Not used: transactions, compaction, Kafka Connect, schema registry.

## Decision

Replace Redpanda with **Apache Iggy** (Apache-2.0, Rust, ASF top-level project), using its native binary protocol
through the `iggy` Rust SDK behind a small internal queue port, subject to these binding policies:

1. **Durability.** `telemetry.raw.v1` and `telemetry.normalized.v1` are created with `durability=persisted` and
   `consumer_offset_durability=persisted`. Both options are create-only, so topic provisioning owns them and a test
   asserts them. Event topics (markers, transitions, alerting state, watermarks) may use the default `replicated`.
   Durable consumers use `CommitPolicy::Manual` only; `Auto` and `OnRead` are forbidden there.
2. **Upgrades (until Iggy 1.0).** Server image and `iggy` crate are pinned and upgraded together; Renovate groups them
   and never automerges. Upgrade procedure: stop ingest, drain consumers to zero lag, wipe the data directory, recreate
   topics, upgrade, restart. The queue holds only in-flight data, so no migration is needed.
3. **Container security.** Iggy requires io_uring. Ship `iggy-seccomp.json` (Docker's default profile plus only
   `io_uring_setup`, `io_uring_enter`, `io_uring_register`) instead of `seccomp:unconfined`. A runtime that blocks
   io_uring cannot run the queue; that is a documented platform requirement (Linux ≥ 5.19).
4. **Authentication.** The broker runs with root credentials from a secret and per-service users; it is never
   unauthenticated (Redpanda currently is).
5. **Topology.** Single node, as today. Iggy VSR clustering is out of scope until it has a production-readiness
   statement; revisit HA in a later ADR.
6. **Single-container demo (`Dockerfile.demo`).** The single-container demo runs Apache Iggy (same single broker
   across Docker Compose, Helm, and `Dockerfile.demo`; no separate queue implementation). Running the demo container on
   standard Linux Docker requires `--security-opt seccomp=<deploy/iggy/iggy-seccomp.json>` (or
   `--security-opt seccomp=unconfined`), documented in demo runbooks and passed by `scripts/demo-smoke.sh`.

7. **Helm retention.** Apply finite message expiry and maximum size to each managed topic on install and upgrade.
   Keep existing segment size and durability. New topics use 8 MiB segments and a 64 MiB limit. Existing 1 GiB
   segments require at least a 1 GiB limit and additional volume capacity. The default expiry is one day.
   Sealed segments can expire before consumers read them. Stop producers and drain consumers before lowering limits.

**Stage 1 verification (2026-12-08):** Verified `apache/iggy:0.10.0` under `iggy-seccomp.json` (no `memlock` ulimit, no
`SYS_NICE`) on Docker Desktop (WSL2 kernel `6.18.58.1`: `697 ms` startup, `67.97 MiB` idle RAM / `0.67%` CPU at 1 shard,
`200/200` `persisted` vs `0/200` `replicated` messages kept across `SIGKILL`) and `kind` (`Localhost` profile
`profiles/iggy-seccomp.json` mounted via `extraMounts` reaches `Ready`; `RuntimeDefault` fails with `EPERM`), plus
`iggy` 0.12.0 binary TCP SDK checks (keyed partitioning, `CommitPolicy::Manual` + `consumer_offset_durability=persisted`
across `SIGKILL`, and standalone broadcast-from-latest `p95=1.40 ms`). See
[docs/plans/iggy-queue-evaluation.md](../../docs/plans/iggy-queue-evaluation.md).

## Consequences

**Easier:**
- Licence: every shipped topology (compose, Helm, single-container demo) is permissively licensed.
- Build: `rdkafka` with `cmake-build` (librdkafka compiled from C, libcurl dev headers) is removed for a pure-Rust client.
- Security: broker authentication becomes the default.

**Harder:**
- Pre-1.0 upgrades are drain-and-wipe and lockstep with the client crate.
- Container hosts must allow io_uring via a custom seccomp profile; Kubernetes `Localhost` seccomp requires installing
  `iggy-seccomp.json` on kubelet nodes (`/var/lib/kubelet/seccomp/profiles/iggy-seccomp.json`, via `extraMounts` in
  `kind`), and some hardened managed platforms may forbid `io_uring` altogether.
- Single-container `Dockerfile.demo` requires callers/scripts to pass `--security-opt seccomp=...` (or `unconfined`)
  for `io_uring` because container images cannot embed their own seccomp profile.
- Less mature ecosystem and tooling than Kafka; no Kafka tools work against the queue.
- Queue HA has no proven path yet.

**Constrained:**
- Kafka-protocol integrations (customer Kafka sources/sinks, Kafka UIs) are closed unless Iggy's Kafka gateway matures.
- Topic durability cannot be changed after creation; changing it means recreating the topic.

## Alternatives Considered

### Option A: Stay on Redpanda
Technically lowest risk and already integrated. Rejected: fails R3.

### Option B: Fluvio
Rust and Apache-2.0, meets R1-R3. Rejected: governance in transition after InfinyOn (repository moved to
`fluvio-community`), weaker maintenance signal than an ASF project with releases in Sep and Nov 2026.

### Option C: Apache Kafka, Pulsar, NATS JetStream
Rejected: R2 (JVM, Go).

### Option D: Durable queue tables in PostgreSQL
Meets R1-R3 with no new dependency, but moves telemetry write volume into the metadata database that ADR-002/ADR-009
keep separate. Fallback only if Iggy cannot run under io_uring constraints on target platforms.

## Related

- [ADR-009: Queue/Stream Backbone](ADR-009-queue-stream-backbone.md) (technology choice superseded)
- [ADR-010: Deployment Model](ADR-010-deployment-model.md) (operator reference needs updating)
- [ADR-025: Testcontainers](ADR-025-testcontainers-integration-tests.md) ("Redpanda/Kafka-compatible brokers" wording)
- `formal/tla/README.md` (`Commit` maps to consumer offset store)
- [docs/plans/iggy-queue-evaluation.md](../../docs/plans/iggy-queue-evaluation.md) (evaluation, staged plan)
