#!/usr/bin/env bash
# OBS-29-06 watchdog drill (docs/assurance-relocations.md E4) against the running compose stack.
#
# The watchdog (scripts/watchdog.py) runs on the host, outside the compose project, with its own
# notification route (a receiver process on the host). The drill stops every container of the
# monitored stack, platform alerting included, and asserts that the watchdog detects the loss and
# notifies through its own route within its detection budget. It then restarts the stack and
# asserts recovery is reported. Figures: config/exercises/platform-exercises.json (.watchdog).
#
# Requires: docker compose stack up and healthy, python3, jq. Writes $DRILL_OUT/report.json.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
FIGURES="config/exercises/platform-exercises.json"
DRILL_OUT="${DRILL_OUT:-$REPO_ROOT/target/exercises/watchdog}"
SINK_PORT="${WATCHDOG_SINK_PORT:-9198}"

for c in docker python3 jq curl; do
  command -v "$c" >/dev/null || { echo "FAIL: '$c' is required"; exit 1; }
done

context_record=$(docker context inspect --format '{{.Name}} {{.Endpoints.docker.Host}}' 2>/dev/null) ||
  { echo "FAIL: cannot resolve the effective Docker endpoint"; exit 1; }
read -r context endpoint <<< "$context_record"
[[ -n "$context" && "$context_record" != *$'\n'* ]] ||
  { echo "FAIL: invalid Docker context record"; exit 1; }
