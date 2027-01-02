# Deployment Guide

Observable ships as a set of container images plus external infrastructure
(ClickHouse, PostgreSQL, Apache Iggy, Zitadel). Two supported topologies
are documented below.

## Services

| Service | Default Port | Protocol | Description |
|---------|-------------|----------|-------------|
| **ingest-gateway** | 4317 (gRPC), 4318 (HTTP), 4321 (platform) | OTLP gRPC/HTTP, Prometheus Remote Write | Receives telemetry, authenticates API keys via auth-service, enqueues to Apache Iggy `telemetry.raw.v1` |
| **stream-processor** | 4323 (platform) | Internal | Consumes `telemetry.raw.v1`, normalizes/enriches, and publishes to `telemetry.normalized.v1` |
| **storage-writer** | 4320 (platform) | Internal consumer | Consumes `telemetry.normalized.v1`, writes idempotent batches to ClickHouse |
| **query-api** | 8090 | HTTP/JSON | Read-path API for traces, logs, metrics, correlation, and NLQ |
| **auth-service** | 4319 | HTTP/JSON | OIDC login, session management, API-key validation |
| **admin-service** | 4324 | HTTP/JSON | Member management, token CRUD, dashboards, markers, change events |
| **alert-evaluator** | 4322 (platform) | HTTP/JSON + internal | Alert-rule, SLO, notification, and incident APIs; evaluates against ClickHouse, fires webhooks |
| **frontend** | 80 | HTTP | React SPA served by nginx |

### Infrastructure dependencies

| Component | Purpose | Required |
|-----------|---------|----------|
| **ClickHouse** | Span, log, and metric storage | Yes |
| **PostgreSQL** | Component-owned schemas (`auth`, `control`, `alerting`) for tenant config, credentials, dashboards, alerts, SLOs | Yes |
| **Apache Iggy** | Durable streaming backbone for raw (`telemetry.raw.v1`) and normalized (`telemetry.normalized.v1`) telemetry | Yes |
| **Zitadel** | OIDC identity provider | Yes (browser auth) |

The auth service evaluates `POST /internal/authz/decide` against PostgreSQL tables in the `auth` schema. Compose and Helm require no separate policy server.

### Upgrading the infrastructure chart

