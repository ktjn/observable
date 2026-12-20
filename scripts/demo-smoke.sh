#!/usr/bin/env bash
set -euo pipefail

docker() {
  MSYS_NO_PATHCONV=1 command docker "$@"
}

IMAGE="${1:-observable:demo-local}"
REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# Apache Iggy's io_uring runtime is blocked by Docker's default seccomp
# profile (ADR-050); every container that boots the full supervisor needs
# this profile instead of seccomp:unconfined.
IGGY_SECCOMP_PROFILE="$(cd "$REPO_ROOT" && pwd -W 2>/dev/null || pwd)/deploy/iggy/iggy-seccomp.json"
SECCOMP_ARGS=(--security-opt "seccomp=$IGGY_SECCOMP_PROFILE")

for cmd in docker curl jq python3; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "FAIL: required command '$cmd' not found" >&2
    exit 1
  fi
done

SUFFIX="$$-$(date +%s)"
TMP_DIR="$(mktemp -d)"
CONTAINERS=()
VOLUMES=()
NETWORKS=()

cleanup() {
  local c v n
  for c in "${CONTAINERS[@]:-}"; do
    docker rm -f "$c" >/dev/null 2>&1 || true
  done
  for v in "${VOLUMES[@]:-}"; do
    docker volume rm -f "$v" >/dev/null 2>&1 || true
  done
  for n in "${NETWORKS[@]:-}"; do
    docker network rm "$n" >/dev/null 2>&1 || true
  done
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

log_step() { echo ""; echo "==> $*"; }
pass() { echo "OK   $*"; }
fail() { echo "FAIL $*" >&2; exit 1; }

wait_ready() {
  local cname="$1" port="$2" timeout_s="${3:-180}"
  local start now status body
  start=$(date +%s)
  while true; do
    if ! docker inspect -f '{{.State.Running}}' "$cname" 2>/dev/null | grep -qx true; then
      echo "--- $cname exited unexpectedly ---" >&2
      docker logs --tail=80 "$cname" >&2 || true
      return 1
    fi
    body="$(curl -s "http://127.0.0.1:${port}/demo-healthz" 2>/dev/null || true)"
    status="$(echo "$body" | jq -r '.status // empty' 2>/dev/null || true)"
    if [[ "$status" == "ready" ]]; then
      return 0
    fi
    now=$(date +%s)
    if (( now - start >= timeout_s )); then
      echo "--- $cname timed out after ${timeout_s}s (last health: ${body:-none}) ---" >&2
      docker logs --tail=80 "$cname" >&2 || true
      return 1
    fi
    sleep 2
  done
}

read_creds() {
  local cname="$1"
  local raw
  raw="$(docker exec "$cname" observable-demo-credentials)"
  ADMIN_USER="$(echo "$raw" | awk -F': ' '/^Admin Username:/{gsub(/^[ \t]+/, "", $2); print $2}')"
  ADMIN_PASS="$(echo "$raw" | awk -F': ' '/^Admin Password:/{gsub(/^[ \t]+/, "", $2); print $2}')"
  INGEST_KEY="$(echo "$raw" | awk -F': ' '/^Demo Ingest Key:/{gsub(/^[ \t]+/, "", $2); print $2}')"
  VIEWER_KEY="$(echo "$raw" | awk -F': ' '/^Demo Viewer Key:/{gsub(/^[ \t]+/, "", $2); print $2}')"
  [[ -n "$ADMIN_PASS" && -n "$INGEST_KEY" && -n "$VIEWER_KEY" ]] || fail "could not parse demo credentials"
}

wait_json_count() {
  local label="$1" url="$2" token="$3" jq_expr="$4" attempts="${5:-30}"
  local i body count
  for ((i=1; i<=attempts; i++)); do
    body="$(curl -sf -H "Authorization: Bearer $token" "$url" 2>/dev/null || true)"
    count="$(echo "$body" | jq -r "$jq_expr" 2>/dev/null || echo 0)"
    if [[ "$count" =~ ^[0-9]+$ ]] && (( count > 0 )); then
      pass "$label ($count)"
      return 0
    fi
    sleep 1
  done
  echo "Last body: ${body:-<empty>}" >&2
  fail "$label did not return >0 records"
}

# Allocate non-conflicting host ports
PORT_HTTP=18080
PORT_GRPC=14317
PORT_OTLP=14318
PORT_ALT=18081

VOL_MAIN="obs-demo-smoke-${SUFFIX}"
VOL_NOSEED="obs-demo-noseed-${SUFFIX}"
VOL_ALT="obs-demo-alt-${SUFFIX}"
VOL_PI="obs-demo-pi-${SUFFIX}"
NET_OFFLINE="obs-demo-offline-${SUFFIX}"
VOLUMES+=("$VOL_MAIN" "$VOL_NOSEED" "$VOL_ALT" "$VOL_PI")
NETWORKS+=("$NET_OFFLINE")

docker volume create "$VOL_MAIN" >/dev/null
docker volume create "$VOL_NOSEED" >/dev/null
docker volume create "$VOL_ALT" >/dev/null
docker volume create "$VOL_PI" >/dev/null
docker network create --internal "$NET_OFFLINE" >/dev/null

log_step "T01: Single-container offline startup (isolated --internal network)"
C_OFFLINE="obs-demo-offline-${SUFFIX}"
CONTAINERS+=("$C_OFFLINE")
docker run -d --name "$C_OFFLINE" \
  --network "$NET_OFFLINE" \
  "${SECCOMP_ARGS[@]}" \
  -e "DEMO_PUBLIC_URL=http://localhost:${PORT_HTTP}" \
  -e "DEMO_SEED=false" \
  "$IMAGE" >/dev/null
T01_START=$(date +%s)
while true; do
  if ! docker inspect -f '{{.State.Running}}' "$C_OFFLINE" 2>/dev/null | grep -qx true; then
    docker logs --tail=80 "$C_OFFLINE" >&2 || true
    fail "T01 offline container exited unexpectedly"
  fi
  if docker exec "$C_OFFLINE" observable-demo-health >/dev/null 2>&1; then
    break
  fi
  if (( $(date +%s) - T01_START >= 180 )); then
    docker logs --tail=80 "$C_OFFLINE" >&2 || true
    fail "T01 offline container timed out"
  fi
  sleep 2
done
docker exec "$C_OFFLINE" curl -sf http://127.0.0.1:8080/ >/dev/null || fail "T01 UI not served on :8080"
docker rm -f "$C_OFFLINE" >/dev/null
pass "T01 single container ready in $(( $(date +%s) - T01_START ))s without runtime internet"

log_step "Starting main persistent demo container for T03-T13"
C_MAIN="obs-demo-main-${SUFFIX}"
CONTAINERS+=("$C_MAIN")
docker run -d --name "$C_MAIN" \
  -p "127.0.0.1:${PORT_HTTP}:8080" \
  -p "127.0.0.1:${PORT_GRPC}:4317" \
  -p "127.0.0.1:${PORT_OTLP}:4318" \
  "${SECCOMP_ARGS[@]}" \
  -e "DEMO_PUBLIC_URL=http://localhost:${PORT_HTTP}" \
  -v "${VOL_MAIN}:/data" \
  "$IMAGE" >/dev/null
wait_ready "$C_MAIN" "$PORT_HTTP" 180
pass "Main demo container ready"

read_creds "$C_MAIN"

log_step "T02: Complete binary inventory and missing-binary failure check"
set +e
MISS_OUT="$(docker run --rm --entrypoint /bin/sh "$IMAGE" -c 'rm -f /usr/local/bin/query-api && exec python3 /opt/observable/demo/supervision/supervisor.py' 2>&1)"
MISS_RC=$?
set -e
[[ $MISS_RC -ne 0 ]] || fail "T02 expected nonzero exit when query-api is missing/non-executable"
echo "$MISS_OUT" | grep -qi "Missing required executables" || fail "T02 expected missing executable diagnostic, got: $MISS_OUT"
pass "T02 missing binary failed startup cleanly (rc=$MISS_RC)"

log_step "T03: Bootstrap schema, grants, topics, and interrupted setup recovery"
MIG_COUNT="$(docker exec "$C_MAIN" python3 -c "
import json, subprocess
s = json.load(open('/data/secrets/secrets.json'))
out = subprocess.check_output(['psql', '-qAt', '-h', '127.0.0.1', '-U', 'observable', '-d', 'observable', '-c', 'SELECT count(*) FROM public._demo_applied_migrations'], env={'PGPASSWORD': s['pg_admin_password']}, text=True)
print(out.strip())
")"
(( MIG_COUNT >= 90 )) || fail "T03 expected >= 90 applied postgres migrations, got $MIG_COUNT"
CH_TABLES="$(docker exec "$C_MAIN" python3 -c "
import json, subprocess
s = json.load(open('/data/secrets/secrets.json'))
out = subprocess.check_output(['clickhouse-client', '--host', '127.0.0.1', '--user', 'default', '--password', s['ch_password'], '--database', 'observable', '--query', 'SHOW TABLES'], text=True)
print(out.strip())
")"
for tbl in spans logs metric_series metric_points span_events; do
  echo "$CH_TABLES" | grep -qx "$tbl" || fail "T03 missing ClickHouse table $tbl"
done
IGGY_ROOT_PASSWORD="$(docker exec "$C_MAIN" python3 -c "import json; print(json.load(open('/data/secrets/secrets.json'))['iggy_root_password'])")"
TOPICS_OUT="$(docker exec "$C_MAIN" env IGGY_USERNAME=iggy "IGGY_PASSWORD=$IGGY_ROOT_PASSWORD" iggy --tcp-server-address 127.0.0.1:18091 topic list observable)"
for topic in telemetry.raw.v1 telemetry.normalized.v1 deployment.markers.v1 change.markers.v1 health.transitions.v1 alerting.state.v1; do
  echo "$TOPICS_OUT" | grep -q "$topic" || fail "T03 missing Iggy topic $topic"
done
docker exec "$C_MAIN" test -s /data/zitadel/client_id || fail "T03 missing Zitadel client_id"

BEFORE_SPANS="$(docker exec "$C_MAIN" python3 -c "
import json, subprocess
s = json.load(open('/data/secrets/secrets.json'))
print(subprocess.check_output(['clickhouse-client', '--host', '127.0.0.1', '--user', 'default', '--password', s['ch_password'], '--database', 'observable', '--query', \"SELECT count() FROM spans WHERE tenant_id='00000000-0000-0000-0000-000000000002'\"], text=True).strip())
")"
docker exec "$C_MAIN" rm -f /data/markers/demo-seeded /data/markers/clickhouse/001_create_spans.sql.done
docker restart "$C_MAIN" >/dev/null
wait_ready "$C_MAIN" "$PORT_HTTP" 180
AFTER_SPANS="$(docker exec "$C_MAIN" python3 -c "
import json, subprocess
s = json.load(open('/data/secrets/secrets.json'))
print(subprocess.check_output(['clickhouse-client', '--host', '127.0.0.1', '--user', 'default', '--password', s['ch_password'], '--database', 'observable', '--query', \"SELECT count() FROM spans WHERE tenant_id='00000000-0000-0000-0000-000000000002'\"], text=True).strip())
")"
[[ "$BEFORE_SPANS" == "$AFTER_SPANS" ]] || fail "T03 span count changed across interrupted-marker restart ($BEFORE_SPANS -> $AFTER_SPANS)"
pass "T03 bootstrap and interrupted-setup idempotency verified ($MIG_COUNT migrations, $AFTER_SPANS spans)"

log_step "T04: Network surface, SPA deep links, SSE, and DEMO_PUBLIC_URL validation"
PUBLISHED_PORTS="$(docker port "$C_MAIN" | awk '{print $1}' | sort)"
EXPECTED_PORTS=$'4317/tcp\n4318/tcp\n8080/tcp'
[[ "$PUBLISHED_PORTS" == "$EXPECTED_PORTS" ]] || fail "T04 unexpected published ports: $PUBLISHED_PORTS"

for route in "/" "/traces" "/logs" "/metrics"; do
  code="$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_HTTP}${route}")"
  [[ "$code" == "200" ]] || fail "T04 route $route returned HTTP $code"
done
sse_unauth="$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_HTTP}/v1/views/stream")"
[[ "$sse_unauth" == "401" ]] || fail "T04 expected 401 for anonymous /v1/views/stream, got $sse_unauth"

set +e
BAD_URL_OUT="$(docker run --rm -e "DEMO_PUBLIC_URL=http://example.com:8080" "$IMAGE" 2>&1)"
BAD_URL_RC=$?
set -e
[[ $BAD_URL_RC -ne 0 ]] || fail "T04 expected nonzero exit for non-loopback DEMO_PUBLIC_URL"
pass "T04 rejected non-loopback DEMO_PUBLIC_URL (rc=$BAD_URL_RC)"

C_ALT="obs-demo-alt-${SUFFIX}"
CONTAINERS+=("$C_ALT")
docker run -d --name "$C_ALT" \
  -p "127.0.0.1:${PORT_ALT}:8080" \
  "${SECCOMP_ARGS[@]}" \
  -e "DEMO_PUBLIC_URL=http://127.0.0.1:${PORT_ALT}" \
  -e "DEMO_SEED=false" \
  -v "${VOL_ALT}:/data" \
  "$IMAGE" >/dev/null
wait_ready "$C_ALT" "$PORT_ALT" 180
ALT_ISSUER="$(curl -sf "http://127.0.0.1:${PORT_ALT}/.well-known/openid-configuration" | jq -r '.issuer')"
[[ "$ALT_ISSUER" == "http://127.0.0.1:${PORT_ALT}" ]] || fail "T04 alternate issuer mismatch: $ALT_ISSUER"
docker rm -f "$C_ALT" >/dev/null
pass "T04 alternate loopback DEMO_PUBLIC_URL and OIDC issuer verified ($ALT_ISSUER)"

log_step "T05: Real OIDC discovery, PKCE login redirect, and negative checks"
DISCOVERY_BODY_FILE="$TMP_DIR/discovery.json"
DISCOVERY_CODE="$(curl -sS -o "$DISCOVERY_BODY_FILE" -w "%{http_code}" -H "Host: localhost:${PORT_HTTP}" "http://127.0.0.1:${PORT_HTTP}/.well-known/openid-configuration" || echo "000")"
[[ "$DISCOVERY_CODE" == "200" ]] || fail "T05 discovery returned HTTP $DISCOVERY_CODE: $(cat "$DISCOVERY_BODY_FILE" 2>/dev/null || true)"
DISCOVERY_ISSUER="$(jq -r '.issuer // empty' "$DISCOVERY_BODY_FILE")"
[[ "$DISCOVERY_ISSUER" == "http://localhost:${PORT_HTTP}" ]] || fail "T05 expected issuer http://localhost:${PORT_HTTP}, got '$DISCOVERY_ISSUER' (body: $(cat "$DISCOVERY_BODY_FILE"))"

LOGIN_HEADERS="$TMP_DIR/login.headers"
curl -sS -D "$LOGIN_HEADERS" -o /dev/null "http://127.0.0.1:${PORT_HTTP}/v1/auth/login"
grep -qi "^HTTP/.* 302" "$LOGIN_HEADERS" || fail "T05 /v1/auth/login did not return 302: $(cat "$LOGIN_HEADERS")"
AUTH_LOCATION="$(awk 'tolower($1)=="location:" {sub(/\r$/,"",$2); print $2}' "$LOGIN_HEADERS")"
echo "$AUTH_LOCATION" | grep -q "^http://localhost:${PORT_HTTP}/oauth/v2/authorize" || fail "T05 unexpected authorize location: $AUTH_LOCATION"
grep -qi "pkce_cv=" "$LOGIN_HEADERS" || fail "T05 missing pkce_cv cookie"
grep -qi "oauth_state=" "$LOGIN_HEADERS" || fail "T05 missing oauth_state cookie"

AUTH_PATH="${AUTH_LOCATION#http://localhost:${PORT_HTTP}}"
UI_STATUS="$(curl -sS -o /dev/null -w "%{http_code}" -H "Host: localhost:${PORT_HTTP}" "http://127.0.0.1:${PORT_HTTP}${AUTH_PATH}")"
[[ "$UI_STATUS" == "302" || "$UI_STATUS" == "200" ]] || fail "T05 /oauth/v2/authorize failed with HTTP $UI_STATUS"

UNAUTH_ME="$(curl -sS -o /dev/null -w "%{http_code}" "http://127.0.0.1:${PORT_HTTP}/v1/auth/me")"
[[ "$UNAUTH_ME" == "401" ]] || fail "T05 expected 401 on anonymous /v1/auth/me, got $UNAUTH_ME"

BAD_CB_HEADERS="$TMP_DIR/badcb.headers"
curl -sS -D "$BAD_CB_HEADERS" -o /dev/null "http://127.0.0.1:${PORT_HTTP}/v1/auth/callback?code=bad&state=bad"
grep -qi "^location: /login?error=" "$BAD_CB_HEADERS" || fail "T05 invalid callback state did not redirect to /login?error= (headers: $(cat "$BAD_CB_HEADERS"))"
pass "T05 OIDC discovery, same-origin authorize flow, and negative auth checks passed"

log_step "T06: Authorization parity, fixed-key rejection, and RBAC negative matrix"
for fixed_key in dev-api-key-0000 dev-viewer-key-0000 observable-api-key-0000 otel-demo-api-key-0000 invalid-key-xyz; do
  code="$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $fixed_key" "http://127.0.0.1:${PORT_HTTP}/v1/traces")"
  [[ "$code" == "401" ]] || fail "T06 expected 401 for fixed/invalid key $fixed_key, got $code"
done

viewer_read="$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $VIEWER_KEY" "http://127.0.0.1:${PORT_HTTP}/v1/traces")"
[[ "$viewer_read" == "200" ]] || fail "T06 viewer trace read failed ($viewer_read)"
viewer_catalog="$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $VIEWER_KEY" "http://127.0.0.1:${PORT_HTTP}/v1/catalog/services")"
[[ "$viewer_catalog" == "200" ]] || fail "T06 viewer catalog read failed ($viewer_catalog)"
viewer_ingest="$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer $VIEWER_KEY" -H "Content-Type: application/json" -d '{"resourceSpans":[]}' "http://127.0.0.1:${PORT_OTLP}/v1/traces")"
[[ "$viewer_ingest" == "403" ]] || fail "T06 expected 403 for viewer ingest, got $viewer_ingest"
viewer_deploy="$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer $VIEWER_KEY" -H "Content-Type: application/json" -d '{"service_name":"denied-svc","environment":"prod","service_version":"1.0.0"}' "http://127.0.0.1:${PORT_HTTP}/v1/deployments")"
[[ "$viewer_deploy" == "403" ]] || fail "T06 expected 403 for viewer deployment write, got $viewer_deploy"
viewer_alert="$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer $VIEWER_KEY" -H "Content-Type: application/json" -d '{"name":"denied","metric_name":"http.server.request_count","operator":"gt","threshold":1.0}' "http://127.0.0.1:${PORT_HTTP}/v1/admin/alerts/rules")"
[[ "$viewer_alert" == "403" ]] || fail "T06 expected 403 for viewer alert rule write, got $viewer_alert"
pass "T06 fixed keys rejected and RBAC negative matrix passed"

