#!/usr/bin/env bash
# scripts/run-otel-demo.sh
#
# Starts the Observable dev stack plus the vendored OpenTelemetry Demo
# (demos/otel-demo), which sends real traces, logs and metrics into
# Observable via its OTel Collector -> ingest-gateway (see
# demos/otel-demo/otelcol-config.yml). Telemetry lands under the
# pre-seeded "otel-demo" tenant (migrations 034, 084).
#
# Usage:
#   bash scripts/run-otel-demo.sh [--down] [--no-build]
#
# Options:
#   --down      Stop and remove both the demo and main dev stack containers.
#   --no-build  Skip "--build" (use existing images; faster on repeat runs).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.demos.yml)
BUILD_FLAG="--build"
ACTION="up"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --down)
      ACTION="down"
      shift
      ;;
    --no-build)
      BUILD_FLAG=""
      shift
      ;;
    -h|--help)
      sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "FAIL: unknown argument '$1'" >&2
      exit 1
      ;;
  esac
done

for cmd in docker curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "FAIL: required command '$cmd' not found" >&2
    exit 1
  fi
done

if [[ "$ACTION" == "down" ]]; then
  docker compose "${COMPOSE_FILES[@]}" down
  exit 0
fi

# The frontend image build needs GitHub Packages read access for the
# @ktjn/designed-* npm packages (same convention as scripts/demo-build.sh).
if [[ -n "$BUILD_FLAG" && -z "${GH_PKG_TOKEN:-}" ]]; then
  if command -v gh >/dev/null 2>&1; then
    GH_PKG_TOKEN="$(gh auth token 2>/dev/null || true)"
    export GH_PKG_TOKEN
  fi
  if [[ -z "${GH_PKG_TOKEN:-}" ]]; then
    echo "FAIL: GH_PKG_TOKEN is not set and 'gh auth token' returned empty." >&2
    echo "      Frontend build requires GitHub Packages read access for @ktjn/designed-* packages." >&2
    echo "      Authenticate with 'gh auth login --scopes read:packages', export GH_PKG_TOKEN, or pass --no-build if images are already built." >&2
    exit 1
  fi
fi

# One-shot setup containers must be re-run, not reused, on every start.
docker compose rm -sf postgres-setup clickhouse-setup

# shellcheck disable=SC2086
docker compose "${COMPOSE_FILES[@]}" up -d $BUILD_FLAG

echo "Waiting for ingest-gateway (OTLP receiver) to become healthy..."
for _ in $(seq 1 60); do
  if curl -sf http://localhost:4318/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
if ! curl -sf http://localhost:4318/health >/dev/null 2>&1; then
  echo "FAIL: ingest-gateway did not become healthy in time; run 'docker compose ps' and 'docker compose logs ingest-gateway' to diagnose" >&2
  exit 1
fi

cat <<'SUMMARY'

Observable + OpenTelemetry Demo are running.

  Observable UI:        http://localhost:5173
    Username:            admin@observable.localhost
    Password:            Dev@Admin1234!
    Tenant:               otel-demo (switch tenants in the UI; services and
                           incoming telemetry are pre-seeded under this tenant)

  OpenTelemetry Demo storefront:  http://localhost:8080
  OpenTelemetry Demo load generator (Locust UI): http://localhost:8080/loadgen/

  OTLP endpoints (for reference; the demo already sends to these):
    gRPC:  localhost:4317
    HTTP:  localhost:4318

Traffic starts flowing immediately (the demo's load generator autostarts).
Give it a minute, then open the Observable UI and switch to the "otel-demo"
tenant to see traces, logs and metrics arrive.

Stop everything with:
  bash scripts/run-otel-demo.sh --down
SUMMARY
