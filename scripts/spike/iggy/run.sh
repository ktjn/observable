#!/usr/bin/env bash
# Throwaway Stage 1 spike for ADR-050 (Apache Iggy as queue backbone).
# Measures, against Docker on this machine:
#   S1 io_uring: does Iggy start under Docker's default seccomp profile, and under
#      iggy-seccomp.json (default profile + io_uring_setup/enter/register only),
#      without memlock/SYS_NICE?
#   S2 startup time to /ping for Iggy vs Redpanda (same flags as docker-compose.yml)
#   S3 idle memory after IDLE_SECONDS for both
#   S4 RPO: N acknowledged single-message sends to a `persisted` and a default
#      (`replicated`) topic, then SIGKILL + restart, then compare messages_count
# Needs only bash, curl and docker. Writes .local-ci/iggy-spike-results.md.
# Delete this directory in Stage 2 (see docs/plans/iggy-queue-evaluation.md).
set -uo pipefail

IGGY_IMAGE="${IGGY_IMAGE:-apache/iggy:0.10.0}"
REDPANDA_IMAGE="${REDPANDA_IMAGE:-redpandadata/redpanda:v26.3.1}"
IGGY_SHARDS="${IGGY_SHARDS:-1}"
N="${N:-200}"
IDLE_SECONDS="${IDLE_SECONDS:-60}"
HTTP_PORT="${HTTP_PORT:-13000}"
USER_NAME=iggy
PASSWORD="spike-$(date +%s)"
NAME=observable-iggy-spike
RP_NAME=observable-redpanda-spike

export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "$0")" && (pwd -W 2>/dev/null || pwd))"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PROFILE="$HERE/iggy-seccomp.json"
OUT="$ROOT/.local-ci/iggy-spike-results.md"
mkdir -p "$ROOT/.local-ci"
BASE="http://127.0.0.1:$HTTP_PORT"

