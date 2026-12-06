# Observable

A full-stack, self-hosted observability platform built on OpenTelemetry — traces, logs,
metrics, alerting, dashboards, and natural-language querying, in one product.

- **Native telemetry ingestion** — the ingest gateway accepts OTLP over gRPC and HTTP plus
  Prometheus Remote Write. Gauge, Sum, and Histogram metric types are fully supported;
  ExponentialHistogram and Summary are modeled but not yet ingested (see
  [docs/signal-support.md](docs/signal-support.md)).
- **Unified query experience** — traces, logs, and metrics are correlated through shared
  identities (tenant, service, environment, trace/span IDs) and explorable from one frontend,
  including a natural-language query layer and a Monaco-based multi-signal query workbench.
- **Alerting and SLOs** — threshold, composite, and burn-rate alert rules with a webhook
  notification channel.
- **Multi-tenant by design** — tenant/environment scoping, policy-backed authorization ([ADR-008](spec/adr/ADR-008-authorization-model.md), [ADR-041](spec/adr/ADR-041-purpose-bound-authorization.md)), and
  Zitadel-backed identity out of the box.
- **Rust data plane, React frontend** — see [spec/02-architecture.md](spec/02-architecture.md)
  for the full architecture and [spec/adr/README.md](spec/adr/README.md) for the decision log.

