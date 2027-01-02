# Capacity Assumptions and Recovery Procedures

## Capacity assumptions

Observable is designed to scale from single-node evaluation deployments to multi-node Kubernetes production topologies.
The following are capacity envelopes and sizing guidelines based on the default and production configurations.

### Ingestion

| Parameter | Default | Notes |
|-----------|---------|-------|
| Trace ingest rate limit | 100 req/s per tenant | Configurable via `TRACE_INGEST_RATE_LIMIT_PER_SECOND` |
| Log ingest rate limit | 100 req/s per tenant | Configurable via `LOG_INGEST_RATE_LIMIT_PER_SECOND` |
| Metric ingest rate limit | 100 req/s per tenant | Configurable via `METRIC_INGEST_RATE_LIMIT_PER_SECOND` |
| Metric series budget | 10,000 per tenant | Configurable via `METRIC_SERIES_BUDGET_PER_TENANT` |
| gRPC max message size | 4 MiB | Configurable via `INGEST_GRPC_MAX_MESSAGE_BYTES` |
| Prometheus Remote Write body limit | 5 MiB | Hardcoded; requests above this return 413 |

### Processing

| Parameter | Default | Notes |
|-----------|---------|-------|
| Stream-processor batch size | 500 envelopes | Configurable via `STREAM_PROCESSOR_BATCH_SIZE` |
| Batch flush interval | 200 ms | Configurable via `STREAM_PROCESSOR_BATCH_INTERVAL_MS` |
| Span metrics aggregation flush | 60 s | Hardcoded |
| Alert evaluation interval | 60 s | Configurable via `ALERT_EVAL_INTERVAL_SECONDS` |

### Storage

| Parameter | Notes |
|-----------|-------|
| ClickHouse connections | Each service opens one connection pool to ClickHouse |
| PostgreSQL max connections | 5 per service (default PgPoolOptions) |
| Apache Iggy topic retention | Helm defaults to one day and 64 MiB per new topic. Compose has unlimited retention. |
| ClickHouse retention | Governed by ClickHouse TTL settings |

## Kubernetes Production Sizing & Sizing Profiles

For Kubernetes environments, cluster resources should be dimensioned based on anticipated ingestion volume, query concurrency, and retention requirements. Three standardized deployment tiers are supported:

| Sizing Profile | Target Throughput | Daily Event Volume | Recommended Cluster Capacity | Target Workloads |
|----------------|-------------------|--------------------|------------------------------|------------------|
| **Evaluation / Dev** | 50–100 req/s | 5M–10M events/day | 1 node, 4 vCPU, 16 GiB RAM | Local kind clusters, development and staging validation |
| **Small Production** | 500 req/s sustained (1,000 req/s peak) | ~50M events/day | 3 nodes, 12 vCPU, 48 GiB RAM total | Small production clusters, single-region business services |
| **Medium Production** | 2,500 req/s sustained (5,000 req/s peak) | ~250M events/day | 5–6 nodes, 40–48 vCPU, 160–192 GiB RAM total | Multi-team production platforms, moderate service fleets |
| **Large Production** | 10,000 req/s sustained (20,000 req/s peak) | ~1B events/day | 10+ nodes, 64–128 vCPU, 256–512 GiB RAM total | High-volume microservice estates, enterprise observability |

### Workload Resource Allocation Matrix

The table below specifies recommended CPU/memory requests, limits, and replica counts for each component across sizing tiers. Resource definitions correspond to values in `charts/observable/values.production-example.yaml`.