Remove the obsolete `openfga` block from override files. Use a clean chart checkout
or rebuild the package from source. The chart excludes cached OpenFGA archives
and unpacked subcharts. Before upgrading, check the release for custom consumers
of the old in-memory policy server. A Helm upgrade removes its release-managed
resources and discards any in-memory tuples. Verify permitted and denied requests
with the [authorization runbook](runbooks/auth-identity-failure.md#scenario-b-authorization-check-failures).

## Trust boundaries

```
Internet / Clients
    |
    v
+-----------------+
| ingest-gateway  |  <-- API-key authenticated
+-----------------+
    |
    v (Apache Iggy: telemetry.raw.v1)
+-----------------+
| stream-processor|  <-- Internal only
+-----------------+
    |
    v (Apache Iggy: telemetry.normalized.v1)
+-----------------+
| storage-writer  |  <-- Internal consumer
+-----------------+
    |
    v
+-----------------+
| ClickHouse      |
+-----------------+

Browser
    |
    v
+-----------------+
| frontend (SPA)  |
+-----------------+
    |
    v (HTTP)
+-----------------+     +-----------------+
| query-api       |<--->| auth-service    |  <-- Session/cookie authenticated
+-----------------+     +-----------------+
| admin-service   |          |
+-----------------+          v
                     +-----------------+
                     | Zitadel (OIDC)  |
                     +-----------------+
```

**Internal services** (storage-writer, stream-processor, alert-evaluator) have no
authentication on their HTTP endpoints. They must not be exposed outside the
cluster or Compose network.

**Ingestion** is API-key authenticated. Keys are validated against auth-service
on every request.

**Browser-facing APIs** (query-api, admin-service) require a session cookie
obtained through the OIDC login flow. The `require_tenant` middleware validates
the session by calling auth-service.

## TLS

Observable 0.1 does not terminate TLS internally. All inter-service
communication is plaintext HTTP/gRPC within the trusted network boundary.

For production deployments, terminate TLS at a reverse proxy or ingress
controller in front of ingest-gateway (ports 4317/4318) and frontend (port 80).
Internal services should remain on a private network segment.

ClickHouse and PostgreSQL connections are plaintext by default. Configure TLS at
the infrastructure level if the database runs on a separate network segment.

## Environment variables

Every service validates its required configuration at startup using
`domain::config::require_env()`. When `OBSERVABLE_ENV` is not set to `"dev"`,
missing required variables cause the service to exit immediately with an
actionable error message.

Set `OBSERVABLE_ENV=dev` only for local development. The Docker Compose file
sets this automatically. Helm deployments should set `identity.env` to an empty
string or omit it for non-development environments.

### Required variables (all services)

| Variable | Services | Description |
|----------|----------|-------------|
| `DATABASE_URL` | auth, admin, alert-evaluator | PostgreSQL connection string (fallback for `AUTH_DATABASE_URL`, `CONTROL_DATABASE_URL`, `ALERTING_DATABASE_URL`) |
| `CLICKHOUSE_URL` | query-api, admin, storage-writer, alert-evaluator | ClickHouse HTTP endpoint |
| `CLICKHOUSE_USER` | query-api, admin, storage-writer, alert-evaluator | ClickHouse username |
| `AUTH_SERVICE_URL` | query-api, admin, ingest-gateway, alert-evaluator | Internal URL of auth-service |
| `ADMIN_SERVICE_URL` | query-api | Internal URL of admin-service (deployment enrichment/correlation) |
| `CATALOG_URL` | alert-evaluator | Internal URL of catalog-service; alert rules and SLOs are synced to its asset registry. Unset turns the sync off |
| `CATALOG_SYNC_INTERVAL_SECONDS` | alert-evaluator | Asset registry sync interval (default `60`) |
| `CATALOG_ASSET_PULL_INTERVAL_SECONDS` | catalog-service | Interval for pulling control's dashboards into the asset registry (default `60`) |
| `ALERT_EVALUATOR_URL` | query-api | Internal URL of alert-evaluator (alerting enrichment/correlation) |
| `INTERNAL_SERVICE_TOKEN` | query-api, admin, alert-evaluator | Shared secret for `/internal/*` service-to-service calls |
| `QUEUE_URL` | ingest-gateway, stream-processor, storage-writer, query-api, admin-service, health-service, alert-evaluator | Apache Iggy connection URL (`iggy://user:pass@host:port`), one per service with scoped credentials |
| `IGGY_STREAM` | same services as `QUEUE_URL` | Apache Iggy stream name (default `observable`) |
| `INGEST_TOPIC` | ingest-gateway, stream-processor | Apache Iggy topic for raw telemetry (`telemetry.raw.v1`) |
| `NORMALIZED_TOPIC` | stream-processor, storage-writer | Apache Iggy topic for normalized telemetry (`telemetry.normalized.v1`) |
| `SESSION_SECRET` | auth-service | Session-signing secret (fail-closed if missing) |
| `ZITADEL_ISSUER` | auth-service | Browser-reachable Zitadel URL |
| `ZITADEL_API_BASE` | auth-service | In-cluster Zitadel URL for server-side calls |
| `ZITADEL_CLIENT_ID` | auth-service | OIDC client ID |
| `ZITADEL_REDIRECT_URI` | auth-service | OIDC callback URL |

### Optional variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CLICKHOUSE_PASSWORD` | `""` | ClickHouse password |
| `OBSERVABLE_ENV` | (none) | Set to `dev` for development defaults |
| `LLM_API_KEY` | (none) | OpenAI-compatible API key for NLQ |
| `QUERY_API_PORT` | `8090` | Query API listen port |
| `*_PORT` variables | See services table | Override default listen ports |
| `ALERT_EVAL_INTERVAL_SECONDS` | `60` | Alert evaluation polling interval |

## Docker Compose (evaluation)

The default `docker compose up -d --build` starts the core platform without demo
applications. This is the supported evaluation topology.

```bash
# Core platform only (evaluation)
docker compose up -d --build

# Include the OpenTelemetry Demo for realistic traffic
docker compose -f docker-compose.yml -f docker-compose.demos.yml up -d --build

# Run smoke tests
docker compose --profile verification run --rm smoke-test
```

The evaluation topology includes:
- All 7 platform services (auth, admin, query-api, ingest-gateway, stream-processor, storage-writer, alert-evaluator)
- Frontend
- ClickHouse, PostgreSQL, Apache Iggy, Zitadel
- Migration and bootstrap init containers

## Helm (Kubernetes)

See `charts/observable/values.yaml` for the full configuration reference.

```bash
helm install observable ./charts/observable \
  -f values.production.yaml
```

For production, override at minimum:
- `identity.env` — set to `""` (empty) or remove to disable dev defaults
- `identity.existingSecret` (or `identity.sessionSecret`) — unique random session secret
- `postgres.existingSecret` (or `postgres.url`) — production PostgreSQL connection string
- `clickhouse.existingSecret` (or `clickhouse.password`) — production ClickHouse password
- `internalServiceTokenSecret` (or `internalServiceToken`) — shared service token for `/internal/*` routes
- `queue.existingSecret` (or per-service `services.<name>.queueExistingSecret`) — production Apache Iggy credentials
- `identity.issuer`, `identity.apiBase`, `identity.clientId` — Zitadel/OIDC configuration

### Secret Hardening & Scoped Database Credentials

For least-privilege deployments, you can inject credentials via existing Kubernetes Secrets using `valueFrom.secretKeyRef` rather than putting plaintext secrets in Helm values:
- **ClickHouse:** `clickhouse.existingSecret` and `clickhouse.existingSecretKey`.
- **Global PostgreSQL:** `postgres.existingSecret` and `postgres.existingSecretKey`.
- **Scoped Database Credentials:**
  - `services.authService.existingSecret` (injects `AUTH_DATABASE_URL`).
  - `services.adminService.existingSecret` (injects `CONTROL_DATABASE_URL`).
  - `services.alertEvaluator.existingSecret` (injects `ALERTING_DATABASE_URL`).
- **Internal Service Token:** `internalServiceTokenSecret` and `internalServiceTokenSecretKey`.
- **Self-Observability Bearer Token:** `selfObservability.existingSecret` and `selfObservability.existingSecretKey`.
- **Session Signing Secret:** `identity.existingSecret` and `identity.existingSecretKey`.

See `charts/observable/values.production-example.yaml` for a complete example.
