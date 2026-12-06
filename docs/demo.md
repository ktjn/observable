# Single-Container Demo Distribution

Run the full Observable stack (all 9 backend services, React frontend, PostgreSQL 19, ClickHouse 26.11, Redpanda v26.3.1, and Zitadel v4.21.0) inside a single local evaluation container.

> [!NOTE]
> This distribution is for local evaluation and demo runs only. Production deployments use the Kubernetes Helm charts (`charts/observable/`) and local development uses `docker-compose.yml`.

## Prerequisites

- Docker with BuildKit (`linux/amd64` container support; works on Linux and Windows/macOS Docker Desktop Linux-container mode)
- Recommended container resources: **4 vCPU, 8 GiB RAM, 20 GiB free disk**
- For building from source: `gh` CLI authenticated (or `GH_PKG_TOKEN` exported) with `read:packages` scope for `@ktjn/designed-*` npm packages

## Build & Run

```bash
bash scripts/demo-build.sh observable:demo-local

docker run --rm --name observable-demo \
  -p 127.0.0.1:8080:8080 \
  -p 127.0.0.1:4317:4317 \
  -p 127.0.0.1:4318:4318 \
  -v observable-demo-data:/data \
  observable:demo-local
```

Wait for health readiness (`healthy` status or `curl -sf http://localhost:8080/demo-healthz`), then open **http://localhost:8080**.

## Retrieve Generated Credentials

All passwords, session secrets, Zitadel credentials, and API keys are generated uniquely on first volume start and stored with `0600` permissions inside `/data/secrets/`. Retrieve them via:

```bash
docker exec observable-demo observable-demo-credentials
```

## Published Ports & Endpoints

Only loopback ports should be published:

- `127.0.0.1:8080` — Web UI, same-origin API (`/v1/*`), SSE (`/v1/views/stream`), OIDC/Zitadel routes (`/oauth/*`, `/oidc/*`, `/.well-known/*`, `/ui/*`), and demo health (`/demo-healthz`)
- `127.0.0.1:4317` — OTLP gRPC ingestion
- `127.0.0.1:4318` — OTLP HTTP/JSON ingestion

PostgreSQL, ClickHouse, Redpanda, and the supervisor status endpoint bind exclusively to `127.0.0.1` inside the container, and only `8080`, `4317`, and `4318` are exposed/published.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DEMO_PUBLIC_URL` | `http://localhost:8080` | Canonical loopback browser origin (`http`/`https`, host `localhost` or `127.0.0.1` only) |
| `DEMO_SEED` | `true` | Seed deterministic correlated traces, logs, metrics, SLOs, catalog entries, and a demo dashboard on first start |
| `DEMO_LIVE_TRAFFIC` | `false` | Emit bounded synthetic OTLP traffic (~3 signals every 5s) into `dev-tenant` |
| `DEMO_ADMIN_PASSWORD_FILE` | unset | Path to a file containing an explicit admin password (>= 12 chars); preferred over `DEMO_ADMIN_PASSWORD` |
| `DEMO_ADMIN_PASSWORD` | generated | Optional explicit admin password override (>= 12 chars) |
| `DEMO_LOG_LEVEL` | `info` | Service log level (`error`, `warn`, `info`, `debug`) |
| `LLM_API_KEY` | unset | Optional OpenAI-compatible API key for NLQ features |

## Persistence, Upgrade & Reset

- Mounting `-v observable-demo-data:/data` preserves PostgreSQL, ClickHouse, Redpanda, Zitadel state, and generated secrets across `docker stop` / `docker rm` / recreate.
- An exclusive lock (`/data/.demo.lock`) rejects concurrent containers mounting the same volume.
- Volume format compatibility is tracked via `/data/.format-version`; incompatible versions fail fast without mutating data.
- To reset all demo state cleanly:

```bash
docker stop observable-demo
docker volume rm observable-demo-data
```

## Limitations & Licensing

- **Offline / NLQ / Webhooks**: Runs fully offline with no runtime internet access. NLQ features report unconfigured/unavailable unless `LLM_API_KEY` is supplied. Outbound alert webhooks have no default destination.
- **Redpanda Community License (RCL)**: `redpandadata/redpanda:v26.3.1` is governed by the RCL (notices preserved at `/usr/share/licenses/redpanda`), which restricts bundling into third-party distributed products without a commercial agreement. Public GHCR auto-publishing is disabled; build locally via `scripts/demo-build.sh` or manually via `.github/workflows/build-demo.yml` (`workflow_dispatch`).

## Verification & Troubleshooting

```bash
python -m unittest tests/demo/test_supervisor.py -v
bash scripts/demo-smoke.sh observable:demo-local
bash scripts/demo-perf.sh observable:demo-local
```

Inspect readiness and startup logs:

```bash
curl -s http://localhost:8080/demo-healthz | jq
docker logs --tail=100 observable-demo
```