| Component | Metric | Small Tier (500 req/s) | Medium Tier (2,500 req/s) | Large Tier (10,000 req/s) | Notes |
|-----------|--------|------------------------|---------------------------|--------------------------|-------|
| `observable-ingest` (`ingest-gateway`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 2<br>250m / 1000m<br>256Mi / 512Mi | 4<br>500m / 2000m<br>512Mi / 1Gi | 8–12<br>1000m / 4000m<br>1Gi / 2Gi | Stateless; horizontal autoscaling via HPA based on CPU/HTTP connection saturation. |
| `observable-process` (`stream-processor`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 1–2<br>500m / 1500m<br>512Mi / 1Gi | 3–4<br>1000m / 3000m<br>1Gi / 2Gi | 6–8<br>2000m / 4000m<br>2Gi / 4Gi | Replicas should not exceed the Apache Iggy partition count for `telemetry.raw.v1` (provisioned with 1 partition today; see `scripts/iggy-setup.sh`). |
| `observable-store-clickhouse` (`storage-writer`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 1–2<br>500m / 1500m<br>512Mi / 1Gi | 3–4<br>1000m / 3000m<br>1Gi / 2Gi | 6–8<br>2000m / 4000m<br>2Gi / 4Gi | Replicas bounded by `telemetry.normalized.v1` partition count. Performs batching to ClickHouse. |
| `observable-query` (`query-api`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 2<br>250m / 1000m<br>256Mi / 512Mi | 4<br>500m / 2000m<br>512Mi / 1Gi | 8<br>1000m / 4000m<br>1Gi / 2Gi | Scales horizontally with dashboard user concurrency and alerting evaluation load. |
| `observable-auth` (`auth-service`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 2<br>100m / 500m<br>128Mi / 256Mi | 3<br>250m / 1000m<br>256Mi / 512Mi | 4–6<br>500m / 1000m<br>512Mi / 1Gi | Lightweight token caching and session exchange. |
| `observable-control` (`admin-service`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 1<br>100m / 500m<br>128Mi / 256Mi | 2<br>100m / 500m<br>256Mi / 512Mi | 2<br>250m / 1000m<br>256Mi / 512Mi | Low traffic; administrative operations and member role synchronizations. |
| `observable-alerting` (`alert-evaluator`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 1<br>250m / 1000m<br>256Mi / 512Mi | 2<br>500m / 1500m<br>512Mi / 1Gi | 2<br>1000m / 2000m<br>1Gi / 2Gi | Periodic rule evaluation loop; scales with total rule count. |
| `observable-web` (`frontend`) | Replicas<br>CPU Req / Lim<br>Mem Req / Lim | 2<br>50m / 200m<br>64Mi / 128Mi | 2<br>100m / 200m<br>64Mi / 128Mi | 4<br>100m / 200m<br>128Mi / 256Mi | Static asset delivery and reverse-proxying. |

### Storage Dimensioning Formulas

#### 1. ClickHouse Columnar Storage

ClickHouse disk requirements depend on ingested volume, retention period, and columnar compression efficiency:

$$S_{\text{CH}} = E_{\text{daily}} \times B_{\text{avg}} \times C_{\text{ratio}} \times R_{\text{days}} \times (1 + M_{\text{headroom}})$$

Where:
- $E_{\text{daily}}$ = Total telemetry events (traces + logs) per day.
- $B_{\text{avg}}$ = Average raw event size:
  - Spans: ~800 bytes uncompressed
  - Logs: ~500 bytes uncompressed
- $C_{\text{ratio}}$ = Columnar compression ratio. Observable uses LZ4/ZSTD compression on MergeTree tables, yielding a compression ratio of $0.15\text{--}0.20$ (i.e., compressed data occupies 15% to 20% of raw size).
- $R_{\text{days}}$ = Retention window in days (default TTL: 30 days).
- $M_{\text{headroom}}$ = Free disk headroom reserved for background merges and mutations. Minimum recommended: $0.30$ (30% free space).

*Example Calculation (Small Tier, 50M events/day, 30-day retention):*
$$50{,}000{,}000 \times 650\text{ bytes} \times 0.18 \times 30 \times 1.30 \approx 228\text{ GB NVMe PVC}$$

#### 2. Apache Iggy Queue Buffer Storage

Helm applies retention to all seven topics on install, upgrade and rollback. Set defaults and overrides in `observable-infra` values:

```yaml
infraSetup:
  iggy:
    messageExpiry: 1day
    maxTopicSize: 64MiB
    segmentSize: 8MiB
    legacyMaxTopicSize: 1GiB
    topics:
      telemetry.raw.v1:
        messageExpiry: 8hours
        maxTopicSize: 128MiB
```

Iggy removes whole sealed segments asynchronously. A stalled consumer can lose unread data.
Committed offsets can pin segments. Active segments, writes between cleanup cycles, indexes and
broker metadata can exceed the size target. Monitor lag and free space, and pause producers
before the volume fills. Expiry and size settings provide no hard disk quota.

In the Iggy 0.10.0 Docker test (`bash tests/e2e/iggy-retention.sh`), a 45 MB burst with no consumer,
a 32 MiB target, two-second expiry and a one-second cleanup interval used 44,120 KiB before
cleanup and 8,864 KiB afterwards. A separate 4 MiB target with a one-day expiry retained
10.80 MB for at least 54 seconds with no consumer.

Before upgrading an old volume, inspect `segment_size` with `iggy topic get`. The original
1 GiB segments are immutable. Helm uses `legacyMaxTopicSize` for these topics, so allow at
least 7 GiB plus headroom for seven legacy topics. Expand the existing PVC before upgrade.
For smaller segments, stop ingest, drain all topics and follow the
[broker upgrade procedure](runbooks/iggy-upgrade.md). The hook never recreates existing topics.
Helm reapplies values over manual CLI updates. Compose leaves topics unlimited by default.

Size the queue for the required outage window and set each topic's retention target accordingly:

$$S_{\text{IGGY}} = T_{\text{retention\_hours}} \times \text{Throughput}_{\text{peak\_bytes\_sec}} \times 3600 \times N_{\text{topics}} \times R_{\text{factor}}$$

Where:
- $T_{\text{retention\_hours}}$ = Planned absorption window (minimum 6–8 hours recommended to survive extended downstream maintenance without ingest backpressure). Set expiry at least this high.
- $\text{Throughput}_{\text{peak\_bytes\_sec}}$ = Peak uncompressed ingest rate.
- $N_{\text{topics}}$ = Number of active stream topics (`telemetry.raw.v1` and `telemetry.normalized.v1` = 2).
- $R_{\text{factor}}$ = Replication factor. Always 1 today: Iggy clustering has no production-readiness statement yet (ADR-050), so the Helm chart and this formula assume a single-node broker regardless of tier.

*Example Calculation (Small Tier, 1,000 req/s peak, 8 hours buffer, single broker):*
$$8 \times (1{,}000 \times 650) \times 3600 \times 2 \times 1 \approx 37.4\text{ GB PVC}$$ (Allocated: 50 GiB).

#### 3. PostgreSQL Database Sizing

PostgreSQL stores tenant configurations, API keys, service definitions, dashboard configurations, alert rules, and audit logs. Sizing guidelines:
- Evaluation: 1 GiB PVC
- Small Tier: 10–20 GiB PVC (replicated via CloudNativePG)
- Medium Tier: 50 GiB PVC
- Large Tier: 100 GiB PVC with automatic volume expansion.

## Service Recovery SLAs & Bounded Degradation Envelopes

The following recovery envelopes govern disaster recovery drills and production incident responses:

| Dependency Failure | Architectural Behavior | Client / User Impact | Target RTO | Target RPO | Automated Verification |
|-------------------|------------------------|----------------------|------------|------------|------------------------|
| **Apache Iggy Outage** | Fail-closed | Ingest returns HTTP 503. Clients retry with exponential backoff. No silent data drop. | < 2 minutes | 0 (all acknowledged records durable; `telemetry.raw.v1`/`telemetry.normalized.v1` are provisioned `persisted`, ADR-050) | `scripts/kind-test.sh --with-drills` (Drill 1) |
| **ClickHouse Outage** | Bounded degradation / queue buffering | Queries return HTTP 500/503. Iggy buffers until space runs out. | < 5 minutes | Unread segments can expire or be evicted during the outage. | `scripts/kind-test.sh --with-drills` (Drill 2) |
| **PostgreSQL Outage** | Fail-closed | Ingest rejected (HTTP 401/500, cannot validate keys). Admin and query services fail health checks. Services automatically reconnect upon restore. | < 3 minutes | 0 (ACID persistent metadata) | `scripts/kind-test.sh --with-drills` (Drill 3) |
| **Platform Service Crash** | Pod restart / failover | Traffic rerouted to healthy replicas via Kubernetes Service endpoints. Zero-downtime rolling restart. | < 30 seconds | 0 | `scripts/kind-test.sh` (Rollout & Rollback) |

## Latency expectations

Observable 0.1 does not define formal SLAs. The following are design-intent
targets for a single-node evaluation deployment:

| Operation | Target | Notes |
|-----------|--------|-------|
| Ingest request (HTTP, no queue backpressure) | < 50 ms p99 | Measured gateway-side |
| Ingest request (gRPC, no queue backpressure) | < 50 ms p99 | Measured gateway-side |
| Queue-to-storage write latency | < 5 s p99 | Depends on batch size and ClickHouse load |
| Simple trace query | < 2 s p99 | Single-tenant, recent data |
| Alert evaluation cycle | < 30 s | Depends on number of active rules |

These are not guarantees. Actual performance depends on hardware, data volume,
and query complexity.

## Recovery procedures

For step-by-step incident response procedures, see the [Operational Runbooks](runbooks/README.md), [Kubernetes Failure Drills Runbook](runbooks/kubernetes-failure-drills.md), and [Platform Alerting Runbooks](platform-alerting.md).

### Apache Iggy unavailability

**Symptom:** ingest-gateway returns 503 for new telemetry. stream-processor
stops consuming.

**Recovery:**
1. Restore the Apache Iggy broker.
2. Verify the stream and topics exist and are online (`iggy topic get observable telemetry.raw.v1`).
3. stream-processor will resume consuming from its last committed offset.
4. ingest-gateway will resume enqueuing immediately.

**Data impact:** Telemetry received during the outage is rejected (fail-closed).
No data is silently dropped or buffered.

### ClickHouse unavailability

**Symptom:** storage-writer health checks fail. Queries return errors. Data
remains queued in Apache Iggy.

**Recovery:**
1. Restore ClickHouse.
2. storage-writer will resume writing from the Apache Iggy queue.
3. Check consumer offsets against retained messages and identify gaps after recovery.

**Data impact:** Unread messages removed by age or size cannot be replayed.

### PostgreSQL unavailability

**Symptom:** API key validation fails, so ingestion is rejected. Admin, auth,
and query services fail health checks.

**Recovery:**
1. Restore PostgreSQL.
2. All services reconnect via their connection pools automatically.

**Data impact:** Ingestion is rejected during the outage (API keys cannot be
validated). No data corruption.

### Zitadel unavailability

**Symptom:** Browser login fails. API-key ingestion continues working.

**Recovery:**
1. Restore Zitadel.
2. Browser login resumes. Existing sessions remain valid if cookies have not
   expired.

### OpenFGA unavailability

**Symptom:** Admin member-role mutations fail.

**Recovery:**
1. Restore OpenFGA.
2. Admin operations resume. Other operations are unaffected.

### Single service crash

**Symptom:** The crashed service's functionality is unavailable.

**Recovery:**
1. Restart the crashed service (Docker Compose restart policy or Kubernetes
   pod restart).
2. The service re-registers with its dependencies on startup.

**Data impact:** Depends on the service. Ingest-gateway crash means ingestion
is unavailable. Stream-processor crash means queued data accumulates in
Apache Iggy until restart.

## Backpressure behavior

- **Ingest gateway:** Per-tenant rate limiters reject excess requests with 429 and `Retry-After: 1`.
  Per-tenant metric series budgets support observation mode (logging warnings when thresholds are met)
  and enforcement mode (`METRIC_CARDINALITY_ENFORCE=true`), rejecting over-budget submissions with
  HTTP 429 (`cardinality_budget_exceeded`), `Retry-After: 60`, and incrementing
  `ingest_gateway_rejections_total{reason="cardinality_budget_exceeded"}`.
  Validated envelopes are published to `telemetry.raw.v1`.
- **Apache Iggy queue:** Provides durable buffering for `telemetry.raw.v1` and
  `telemetry.normalized.v1` within the configured replay window.
- **Stream processor:** Consumes from `telemetry.raw.v1`, normalizes batches, and
  publishes to `telemetry.normalized.v1`. If storage-writer or ClickHouse is slow or
  experiencing an outage, stream processing continues publishing while the broker accepts writes.
- **Storage writer:** Consumes from `telemetry.normalized.v1` and executes idempotent batch
  writes to ClickHouse. If ClickHouse write latency increases or ClickHouse becomes transiently
  unavailable, storage-writer withholds consumer offset commits and retries with backpressure,
  ensuring at-least-once delivery with deduplication upon recovery.

## Monitoring

All 7 services expose `/health` and `/readyz` endpoints. All services expose
`/metrics` in Prometheus text format for scraping. Services also emit OTLP
traces and logs to themselves via the in-band self-observability path (see
[deployment.md](deployment.md)).

Key metrics to monitor:

| Metric | Service | What it indicates |
|--------|---------|-------------------|
| `ingest_gateway_requests_total` | ingest-gateway | Ingest traffic volume |
| `ingest_gateway_rejections_total` | ingest-gateway | Rate limit or validation failures |
| `stream_processor_batches_processed_total` | stream-processor | Processing throughput |
| `alert_evaluator_evaluations_total` | alert-evaluator | Alert cycle health |
| `*_http_requests_total` | all services | Per-service request volume |
| `*_http_request_duration_seconds` | all services | Per-service latency |