log_step "T07: Telemetry pipeline (OTLP HTTP + malformed rejection + correlation)"
RUN_ID="$(date +%s)"
SMOKE_SVC="demo-smoke-svc-${RUN_ID}"
TRACE_ID="$(printf '%032x' "$RUN_ID")"
NOW_NS="$(python3 -c 'import time; print(time.time_ns())')"
END_NS="$((NOW_NS + 5000000))"

bad_otlp="$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer $INGEST_KEY" -H "Content-Type: application/json" -d '{not-json' "http://127.0.0.1:${PORT_OTLP}/v1/traces")"
[[ "$bad_otlp" == "400" ]] || fail "T07 expected 400 for malformed OTLP JSON, got $bad_otlp"

curl -sf -X POST "http://127.0.0.1:${PORT_OTLP}/v1/traces" \
  -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"resourceSpans\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"$SMOKE_SVC\"}}]},\"scopeSpans\":[{\"spans\":[{\"traceId\":\"$TRACE_ID\",\"spanId\":\"00f067aa0ba902b7\",\"name\":\"demo-smoke-op\",\"startTimeUnixNano\":\"$NOW_NS\",\"endTimeUnixNano\":\"$END_NS\",\"status\":{\"code\":1}}]}]}]}" >/dev/null

curl -sf -X POST "http://127.0.0.1:${PORT_OTLP}/v1/logs" \
  -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"resourceLogs\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"$SMOKE_SVC\"}}]},\"scopeLogs\":[{\"logRecords\":[{\"timeUnixNano\":\"$NOW_NS\",\"severityNumber\":9,\"body\":{\"stringValue\":\"demo smoke log\"},\"traceId\":\"$TRACE_ID\",\"spanId\":\"00f067aa0ba902b7\"}]}]}]}" >/dev/null

