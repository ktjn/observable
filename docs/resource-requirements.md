# Resource Requirements

Minimum resources for an Observable 0.1 evaluation deployment.

## Evaluation (Docker Compose)

> For the single-container demo distribution (`Dockerfile.demo`, ~600 MiB idle RAM), see [docs/demo.md](demo.md). For a Raspberry Pi 5 host (`DEMO_PROFILE=pi`, 2.5 GiB / 2 CPU container cap), see [docs/raspberry-pi.md](raspberry-pi.md).

The multi-container evaluation topology runs all services on a single host.

| Resource | Minimum | Recommended |
|----------|---------|-------------|
| CPU | 4 cores | 8 cores |
| Memory | 8 GB | 16 GB |
| Disk | 20 GB | 50 GB |
| Docker | 20.10+ | Latest stable |

### Expected idle resource use

With no active ingestion, the platform consumes approximately:

| Component | CPU | Memory |
|-----------|-----|--------|
| ClickHouse | <100m | ~300 MB |
| PostgreSQL | <50m | ~100 MB |
| Apache Iggy | <100m | ~70 MB |
| Zitadel | <50m | ~150 MB |
| Platform services (9) | <100m total | ~100 MB each (~900 MB total) |
| Frontend (nginx) | <10m | ~30 MB |
| **Total idle** | **~500m** | **~1.52 GB** |

> **Apache Iggy sizing (ADR-050 Stage 1 spike, Docker Desktop/WSL2):** Under `iggy-seccomp.json`, `apache/iggy:0.10.0` measured `67.97 MiB` idle RAM (`0.67%` CPU, `697 ms` startup) at `IGGY_SHARDS=1` — the setting used by Compose and the Helm chart — and `190.3 MiB` (`2.49%` CPU, `717 ms` startup) at the default 8 shards. For comparison, the Redpanda broker it replaced (ADR-050) measured `147.4 MiB` (`0.17%` CPU, `2102 ms` healthy) at `--smp=1 --memory=512M`. See [docs/plans/iggy-queue-evaluation.md](plans/iggy-queue-evaluation.md).

## Kubernetes (Helm)

The Helm chart sets resource requests and limits for each service.
See `charts/observable/values.yaml` for defaults and
`charts/observable/values.production-example.yaml` for a production baseline.

### Per-service defaults

| Service | CPU request | Memory request | CPU limit | Memory limit |
|---------|------------|----------------|-----------|-------------|
| auth-service | 100m | 128Mi | 500m | 256Mi |
| admin-service | 100m | 128Mi | 500m | 256Mi |
| ingest-gateway | 200m | 256Mi | 1000m | 512Mi |
| stream-processor | 100m | 128Mi | 500m | 256Mi |
| storage-writer | 200m | 256Mi | 1000m | 512Mi |
| query-api | 200m | 256Mi | 1000m | 512Mi |
| alert-evaluator | 100m | 128Mi | 500m | 256Mi |
| frontend | 50m | 64Mi | 200m | 128Mi |

Total default requests: **1050m CPU, 1.2 GiB memory** (platform services only,
excluding infrastructure).

### Scaling considerations

- **ingest-gateway** is the primary scaling target. Scale horizontally based on
  ingestion throughput.
- **storage-writer** may need scaling if ClickHouse write latency increases
  under load.
- **query-api** scales with concurrent query load.
- **alert-evaluator** is single-instance by design (uses a polling timer, not
  distributed locking). Running multiple replicas causes duplicate evaluations.
- **stream-processor** can run multiple replicas if the Apache Iggy topic has
  multiple partitions (topics are provisioned with a single partition today;
  see `scripts/iggy-setup.sh` and `charts/observable-infra/templates/iggy-setup.yaml`).

## Disk

| Component | Growth driver | Retention |
|-----------|--------------|-----------|
| ClickHouse | Span, log, and metric volume | [Deployment-wide TTLs](retention-deletion.md) of 14 days for spans, span events and metric points, 60 days for logs. The span worker accepts `TRACE_HOT_RETENTION_DAYS` (3–14, default 14). Metric series metadata has no TTL. |
| PostgreSQL | Tenant config, API keys, dashboards, alerts | Grows slowly; typically <1 GB |
| Apache Iggy | In-flight telemetry queue | Helm defaults to one day and 64 MiB per new topic. Allow for [cleanup lag and legacy segments](capacity-recovery.md#2-apache-iggy-queue-buffer-storage). Compose defaults to unlimited. |

Plan ClickHouse disk based on expected ingestion rate. As a rough guide:
~1000 spans/sec sustained produces approximately 1-2 GB/day of compressed
ClickHouse data (varies with span attribute count and cardinality).