case "$endpoint" in
  unix:///?*|npipe:////./pipe/?*) ;;
  *)
    [[ "$endpoint" =~ ^tcp://(127\.0\.0\.1|\[::1\]):[0-9]+$ ]] ||
      { echo "FAIL: the watchdog drill requires a local Docker endpoint"; exit 1; }
    ;;
esac
export DOCKER_CONTEXT="$context"

interval=$(jq -r '.watchdog.interval_seconds' "$FIGURES")
failures=$(jq -r '.watchdog.failures' "$FIGURES")
slack=$(jq -r '.watchdog.notify_slack_seconds' "$FIGURES")
budget=$(python3 -c "print(int($interval * $failures + $slack))")

# The monitored stack's essential detection and notification path.
targets=(
  "ingest-gateway=http://127.0.0.1:4318/health"
  "query-api=http://127.0.0.1:8090/health"
  "alert-evaluator=http://127.0.0.1:4322/health"
  "health-service=http://127.0.0.1:4326/readyz"
  "frontend=http://127.0.0.1:${FRONTEND_PORT:-5173}/"
)

mkdir -p "$(dirname "$DRILL_OUT")"
if ! mkdir "$DRILL_OUT" 2>/dev/null; then
  [[ -d "$DRILL_OUT" && ! -L "$DRILL_OUT" ]] || { echo "FAIL: cannot create DRILL_OUT"; exit 1; }
  DRILL_OUT=$(mktemp -d "$DRILL_OUT.XXXXXX")
fi
export DRILL_OUT
sink_file="$DRILL_OUT/notifications.jsonl"
pids=()
stack_stopped=0
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  if [[ $stack_stopped -eq 1 ]]; then docker start "${containers[@]}" >/dev/null; fi
}
trap cleanup EXIT

for t in "${targets[@]}"; do
  curl -sf -o /dev/null "${t#*=}" || { echo "FAIL: ${t%%=*} is not healthy before the drill"; exit 1; }
done

python3 scripts/watchdog.py receive --port "$SINK_PORT" --out "$sink_file" >"$DRILL_OUT/receiver.log" 2>&1 &
pids+=("$!")
for _ in $(seq 1 50); do
  (exec 3<>"/dev/tcp/127.0.0.1/$SINK_PORT") 2>/dev/null && break
  sleep 0.2
done

watch_args=()
target_names=()
for t in "${targets[@]}"; do
  watch_args+=(--target "$t")
  target_names+=("${t%%=*}")
done
names_csv=$(IFS=,; echo "${target_names[*]}")
python3 scripts/watchdog.py watch "${watch_args[@]}" \
  --notify-url "http://127.0.0.1:$SINK_PORT/" \
  --interval "$interval" --failures "$failures" --observer "drill-$(hostname)" \
  >"$DRILL_OUT/watchdog.jsonl" 2>"$DRILL_OUT/watchdog.err" &
pids+=("$!")

# Healthy baseline: a full detection window with no notification.
sleep "$budget"
if [[ -s "$sink_file" ]]; then
  echo "FAIL: watchdog notified while the stack was healthy"; cat "$sink_file"; exit 1
fi

running=$(docker compose ps --status running --orphans=false --no-trunc --format '{{.ID}} {{.Service}}')
[[ -n "$running" ]] || { echo "FAIL: compose project has no running containers"; exit 1; }
declare -A service_containers=()
containers=()
while read -r id service extra; do
  [[ "$id" =~ ^[0-9a-f]{64}$ && "$service" =~ ^[a-zA-Z0-9_-]+$ && -z "$extra" ]] ||
    { echo "FAIL: invalid container record from compose"; exit 1; }
  containers+=("$id")
  service_containers[$service]=$id
done <<< "$running"

for t in "${targets[@]}"; do
  service=${t%%=*}
  host_port=${t#*=http://127.0.0.1:}
  host_port=${host_port%%/*}
  private_port=$host_port
  if [[ "$service" == frontend ]]; then private_port=80; fi
  if [[ -z "${service_containers[$service]:-}" ]] ||
    ! bindings=$(docker port "${service_containers[$service]}" "$private_port/tcp") ||
    ! grep -Fxq -e "127.0.0.1:$host_port" -e "0.0.0.0:$host_port" <<< "$bindings"; then
    echo "FAIL: $service does not publish the monitored loopback port $host_port in this compose project"
    exit 1
  fi
done

echo "Stopping the monitored stack (all running project containers)..."
stopped_at=$(date +%s%3N)
deadline=$((stopped_at + budget * 1000))
stack_stopped=1
docker stop --time 0 "${containers[@]}" >/dev/null

events_in_window() {
  [[ -f "$sink_file" ]] || { echo '[]'; return; }
  jq -Rs --arg event "$1" --argjson start "$2" --argjson end "$3" --arg names "$names_csv" '
    ($names | split(",")) as $targets
    | [split("\n")[] | fromjson? | select(.payload.event == $event)
       | .payload.target as $target | select($targets | index($target))
       | (.received_at | capture("^(?<whole>[^.]+)\\.(?<ms>[0-9]{3})Z$")
          | ((.whole + "Z" | fromdateiso8601) * 1000 + (.ms | tonumber))) as $receipt
       | select($receipt >= $start and $receipt <= $end)
       | {target: $target, receipt: $receipt}]
    | sort_by(.target, .receipt) | unique_by(.target)' "$sink_file"
}

wait_for_events() {
  local event=$1 start=$2 end=$3 pause=$4 events count
  while true; do
    events=$(events_in_window "$event" "$start" "$end") || return
    count=$(jq 'length' <<< "$events") || return
    if (( count == ${#targets[@]} || $(date +%s%3N) >= end )); then
      echo "$events"
      return
    fi
    sleep "$pause"
  done
}

losses=$(wait_for_events monitored_target_lost "$stopped_at" "$deadline" 1)
lost=$(jq 'length' <<< "$losses")
detected_after=$(jq --argjson start "$stopped_at" 'if length == 0 then null else (map(.receipt) | max - $start) / 1000 end' <<< "$losses")

echo "Restarting the monitored stack..."
restarted_at=$(date +%s%3N)
if ! docker start "${containers[@]}" >/dev/null; then
  echo "Initial container restart failed; checking captured container states"
fi
stack_stopped=0
recover_deadline=$(( $(date +%s%3N) + 180000 ))
declare -A container_states=()
while true; do
  recoveries=$(events_in_window monitored_target_recovered "$restarted_at" "$recover_deadline")
  recovered=$(jq 'length' <<< "$recoveries")
  container_states=()
  if statuses=$(docker inspect --format '{{.Id}} {{.State.Status}}' "${containers[@]}"); then
    while read -r id state; do
      if [[ "$id" =~ ^[0-9a-f]{64}$ ]]; then container_states[$id]=$state; fi
    done <<< "$statuses"
  fi
  containers_running=0
  exited=()
  for id in "${containers[@]}"; do
    case "${container_states[$id]:-}" in
      running) containers_running=$((containers_running + 1)) ;;
      exited) exited+=("$id") ;;
    esac
  done
  observed_at=$(date +%s%3N)
  if (( observed_at >= recover_deadline ||
    (recovered == ${#targets[@]} && containers_running == ${#containers[@]}) )); then break; fi
  if (( ${#exited[@]} > 0 )) && ! docker start "${exited[@]}" >/dev/null; then
    echo "Retry could not restart all exited containers"
  fi
  sleep 2
done

passed=true
misses=()
if (( lost < ${#targets[@]} )); then
  passed=false; misses+=("loss notified for $lost of ${#targets[@]} targets within ${budget}s")
fi
if (( recovered < ${#targets[@]} )); then
  passed=false; misses+=("recovery notified for $recovered of ${#targets[@]} targets")
fi
if (( containers_running < ${#containers[@]} )); then
  passed=false; misses+=("$containers_running of ${#containers[@]} captured containers running after recovery")
elif (( observed_at > recover_deadline )); then
  passed=false; misses+=("captured container state was not confirmed within the recovery window")
fi

jq -n --argjson passed "$passed" --argjson lost "$lost" --argjson recovered "$recovered" \
  --argjson targets "${#targets[@]}" --argjson budget "$budget" --argjson detected "$detected_after" \
  --argjson containers "${#containers[@]}" --argjson running "$containers_running" \
  --arg misses "$(printf '%s\n' "${misses[@]:-}")" \
  '{requirement: "OBS-29-06", passed: $passed, targets: $targets, lost_notified: $lost,
    recovered_notified: $recovered, detection_budget_seconds: $budget,
    containers_captured: $containers, containers_running: $running,
    stop_to_last_loss_seconds: $detected, misses: ($misses | split("\n") | map(select(. != "")))}' \
  | tee "$DRILL_OUT/report.json"

echo "Report: $DRILL_OUT/report.json"
[[ $passed == true ]]