curl -sf -X POST "http://127.0.0.1:${PORT_OTLP}/v1/metrics" \
  -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"resourceMetrics\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"$SMOKE_SVC\"}}]},\"scopeMetrics\":[{\"metrics\":[{\"name\":\"demo.smoke.counter\",\"sum\":{\"dataPoints\":[{\"asDouble\":1.0,\"timeUnixNano\":\"$NOW_NS\"}],\"aggregationTemporality\":2,\"isMonotonic\":true}}]}]}]}" >/dev/null

wait_json_count "T07 trace detail" "http://127.0.0.1:${PORT_HTTP}/v1/traces/${TRACE_ID}" "$INGEST_KEY" '.spans | length' 30
wait_json_count "T07 logs" "http://127.0.0.1:${PORT_HTTP}/v1/logs?service=${SMOKE_SVC}" "$INGEST_KEY" '.logs | length' 30
wait_json_count "T07 metrics" "http://127.0.0.1:${PORT_HTTP}/v1/metrics?service=${SMOKE_SVC}" "$INGEST_KEY" '.metrics | length' 30
wait_json_count "T07 service discovery" "http://127.0.0.1:${PORT_HTTP}/v1/services" "$INGEST_KEY" "[.items[] | select(. == \"$SMOKE_SVC\")] | length" 20