log() { printf '%s\n' "$*" | tee -a "$OUT"; }
now_ms() { date +%s%3N; }
cleanup() { docker rm -f "$NAME" "$RP_NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

wait_ping() { # $1 timeout seconds
  local deadline=$(( $(date +%s) + $1 ))
  while (( $(date +%s) < deadline )); do
    [[ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" == true ]] || return 2
    curl -fsS -o /dev/null "$BASE/ping" 2>/dev/null && return 0
    sleep 0.2
  done
  return 1
}

run_iggy() { # extra docker args...
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" -p "$HTTP_PORT:3000" \
    -e IGGY_ROOT_USERNAME="$USER_NAME" -e IGGY_ROOT_PASSWORD="$PASSWORD" \
    -e IGGY_HTTP_ADDRESS=0.0.0.0:3000 \
    -e IGGY_SHARDING_CPU_ALLOCATION="$IGGY_SHARDS" \
    -e IGGY_NODE_ADVERTISED_ADDRESS=localhost "$@" "$IGGY_IMAGE" >/dev/null
}

token() {
  curl -fsS -X POST "$BASE/users/login" -H 'Content-Type: application/json' \
    -d "{\"username\":\"$USER_NAME\",\"password\":\"$PASSWORD\"}" |
    sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p'
}

messages_count() { # $1 token, $2 topic
  curl -fsS "$BASE/streams/spike/topics/$2" -H "Authorization: Bearer $1" |
    sed -n 's/.*"messages_count"[[:space:]]*:[[:space:]]*\([0-9]*\).*/\1/p'
}

: > "$OUT"
log "# Iggy spike results ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
log ""
log "- Iggy image: $IGGY_IMAGE (IGGY_SHARDS=$IGGY_SHARDS); Redpanda image: $REDPANDA_IMAGE"
log "- Docker: $(docker version -f '{{.Server.Version}}' 2>/dev/null); kernel: $(docker info -f '{{.KernelVersion}}' 2>/dev/null); OS: $(docker info -f '{{.OperatingSystem}}' 2>/dev/null)"
log ""
docker pull -q "$IGGY_IMAGE" >/dev/null && docker pull -q "$REDPANDA_IMAGE" >/dev/null || { log "FAIL: image pull"; exit 1; }

log "## S1 io_uring / seccomp"
run_iggy
if wait_ping 30; then log "- Docker default seccomp: STARTS (io_uring not blocked here)"
else log "- Docker default seccomp: does not start; last log lines:"; docker logs --tail 5 "$NAME" 2>&1 | sed 's/^/    /' | tee -a "$OUT"; fi

SECURITY=(--security-opt "seccomp=$PROFILE")
t0=$(now_ms); run_iggy "${SECURITY[@]}"
if wait_ping 60; then
  STARTUP_MS=$(( $(now_ms) - t0 ))
  log "- iggy-seccomp.json, no memlock, no SYS_NICE: STARTS"
else
  log "- iggy-seccomp.json alone: does not start; last log lines:"; docker logs --tail 5 "$NAME" 2>&1 | sed 's/^/    /' | tee -a "$OUT"
  SECURITY+=(--ulimit memlock=-1:-1 --cap-add SYS_NICE)
  t0=$(now_ms); run_iggy "${SECURITY[@]}"
  if wait_ping 60; then STARTUP_MS=$(( $(now_ms) - t0 )); log "- iggy-seccomp.json + memlock=-1 + SYS_NICE: STARTS"
  else log "- iggy-seccomp.json + memlock + SYS_NICE: does not start. Stopping."; docker logs --tail 20 "$NAME" 2>&1 | sed 's/^/    /' | tee -a "$OUT"; exit 1; fi
fi

log ""
log "## S2 startup (container start to ready)"
log "- Iggy: ${STARTUP_MS} ms to /ping"
t0=$(now_ms)
docker run -d --name "$RP_NAME" "$REDPANDA_IMAGE" redpanda start --smp=1 --memory=512M --overprovisioned \
  --kafka-addr=0.0.0.0:9092 --advertise-kafka-addr=localhost:9092 >/dev/null
until docker exec "$RP_NAME" rpk cluster health 2>/dev/null | grep -q 'Healthy:.*true'; do
  (( $(now_ms) - t0 > 120000 )) && { log "- Redpanda: not healthy in 120 s"; break; }
  sleep 0.2
done
log "- Redpanda: $(( $(now_ms) - t0 )) ms to healthy (rpk cluster health)"

log ""
log "## S3 idle memory after ${IDLE_SECONDS}s"
sleep "$IDLE_SECONDS"
docker stats --no-stream --format '- {{.Name}}: {{.MemUsage}} (CPU {{.CPUPerc}})' "$NAME" "$RP_NAME" | tee -a "$OUT"
docker rm -f "$RP_NAME" >/dev/null 2>&1

log ""
log "## S4 RPO under SIGKILL (N=$N single-message acknowledged sends per topic)"
TOKEN="$(token)"; [[ -n "$TOKEN" ]] || { log "FAIL: login"; exit 1; }
AUTH=(-H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json')
curl -fsS -o /dev/null -X POST "$BASE/streams" "${AUTH[@]}" -d '{"name":"spike"}' || { log "FAIL: create stream"; exit 1; }
curl -fsS -o /dev/null -X POST "$BASE/streams/spike/topics" "${AUTH[@]}" \
  -d '{"name":"persisted","partitions_count":1,"options":{"durability":"persisted","consumer_offset_durability":"persisted"}}' || { log "FAIL: create persisted topic"; exit 1; }
curl -fsS -o /dev/null -X POST "$BASE/streams/spike/topics" "${AUTH[@]}" \
  -d '{"name":"replicated","partitions_count":1}' || { log "FAIL: create default topic"; exit 1; }

for topic in persisted replicated; do
  acked=0; header=""; t0=$(now_ms)
  for ((i = 0; i < N; i++)); do
    payload=$(printf 'spike-%s-%05d' "$topic" "$i" | base64)
    resp=$(curl -sS -D - -o /dev/null -w '%{http_code}' -X POST "$BASE/streams/spike/topics/$topic/messages" "${AUTH[@]}" \
      -d "{\"partitioning\":{\"kind\":\"partition_id\",\"value\":\"AAAAAA==\"},\"messages\":[{\"id\":0,\"payload\":\"$payload\"}]}")
    [[ "${resp: -3}" == 201 ]] && acked=$((acked + 1))
    [[ -z "$header" ]] && header=$(printf '%s' "$resp" | tr -d '\r' | sed -n 's/^[Ii]ggy-[Dd]urability: *//p')
  done
  elapsed=$(( $(now_ms) - t0 ))
  log "- $topic: $acked/$N acknowledged (Iggy-Durability: ${header:-?}); mean $(( elapsed / N )) ms per sequential HTTP send"
  eval "ACKED_$topic=$acked"
done
log "- before kill: persisted=$(messages_count "$TOKEN" persisted) replicated=$(messages_count "$TOKEN" replicated)"

docker kill -s KILL "$NAME" >/dev/null
docker start "$NAME" >/dev/null
wait_ping 60 || { log "FAIL: no restart after SIGKILL"; docker logs --tail 20 "$NAME" 2>&1 | sed 's/^/    /' | tee -a "$OUT"; exit 1; }
TOKEN="$(token)"
P=$(messages_count "$TOKEN" persisted); R=$(messages_count "$TOKEN" replicated)
log "- after SIGKILL + restart: persisted=${P:-?}/$ACKED_persisted replicated=${R:-?}/$ACKED_replicated"
if [[ "$P" == "$ACKED_persisted" ]]; then log "- RESULT: persisted topic kept every acknowledged message (RPO 0 for process crash)"
else log "- RESULT: persisted topic LOST acknowledged messages"; fi
log ""
log "Note: SIGKILL tests process crash only. Power loss is not simulated; Docker Desktop's VM disk may not honour fsync."
echo "Results: $OUT"
