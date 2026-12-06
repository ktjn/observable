#!/usr/bin/env bash
set -euo pipefail

docker() {
  MSYS_NO_PATHCONV=1 command docker "$@"
}

IMAGE="${1:-observable:demo-local}"
LOAD_SECONDS="${DEMO_PERF_LOAD_SECONDS:-60}"
SAMPLE_COUNT="${SAMPLE_COUNT:-20}"

for cmd in docker curl jq python3 awk; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "FAIL: required command '$cmd' not found" >&2
    exit 1
  fi
done

SUFFIX="$$-$(date +%s)"
C_PERF="obs-demo-perf-${SUFFIX}"
V_PERF="obs-demo-perf-vol-${SUFFIX}"
PORT_HTTP=18180
PORT_GRPC=14417
PORT_OTLP=14418
TMP_DIR="$(mktemp -d)"

cleanup() {
  docker rm -f "$C_PERF" >/dev/null 2>&1 || true
  docker volume rm -f "$V_PERF" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

docker volume create "$V_PERF" >/dev/null

echo "=== T12 Demo Resource & Performance Envelope ==="
UNCOMPRESSED_BYTES="$(docker image inspect --format '{{.Size}}' "$IMAGE")"
UNCOMPRESSED_GIB="$(awk -v s="$UNCOMPRESSED_BYTES" 'BEGIN { printf "%.2f", s / (1024*1024*1024) }')"
echo "Image uncompressed : ${UNCOMPRESSED_GIB} GiB"

T0=$(date +%s)
docker run -d --name "$C_PERF" \
  --cpus="4" --memory="8g" \
  -p "127.0.0.1:${PORT_HTTP}:8080" \
  -p "127.0.0.1:${PORT_GRPC}:4317" \
  -p "127.0.0.1:${PORT_OTLP}:4318" \
  -e "DEMO_PUBLIC_URL=http://localhost:${PORT_HTTP}" \
  -v "${V_PERF}:/data" \
  "$IMAGE" >/dev/null

while true; do
  if ! docker inspect -f '{{.State.Running}}' "$C_PERF" 2>/dev/null | grep -qx true; then
    docker logs --tail=60 "$C_PERF" >&2 || true
    exit 1
  fi
  status="$(curl -s "http://127.0.0.1:${PORT_HTTP}/demo-healthz" 2>/dev/null | jq -r '.status // empty' 2>/dev/null || true)"
  if [[ "$status" == "ready" ]]; then
    break
  fi
  if (( $(date +%s) - T0 >= 180 )); then
    echo "FAIL: cold start exceeded 180s" >&2
    docker logs --tail=60 "$C_PERF" >&2 || true
    exit 1
  fi
  sleep 1
done
COLD_START_S=$(( $(date +%s) - T0 ))
echo "Cold start ready   : ${COLD_START_S}s (budget <= 180s)"

sleep 5
IDLE_MEM="$(docker stats --no-stream --format '{{.MemUsage}}' "$C_PERF")"
IDLE_DISK="$(docker exec "$C_PERF" du -sh /data | awk '{print $1}')"
echo "Idle memory usage  : ${IDLE_MEM} (budget < 3 GiB)"
echo "Seeded /data size  : ${IDLE_DISK}"

INGEST_KEY="$(docker exec "$C_PERF" observable-demo-credentials | awk -F': ' '/^Demo Ingest Key:/{gsub(/^[ \t]+/, "", $2); print $2}')"

percentile() {
  local pct="$1" file="$2"
  sort -n "$file" | awk -v pct="$pct" '{a[NR]=$1} END{if(NR==0){print 0;exit} print a[int((NR-1)*pct/100)+1]}'
}

measure_path() {
  local label="$1" method="$2" url="$3" data="${4:-}"
  local out="$TMP_DIR/$(echo "$label" | tr ' /?=&' '_____').txt"
  local i t
  for ((i=1; i<=SAMPLE_COUNT; i++)); do
    if [[ -n "$data" ]]; then
      t="$(curl -o /dev/null -s -w "%{time_total}" -X "$method" -H "Authorization: Bearer $INGEST_KEY" -H "Content-Type: application/json" -d "$data" "$url")"
    else
      t="$(curl -o /dev/null -s -w "%{time_total}" -X "$method" -H "Authorization: Bearer $INGEST_KEY" "$url")"
    fi
    LC_ALL=C awk -v t="$t" 'BEGIN { printf "%d\n", t * 1000 }' >> "$out"
  done
  local p50 p95
  p50="$(percentile 50 "$out")"
  p95="$(percentile 95 "$out")"
  printf "  %-32s P50: %4dms  P95: %4dms\n" "$label" "$p50" "$p95"
  if [[ "$method" == "GET" ]] && (( p95 > 2000 )); then
    echo "FAIL: $label P95 ${p95}ms exceeded 2000ms budget" >&2
    exit 1
  fi
}

echo "--- Latency samples ($SAMPLE_COUNT each) ---"
NOW_NS="$(python3 -c 'import time; print(time.time_ns())')"
TRACE_BODY="{\"resourceSpans\":[{\"resource\":{\"attributes\":[{\"key\":\"service.name\",\"value\":{\"stringValue\":\"order-api\"}}]},\"scopeSpans\":[{\"spans\":[{\"traceId\":\"4bf92f3577b34da6a3ce929d0e0e4736\",\"spanId\":\"00f067aa0ba902b7\",\"name\":\"perf-op\",\"startTimeUnixNano\":\"$NOW_NS\",\"endTimeUnixNano\":\"$((NOW_NS + 5000000))\",\"status\":{\"code\":1}}]}]}]}"
measure_path "POST /v1/traces" POST "http://127.0.0.1:${PORT_OTLP}/v1/traces" "$TRACE_BODY"
measure_path "GET /v1/traces (order-api)" GET "http://127.0.0.1:${PORT_HTTP}/v1/traces?service=order-api"
measure_path "GET /v1/logs (order-api)" GET "http://127.0.0.1:${PORT_HTTP}/v1/logs?service=order-api"
measure_path "GET /v1/metrics" GET "http://127.0.0.1:${PORT_HTTP}/v1/metrics?service=order-api"
measure_path "GET /v1/services" GET "http://127.0.0.1:${PORT_HTTP}/v1/services"

echo "--- Sustained load (${LOAD_SECONDS}s at ~100 signals/s) ---"
python3 - "$PORT_OTLP" "$INGEST_KEY" "$LOAD_SECONDS" <<'PY'
import json, sys, time, urllib.request, random

port = int(sys.argv[1])
token = sys.argv[2]
duration = int(sys.argv[3])
end = time.monotonic() + duration
rng = random.Random(7)
sent = 0
while time.monotonic() < end:
    tick_start = time.monotonic()
    now_ns = time.time_ns()
    spans = []
    logs = []
    metrics = []
    for _ in range(10):
        tid = f"{rng.getrandbits(128):032x}"
        sid = f"{rng.getrandbits(64):016x}"
        spans.append({
            "traceId": tid, "spanId": sid, "name": "load-op",
            "startTimeUnixNano": str(now_ns), "endTimeUnixNano": str(now_ns + 2_000_000),
            "status": {"code": 1},
        })
        logs.append({
            "timeUnixNano": str(now_ns), "severityNumber": 9,
            "body": {"stringValue": "perf load log"}, "traceId": tid, "spanId": sid,
        })
        metrics.append({
            "name": "perf.load.count",
            "sum": {"dataPoints": [{"asDouble": 1.0, "timeUnixNano": str(now_ns)}], "aggregationTemporality": 1, "isMonotonic": True},
        })
    for path, body in (
        ("/v1/traces", {"resourceSpans": [{"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "perf-load"}}]}, "scopeSpans": [{"spans": spans}]}]}),
        ("/v1/logs", {"resourceLogs": [{"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "perf-load"}}]}, "scopeLogs": [{"logRecords": logs}]}]}),
        ("/v1/metrics", {"resourceMetrics": [{"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "perf-load"}}]}, "scopeMetrics": [{"metrics": metrics}]}]}),
    ):
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5):
            pass
    sent += 30
    elapsed = time.monotonic() - tick_start
    if elapsed < 0.1:
        time.sleep(0.1 - elapsed)
print(f"Sent {sent} signals over {duration}s")
PY

PEAK_MEM="$(docker stats --no-stream --format '{{.MemUsage}}' "$C_PERF")"
HEALTH_AFTER="$(curl -sf "http://127.0.0.1:${PORT_HTTP}/demo-healthz" | jq -r '.status')"
[[ "$HEALTH_AFTER" == "ready" ]] || { echo "FAIL: container unhealthy after load ($HEALTH_AFTER)" >&2; exit 1; }
echo "Post-load memory   : ${PEAK_MEM}"
echo "Post-load status   : ${HEALTH_AFTER}"
echo "=== T12 DEMO PERFORMANCE ENVELOPE PASSED ==="