if command -v grpcurl >/dev/null 2>&1; then
  GRPC_SVC="demo-grpc-svc-${RUN_ID}"
  grpcurl -plaintext -import-path "$REPO_ROOT/proto/otlp" \
    -proto opentelemetry/proto/collector/logs/v1/logs_service.proto \
    -H "Authorization: Bearer $INGEST_KEY" \
    -d "{\"resourceLogs\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"$GRPC_SVC\"}}]},\"scopeLogs\":[{\"logRecords\":[{\"timeUnixNano\":\"$NOW_NS\",\"severityNumber\":9,\"body\":{\"stringValue\":\"demo grpc log\"}}]}]}]}" \
    "127.0.0.1:${PORT_GRPC}" opentelemetry.proto.collector.logs.v1.LogsService/Export >/dev/null
  wait_json_count "T07 gRPC logs" "http://127.0.0.1:${PORT_HTTP}/v1/logs?service=${GRPC_SVC}" "$INGEST_KEY" '.logs | length' 30
else
  echo "INFO T07 host grpcurl not installed; checking gRPC listener tcp open on :${PORT_GRPC}"
  python3 -c "import socket; s=socket.create_connection(('127.0.0.1', ${PORT_GRPC}), 2); s.close()"
fi

log_step "T08 & T09: Functional parity and seeded demo dataset"
wait_json_count "T09 seeded order-api traces" "http://127.0.0.1:${PORT_HTTP}/v1/traces?service=order-api" "$INGEST_KEY" '.total' 10
wait_json_count "T08 seeded catalog services" "http://127.0.0.1:${PORT_HTTP}/v1/catalog/services" "$INGEST_KEY" '.items | length' 10
wait_json_count "T08 seeded SLOs" "http://127.0.0.1:${PORT_HTTP}/v1/slos" "$INGEST_KEY" '.items | length' 10
SVC_ID="$(curl -sf -H "Authorization: Bearer $INGEST_KEY" "http://127.0.0.1:${PORT_HTTP}/v1/catalog/services" | jq -r '.items[0].id')"
for path in "/v1/review/services/${SVC_ID}?environment_class=production" "/v1/review/services?environment_class=production&context=all" "/v1/alerts/rules" "/v1/deployments"; do
  code="$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $INGEST_KEY" "http://127.0.0.1:${PORT_HTTP}${path}")"
  [[ "$code" == "200" ]] || fail "T08 GET $path returned HTTP $code"
