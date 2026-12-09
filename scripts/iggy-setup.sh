#!/usr/bin/env sh
set -eu

IGGY_TCP_SERVER_ADDRESS="${IGGY_TCP_SERVER_ADDRESS:-iggy:8090}"
IGGY_USERNAME="${IGGY_USERNAME:-${IGGY_ROOT_USERNAME:-iggy}}"
IGGY_PASSWORD="${IGGY_PASSWORD:-${IGGY_ROOT_PASSWORD:-iggy}}"
IGGY_STREAM="${IGGY_STREAM:-observable}"

iggy_cmd() {
  IGGY_USERNAME="$IGGY_USERNAME" IGGY_PASSWORD="$IGGY_PASSWORD" \
    iggy --tcp-server-address "$IGGY_TCP_SERVER_ADDRESS" "$@"
}

ready=0
i=1
while [ "$i" -le 30 ]; do
  if iggy_cmd ping >/dev/null 2>&1; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "ERROR: Apache Iggy at $IGGY_TCP_SERVER_ADDRESS did not become reachable within 30s" >&2
  exit 1
fi

if ! iggy_cmd stream get "$IGGY_STREAM" 2>&1 | grep -q "| Stream ID"; then
  iggy_cmd stream create "$IGGY_STREAM"
fi

STREAM_ID="$(iggy_cmd stream get "$IGGY_STREAM" | awk -F'|' '/Stream ID/ { gsub(/[^0-9]/, "", $3); print $3; exit }')"
if [ -z "$STREAM_ID" ]; then
  echo "ERROR: Failed to parse stream ID for '$IGGY_STREAM'" >&2
  exit 1
fi

ensure_topic() {
  topic="$1"
  durability="$2"
  if ! iggy_cmd topic get "$IGGY_STREAM" "$topic" 2>&1 | grep -q "| Topic id"; then
    if [ "$durability" = "persisted" ]; then
      iggy_cmd topic create \
        --durability persisted \
        --consumer-offset-durability persisted \
        "$IGGY_STREAM" "$topic" 1 none
    else
      iggy_cmd topic create "$IGGY_STREAM" "$topic" 1 none
    fi
  fi
}

ensure_topic "telemetry.raw.v1" "persisted"
ensure_topic "telemetry.normalized.v1" "persisted"
ensure_topic "deployment.markers.v1" "replicated"
ensure_topic "change.markers.v1" "replicated"
ensure_topic "health.transitions.v1" "replicated"
ensure_topic "alerting.state.v1" "replicated"
ensure_topic "telemetry.watermarks.v1" "replicated"

ensure_user() {
  username="$1"
  password="$2"
  perms="$3"
  if ! iggy_cmd user get "$username" 2>&1 | grep -q "| User ID"; then
    iggy_cmd user create "$username" "$password" --stream-permissions "${STREAM_ID}:${perms}"
  fi
}

ensure_user "observable_ingest" "${IGGY_INGEST_PASSWORD:-observable_ingest}" "read_stream,read_topics,send_messages,poll_messages"
ensure_user "observable_process" "${IGGY_PROCESS_PASSWORD:-observable_process}" "read_stream,read_topics,send_messages,poll_messages"
ensure_user "observable_store" "${IGGY_STORE_PASSWORD:-observable_store}" "read_stream,read_topics,send_messages,poll_messages"
ensure_user "observable_control" "${IGGY_CONTROL_PASSWORD:-observable_control}" "read_stream,read_topics,send_messages"
ensure_user "observable_health" "${IGGY_HEALTH_PASSWORD:-observable_health}" "read_stream,read_topics,send_messages"
ensure_user "observable_alerting" "${IGGY_ALERTING_PASSWORD:-observable_alerting}" "read_stream,read_topics,send_messages"
ensure_user "observable_query" "${IGGY_QUERY_PASSWORD:-observable_query}" "read_stream,read_topics,poll_messages"

echo "Apache Iggy setup complete (stream=$IGGY_STREAM id=$STREAM_ID)"