**[Try the browser-only playground](https://ktjn.github.io/observable/)** — the real production UI
running entirely client-side against synthetic demo data (no backend, no signup). See
[docs/archive/superpowers/plans/2026-08-21-github-pages-wasm-playground.md](docs/archive/superpowers/plans/2026-08-21-github-pages-wasm-playground.md)
for how it works.

The `2.0` line is now merged into `main`, aligning Observable with the observability
business specification v2.7.3 (`spec/business/`, merged into [spec/system.yaml](spec/system.yaml)).
[ROADMAP.md](ROADMAP.md) records the completed phase sequence (`102/102` P0, `208/208` P1, and
`41/41` P2 requirements verified); the plan, decisions, and gap analysis are in
[docs/plans/business-spec-adoption.md](docs/plans/business-spec-adoption.md).

> Observable `0.1.0` was the initial evaluation baseline; storage schemas, APIs, Helm values,
> and upgrade procedures follow the `2.0` contracts on `main`.

Business specification provenance and the 0.7.0 metamodel baseline are documented in [the 2.6 alignment plan](docs/archive/plans/spec-alignment-v2.6.md) and [ROADMAP.md](ROADMAP.md). Run `bash scripts/spec-gate.sh` after specification changes.

## Architecture

The platform architecture is specified in [spec/system.yaml](spec/system.yaml) and governed by the [system-spec](system-spec/) toolkit. It defines component layers, capability contracts, and state ownership:

```mermaid
graph LR
  subgraph s_observable_platform["observable-platform v0.1.0 (specified)"]
    subgraph l_experience["experience"]
      subgraph g_experience_operational_experience["operational-experience"]
        c_observable_web["observable-web v0.1.0<br>specified"]
      end
    end
    subgraph l_application["application"]
      subgraph g_application_ingestion["ingestion"]
        c_observable_ingest["observable-ingest v0.1.0<br>verified"]
      end
      subgraph g_application_investigation["investigation"]
        c_observable_query["observable-query v0.1.0<br>specified"]
      end
    end
    subgraph l_domain["domain"]
      subgraph g_domain_incident_response["incident-response"]
        c_observable_alerting["observable-alerting v0.1.0<br>specified"]
        d_alert_rule[("alert-rule<br>alerting<br>internal")]
        d_service_objective[("service-objective<br>alerting<br>internal")]
        d_slo_definition[("slo-definition<br>alerting<br>internal")]
        d_incident_record[("incident-record<br>alerting<br>confidential")]
      end
      subgraph g_domain_service_assessment["service-assessment"]
        c_observable_health["observable-health v0.1.0<br>specified"]
        d_health_assessment[("health-assessment<br>health<br>confidential")]
      end
      subgraph g_domain_service_model["service-model"]
        c_observable_catalog["observable-catalog v0.1.0<br>specified"]
        d_business_service[("business-service<br>catalog<br>internal")]
        d_critical_journey[("critical-journey<br>catalog<br>internal")]
        d_coverage_record[("coverage-record<br>catalog<br>internal")]
        d_provider_record[("provider-record<br>catalog<br>internal")]
      end
      subgraph g_domain_service_control["service-control"]
        c_observable_control["observable-control v0.1.0<br>specified"]
        d_tenant_config[("tenant-config<br>control<br>internal")]
        d_dashboard_model[("dashboard-model<br>control<br>internal")]
        d_deployment_marker[("deployment-marker<br>control<br>internal")]
        d_query_audit_entry[("query-audit-entry<br>control<br>internal")]
      end
      subgraph g_domain_processing["processing"]
        c_observable_process["observable-process v0.1.0<br>specified"]
      end
    end
    subgraph l_infrastructure["infrastructure"]
      subgraph g_infrastructure_identity["identity"]
        c_observable_auth["observable-auth v0.1.0<br>specified"]
        d_api_key_credential[("api-key-credential<br>auth<br>restricted")]
        d_user_session[("user-session<br>auth<br>restricted")]
        d_health_worker_credential[("health-worker-credential<br>auth<br>restricted")]
      end
      subgraph g_infrastructure_telemetry_storage["telemetry-storage"]
        c_observable_store_clickhouse["observable-store-clickhouse v0.1.0<br>verified"]
        d_span_row[("span-row<br>observable<br>confidential")]
        d_log_row[("log-row<br>observable<br>confidential")]
        d_metric_point[("metric-point<br>observable<br>internal")]
      end
    end
  end
  c_observable_web -->|validate-credential| c_observable_auth
  c_observable_web -->|manage-control-plane| c_observable_control
  c_observable_web -->|query-telemetry| c_observable_query
  c_observable_web -->|evaluate-alerts| c_observable_alerting
  c_observable_web -->|manage-service-catalog| c_observable_catalog
  c_observable_web -->|govern-observability-assets| c_observable_catalog
  c_observable_web -->|manage-providers| c_observable_catalog
  c_observable_ingest -->|validate-credential| c_observable_auth
  c_observable_ingest -->|normalize-telemetry| c_observable_process
  c_observable_ingest -->|publish-deployment-markers| c_observable_control
  c_observable_query -->|validate-credential| c_observable_auth
  c_observable_query -->|manage-control-plane| c_observable_control
  c_observable_query -->|evaluate-alerts| c_observable_alerting
  c_observable_query -->|store-telemetry| c_observable_store_clickhouse
  c_observable_query -->|manage-service-catalog| c_observable_catalog
  c_observable_query -->|assess-service-health| c_observable_health
  c_observable_query -->|manage-reliability-objectives| c_observable_alerting
  c_observable_control -->|validate-credential| c_observable_auth
  c_observable_control -->|store-telemetry| c_observable_store_clickhouse
  c_observable_control -.->|owns| d_tenant_config
  c_observable_control -.->|owns| d_dashboard_model
  c_observable_control -.->|owns| d_deployment_marker
  c_observable_control -.->|owns| d_query_audit_entry
  c_observable_alerting -->|validate-credential| c_observable_auth
  c_observable_alerting -->|store-telemetry| c_observable_store_clickhouse
  c_observable_alerting -->|govern-observability-assets| c_observable_catalog
  c_observable_alerting -->|manage-service-catalog| c_observable_catalog
  c_observable_alerting -->|manage-control-plane| c_observable_control
  c_observable_alerting -.->|owns| d_alert_rule
  c_observable_alerting -.->|owns| d_slo_definition
  c_observable_alerting -.->|owns| d_incident_record
  c_observable_alerting -.->|owns| d_service_objective
  c_observable_catalog -->|validate-credential| c_observable_auth
  c_observable_catalog -->|decide-access| c_observable_auth
  c_observable_catalog -->|lookup-principals| c_observable_auth
  c_observable_catalog -->|store-telemetry| c_observable_store_clickhouse
  c_observable_catalog -->|manage-control-plane| c_observable_control
  c_observable_catalog -.->|owns| d_business_service
  c_observable_catalog -.->|owns| d_critical_journey
  c_observable_catalog -.->|owns| d_coverage_record
  c_observable_catalog -.->|owns| d_provider_record
  c_observable_health -->|validate-credential| c_observable_auth
  c_observable_health -->|decide-access| c_observable_auth
  c_observable_health -->|manage-service-catalog| c_observable_catalog
  c_observable_health -->|store-telemetry| c_observable_store_clickhouse
  c_observable_health -->|manage-control-plane| c_observable_control
  c_observable_health -.->|owns| d_health_assessment
  c_observable_process -->|store-telemetry| c_observable_store_clickhouse
  c_observable_auth -.->|owns| d_api_key_credential
  c_observable_auth -.->|owns| d_user_session
  c_observable_auth -.->|owns| d_health_worker_credential
  c_observable_store_clickhouse -.->|owns| d_span_row
  c_observable_store_clickhouse -.->|owns| d_log_row
  c_observable_store_clickhouse -.->|owns| d_metric_point
  d_metric_point -.->|derived_from| d_span_row
  d_dashboard_model -.->|derived_from| d_tenant_config
  d_query_audit_entry -.->|derived_from| d_tenant_config
  d_alert_rule -.->|derived_from| d_tenant_config
  d_slo_definition -.->|derived_from| d_metric_point
  d_incident_record -.->|derived_from| d_alert_rule
  d_incident_record -.->|derived_from| d_span_row
  classDef draft fill:#eee,stroke:#999,color:#333
  classDef specified fill:#cce5ff,stroke:#36c
  classDef verified fill:#d5f5d5,stroke:#393
  classDef deprecated fill:#fdd,stroke:#c33,stroke-dasharray:4
  classDef logical stroke-dasharray:4
  style l_experience stroke-dasharray:6 4
  style l_application stroke-dasharray:6 4
  style l_domain stroke-dasharray:6 4
  style l_infrastructure stroke-dasharray:6 4
  class c_observable_web,c_observable_query,c_observable_control,c_observable_alerting,c_observable_catalog,c_observable_health,c_observable_process,c_observable_auth specified
  class c_observable_ingest,c_observable_store_clickhouse verified
```

## Documentation

The full specification is located in the [spec/](spec/) directory, indexed in
[spec/README.md](spec/README.md). See [docs/signal-support.md](docs/signal-support.md) for
the signal-support matrix and known limitations. For operating an evaluation deployment, see the
[single-container demo guide](docs/demo.md), [evaluation guide](docs/evaluation-guide.md), [deployment guide](docs/deployment.md),
[resource requirements](docs/resource-requirements.md), and [API stability policy](docs/api-stability.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow, and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations. Report security issues per
[SECURITY.md](SECURITY.md), not as public issues.

This project is licensed under the [MIT License](LICENSE).

## AI Agent Instructions

Mandatory instructions for any AI agent interacting with this repository can be found in [AGENTS.md](AGENTS.md).
(The legacy [AGENT.md](AGENT.md), [GEMINI.md](GEMINI.md), and [CLAUDE.md](CLAUDE.md) files are now pointers to the canonical instructions).

## Development

### Quick start

**Fastest way to try Observable (single-container demo):**

```bash
make demo-build
make demo
```

Then open **http://localhost:8080** (`observable-demo-credentials` prints the generated login). See [docs/demo.md](docs/demo.md) for ports, volumes, and `DEMO_*` options.

**Multi-container development & verification stack (Docker Compose):**

Use Docker Compose when hacking on individual Rust/React services (`make dev`), running infrastructure only for host-side `cargo run` (`make dev-infra`), or running per-service verification suites (`smoke-test`, chaos, backpressure, pinned distribution). First run compiles all images locally (~3–10 min); see [resource requirements](docs/resource-requirements.md).

```bash
# Recommended: build images then start (required on first run or after pulling new code)
make dev
# Equivalent:
docker compose up -d --build

# Start only infrastructure dependencies (Postgres, ClickHouse, Redpanda, Zitadel + setup)
make dev-infra

# Start only (if images are already built from a previous run)
docker compose up -d

# Force a full rebuild from scratch
docker compose up -d --build --no-cache
```

A `Makefile` wraps the most common commands:

```bash
make demo-build     # build the single-container evaluation demo image (Dockerfile.demo)
make demo           # run the single-container demo on 127.0.0.1:{8080,4317,4318}
make dev            # remove setup containers, then docker compose up -d --build
make dev-infra      # start Compose infra dependencies only (for host-side cargo run)
make dev-down       # docker compose down
make db-migrate     # re-run postgres/clickhouse setup to apply any new migrations
make reset-volumes  # wipe all persistent volumes and start fresh
make doctor         # inspect prerequisites, container health, and service endpoints
make smoke-test     # run end-to-end smoke tests
make lint           # cargo fmt/clippy + npm lint
make test           # cargo test + frontend typecheck
```

> **After pulling new code that adds migrations**, run `make db-migrate` to apply them
> without a full restart.

When the stack is ready, open the frontend and sign in with the development account:

| Field    | Value                        |
| -------- | ---------------------------- |
| URL      | http://localhost:5173        |
| Username | `admin@observable.localhost` |
| Password | `Dev@Admin1234!`             |

These credentials are for the local Docker Compose environment only. Override the development
password with `OBSERVABLE_DEV_ADMIN_PASSWORD` when needed.

### Service URLs

| Service                           | URL                   |
| --------------------------------- | --------------------- |
| **Frontend**                      | http://localhost:5173 |
| **Ingest gateway** (HTTP/OTLP)    | http://localhost:4318 |
| **Ingest gateway** (gRPC/OTLP)    | grpc://localhost:4317 |
| **Ingest gateway** (platform API) | http://localhost:4321 |
| **Query API**                     | http://localhost:8090 |
| **Auth service**                  | http://localhost:4319 |
| **Admin service**                 | http://localhost:4324 |
| **Alert evaluator**               | http://localhost:4322 |
| **Storage writer**                | http://localhost:4320 |
| **Stream processor**              | http://localhost:4323 |
| **Zitadel** (identity provider)   | http://localhost:8082 |
| **ClickHouse** (HTTP)             | http://localhost:8123 |
| **Redpanda** (Kafka-compatible)   | localhost:9092        |

### Stopping and resetting

> **⚠️ Port conflict with the kind testbench cluster**
> The kind testbench (`bash scripts/testbench.sh`) binds host port **8080** for the
> Observable frontend ingress, which overlaps with `make demo` (`:8080`) but not Docker
> Compose's frontend (`:5173`). If a stale kind cluster is running it may also hold other
> ports, so stop it before starting either stack:
>
> ```bash
> kind delete cluster --name observable-test
> ```

```bash
# Stop all containers (keeps volumes)
docker compose down

# Stop and delete all data volumes (full reset)
docker compose down -v
# or
make reset-volumes
```

### Smoke tests

```bash
docker compose up smoke-test --abort-on-container-exit
# or
make smoke-test
```

### Kubernetes testbench (kind)

For end-to-end testing with real OTel traffic and the Observable frontend, use the kind testbench.

**First run — start the cluster once and keep it alive:**

```bash
# Builds images, deploys everything, keeps cluster after Ctrl+C
bash scripts/testbench.sh --keep-cluster
```

URLs once ready:

- Observable frontend: http://localhost:8080/
- Testbench shop: http://localhost:3000/

**Subsequent changes — hot-reload a single service in seconds:**

```bash
# Rebuild and redeploy only what changed
bash scripts/dev-reload.sh --service query-api
bash scripts/dev-reload.sh --service frontend
bash scripts/dev-reload.sh --service testbench-api

# Also run unit tests after reload
bash scripts/dev-reload.sh --service query-api --run-tests
```

The cluster keeps running between reloads. Docker layer caching makes rebuilds fast
(typically 5–30 s for Rust services, <10 s for Node.js testbench images).

Valid `--service` values: `query-api`, `stream-processor`, `ingest-gateway`,
`storage-writer`, `auth-service`, `alert-evaluator`, `backend` (all Rust),
`frontend`, `testbench-api`, `testbench-frontend`, `testbench-worker`,
`testbench-loadgen`, `testbench` (all testbench), `all` (default).

**Tear down when done:**

```bash
kind delete cluster --name observable-test
```

See [spec/10-process.md](spec/10-process.md) for the official development process and engineering standards.

## Demos

The `demos/` directory contains example applications that showcase Observable in action.

| Demo                          | Description                                                                                                                                                    | Status                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| [otel-demo](demos/otel-demo/) | The [OpenTelemetry Demo](https://github.com/open-telemetry/opentelemetry-demo) microservices app, reconfigured to route through the Observable ingest gateway. | Canonical onboarding demo |

The **otel-demo** is the recommended starting point for evaluating Observable with realistic
multi-service traffic.