done
tokens_code="$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $INGEST_KEY" "http://127.0.0.1:${PORT_HTTP}/v1/tokens")"
[[ "$tokens_code" == "401" ]] || fail "T08 expected 401 on /v1/tokens without browser session, got $tokens_code"

DASH_RESP="$(curl -sf -X POST "http://127.0.0.1:${PORT_HTTP}/v1/dashboards" \
  -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Persisted Smoke Dashboard","panels":[{"title":"Order API Logs","panel_kind":"query","query_kind":"logs","service":"order-api"}]}')"
PERSIST_DASH_ID="$(echo "$DASH_RESP" | jq -r '.dashboard_id // .id // empty')"
[[ -n "$PERSIST_DASH_ID" ]] || fail "T08/T10 failed to create dashboard: $DASH_RESP"
pass "T08 functional parity routes passed (dashboard=$PERSIST_DASH_ID)"

C_NOSEED="obs-demo-noseed-${SUFFIX}"
CONTAINERS+=("$C_NOSEED")
docker run -d --name "$C_NOSEED" \
  -p "127.0.0.1:${PORT_ALT}:8080" \
  "${SECCOMP_ARGS[@]}" \
  -e "DEMO_PUBLIC_URL=http://127.0.0.1:${PORT_ALT}" \
  -e "DEMO_SEED=false" \
  -v "${VOL_NOSEED}:/data" \
  "$IMAGE" >/dev/null
wait_ready "$C_NOSEED" "$PORT_ALT" 180
NOSEED_KEY="$(docker exec "$C_NOSEED" observable-demo-credentials | awk -F': ' '/^Demo Ingest Key:/{gsub(/^[ \t]+/, "", $2); print $2}')"
NOSEED_TOTAL="$(curl -sf -H "Authorization: Bearer $NOSEED_KEY" "http://127.0.0.1:${PORT_ALT}/v1/traces?service=order-api" | jq -r '.total')"
[[ "$NOSEED_TOTAL" == "0" ]] || fail "T09 expected 0 seeded traces with DEMO_SEED=false, got $NOSEED_TOTAL"
docker rm -f "$C_NOSEED" >/dev/null
pass "T09 seeded dataset and DEMO_SEED=false isolation verified"

log_step "T10 & T11: Persistence, concurrent lock, format-version guard, SIGTERM drain, and critical kill"
TRACE_TERM="$(printf '%032x' "$((RUN_ID + 1))")"
NOW_NS2="$(python3 -c 'import time; print(time.time_ns())')"
curl -sf -X POST "http://127.0.0.1:${PORT_OTLP}/v1/traces" \
  -H "Authorization: Bearer $INGEST_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"resourceSpans\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"$SMOKE_SVC\"}}]},\"scopeSpans\":[{\"spans\":[{\"traceId\":\"$TRACE_TERM\",\"spanId\":\"00f067aa0ba902b8\",\"name\":\"term-drain\",\"startTimeUnixNano\":\"$NOW_NS2\",\"endTimeUnixNano\":\"$((NOW_NS2 + 2000000))\",\"status\":{\"code\":1}}]}]}]}" >/dev/null

set +e
LOCK_OUT="$(docker run --rm -v "${VOL_MAIN}:/data" "$IMAGE" 2>&1)"
LOCK_RC=$?
set -e
[[ $LOCK_RC -ne 0 ]] || fail "T10 concurrent writer on same volume was not rejected"
echo "$LOCK_OUT" | grep -qi "lock" || fail "T10 expected lock error, got: $LOCK_OUT"
pass "T10 concurrent writer rejected (rc=$LOCK_RC)"

T_STOP_START=$(date +%s)
docker stop --time=60 "$C_MAIN" >/dev/null
T_STOP_END=$(date +%s)
STOP_DURATION=$((T_STOP_END - T_STOP_START))
STOP_EXIT="$(docker inspect -f '{{.State.ExitCode}}' "$C_MAIN")"
[[ "$STOP_EXIT" == "0" ]] || fail "T11 expected exit code 0 on SIGTERM, got $STOP_EXIT"
(( STOP_DURATION < 60 )) || fail "T11 SIGTERM stop took ${STOP_DURATION}s (>=60s)"
pass "T11 graceful SIGTERM stop completed in ${STOP_DURATION}s (rc=0)"

docker rm "$C_MAIN" >/dev/null
C_MAIN2="obs-demo-main2-${SUFFIX}"
CONTAINERS+=("$C_MAIN2")
docker run -d --name "$C_MAIN2" \
  -p "127.0.0.1:${PORT_HTTP}:8080" \
  -p "127.0.0.1:${PORT_GRPC}:4317" \
  -p "127.0.0.1:${PORT_OTLP}:4318" \
  "${SECCOMP_ARGS[@]}" \
  -e "DEMO_PUBLIC_URL=http://localhost:${PORT_HTTP}" \
  -v "${VOL_MAIN}:/data" \
  "$IMAGE" >/dev/null
wait_ready "$C_MAIN2" "$PORT_HTTP" 180

OLD_KEY="$INGEST_KEY"
read_creds "$C_MAIN2"
[[ "$INGEST_KEY" == "$OLD_KEY" ]] || fail "T10 credentials changed across volume recreate"
wait_json_count "T10 persisted pre-restart trace" "http://127.0.0.1:${PORT_HTTP}/v1/traces/${TRACE_ID}" "$INGEST_KEY" '.spans | length' 15
wait_json_count "T10 drained pre-SIGTERM trace" "http://127.0.0.1:${PORT_HTTP}/v1/traces/${TRACE_TERM}" "$INGEST_KEY" '.spans | length' 20
curl -sf -H "Authorization: Bearer $INGEST_KEY" "http://127.0.0.1:${PORT_HTTP}/v1/dashboards" | jq -e ".items[] | select(.dashboard_id == \"$PERSIST_DASH_ID\")" >/dev/null || fail "T10 custom dashboard not preserved across recreate"
pass "T10 persistence across remove/recreate and T11 SIGTERM drain verified"

log_step "T13: Security checks (permissions, logs, image history)"
PERMS="$(docker exec "$C_MAIN2" stat -c '%a' /data/secrets /data/secrets/secrets.json /data/secrets/demo-credentials.txt | tr '\n' ' ')"
[[ "$PERMS" == "700 600 600 " ]] || fail "T13 unexpected secret permissions: $PERMS"
LOGS_ALL="$(docker logs "$C_MAIN2" 2>&1)"
for secret_val in "$ADMIN_PASS" "$INGEST_KEY" "$VIEWER_KEY"; do
  if echo "$LOGS_ALL" | grep -Fq "$secret_val"; then
    fail "T13 secret value leaked into container logs"
  fi
done
if docker history --no-trunc "$IMAGE" | grep -qiE "GH_PKG_TOKEN=|dev-api-key-0000|Dev@Admin1234"; then
  fail "T13 sensitive value found in image history"
fi
pass "T13 permissions (700/600/600), redacted logs, and clean image history verified"

log_step "T11b: Critical child kill exits container nonzero"
Q_PID="$(docker exec "$C_MAIN2" pgrep -x query-api)"
docker exec "$C_MAIN2" kill -9 "$Q_PID"
for _ in $(seq 1 30); do
  if ! docker inspect -f '{{.State.Running}}' "$C_MAIN2" 2>/dev/null | grep -qx true; then
    break
  fi
  sleep 1
done
KILL_EXIT="$(docker inspect -f '{{.State.ExitCode}}' "$C_MAIN2")"
[[ "$KILL_EXIT" != "0" ]] || fail "T11 expected nonzero exit after killing critical child query-api"
pass "T11 critical child kill produced nonzero exit (rc=$KILL_EXIT)"

log_step "T14: Raspberry Pi profile (DEMO_PROFILE=pi): no seed, no ClickHouse system logs, bounded Iggy topics, ingest"
PORT_PI_HTTP=18082
PORT_PI_OTLP=14319
C_PI="obs-demo-pi-${SUFFIX}"
CONTAINERS+=("$C_PI")
docker run -d --name "$C_PI" \
  -p "127.0.0.1:${PORT_PI_HTTP}:8080" \
  -p "127.0.0.1:${PORT_PI_OTLP}:4318" \
  "${SECCOMP_ARGS[@]}" \
  -e "DEMO_PUBLIC_URL=http://localhost:${PORT_PI_HTTP}" \
  -e "DEMO_PROFILE=pi" \
  -v "${VOL_PI}:/data" \
  "$IMAGE" >/dev/null
wait_ready "$C_PI" "$PORT_PI_HTTP" 180
# Capture first: with pipefail, grep -q closing the pipe early fails `docker logs` with SIGPIPE.
PI_LOGS="$(docker logs "$C_PI" 2>&1)"
grep -q "Runtime profile: pi" <<<"$PI_LOGS" || fail "T14 supervisor did not report the pi profile"
pi_query() {
  docker exec "$C_PI" python3 -c "
import json, subprocess, sys
s = json.load(open('/data/secrets/secrets.json'))
print(subprocess.check_output(['clickhouse-client', '--host', '127.0.0.1', '--user', 'default', '--password', s['ch_password'], '--query', sys.argv[1]], text=True).strip())
" "$1"
}
PI_SYSLOGS="$(pi_query "SELECT count() FROM system.tables WHERE database = 'system' AND name IN ('query_log','part_log','metric_log','asynchronous_metric_log','trace_log','text_log')")"
[[ "$PI_SYSLOGS" == "0" ]] || fail "T14 expected no ClickHouse system log tables, found $PI_SYSLOGS"
PI_MEM="$(pi_query "SELECT value FROM system.server_settings WHERE name = 'max_server_memory_usage'")"
[[ "$PI_MEM" == "1073741824" ]] || fail "T14 expected ClickHouse max_server_memory_usage 1 GiB, got $PI_MEM"
PI_SPANS="$(pi_query "SELECT count() FROM observable.spans")"
[[ "$PI_SPANS" == "0" ]] || fail "T14 pi profile must not seed demo data, found $PI_SPANS spans"
PI_IGGY_PW="$(docker exec "$C_PI" python3 -c "import json; print(json.load(open('/data/secrets/secrets.json'))['iggy_root_password'])")"
pi_topic() {
  docker exec "$C_PI" env IGGY_USERNAME=iggy "IGGY_PASSWORD=$PI_IGGY_PW" iggy --tcp-server-address 127.0.0.1:18091 topic get observable "$1"
}
for topic in telemetry.raw.v1 telemetry.normalized.v1 telemetry.watermarks.v1; do
  out="$(pi_topic "$topic")"
  echo "$out" | grep -E "message_expiry +\| +86400000000 " >/dev/null || fail "T14 $topic missing 1-day message expiry"
  echo "$out" | grep -E "segment_size +\| +16777216 " >/dev/null || fail "T14 $topic missing 16 MiB segment size"
done
pi_topic deployment.markers.v1 | grep -E "message_expiry +\| +18446744073709551615 " >/dev/null \
  || fail "T14 deployment.markers.v1 must stay unbounded (replayed from earliest offset)"
PI_RAW="$(docker exec "$C_PI" observable-demo-credentials)"
PI_INGEST_KEY="$(echo "$PI_RAW" | awk -F': ' '/^Demo Ingest Key:/{gsub(/^[ \t]+/, "", $2); print $2}')"
PI_TRACE_ID="$(printf '%032x' "$(( $(date +%s) + 14 ))")"
PI_NOW_NS="$(python3 -c 'import time; print(time.time_ns())')"
curl -sf -X POST "http://127.0.0.1:${PORT_PI_OTLP}/v1/traces" \
  -H "Authorization: Bearer $PI_INGEST_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"resourceSpans\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"pi-smoke\"}}]},\"scopeSpans\":[{\"spans\":[{\"traceId\":\"$PI_TRACE_ID\",\"spanId\":\"00f067aa0ba902b7\",\"name\":\"pi-smoke-op\",\"startTimeUnixNano\":\"$PI_NOW_NS\",\"endTimeUnixNano\":\"$((PI_NOW_NS + 5000000))\",\"status\":{\"code\":1}}]}]}]}" >/dev/null
# The pi profile flushes storage-writer every 10 s, so allow longer than T07.
wait_json_count "T14 trace ingested under pi profile" "http://127.0.0.1:${PORT_PI_HTTP}/v1/traces/${PI_TRACE_ID}" "$PI_INGEST_KEY" '.spans | length' 45
docker rm -f "$C_PI" >/dev/null
pass "T14 pi profile verified"

log_step "T10b: Incompatible .format-version fails without mutating volume"
docker run --rm --entrypoint /bin/sh -v "${VOL_MAIN}:/data" "$IMAGE" -c "printf '999\n' > /data/.format-version"
set +e
VER_OUT="$(docker run --rm -v "${VOL_MAIN}:/data" "$IMAGE" 2>&1)"
VER_RC=$?
set -e
[[ $VER_RC -ne 0 ]] || fail "T10b incompatible .format-version did not fail"
echo "$VER_OUT" | grep -qi "Incompatible data volume format" || fail "T10b unexpected error: $VER_OUT"
pass "T10b incompatible .format-version rejected cleanly (rc=$VER_RC)"

echo ""
echo "=== ALL DEMO SMOKE CHECKS PASSED (T01-T11, T13, T14) ==="
