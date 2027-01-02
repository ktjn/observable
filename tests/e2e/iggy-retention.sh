#!/usr/bin/env bash
set -euo pipefail

chart=charts/observable-infra
render() {
  helm template infra "$chart" --show-only templates/iggy-setup.yaml "$@" |
    sed -n '/^              set -eu/,$ { s/^              //; p; }'
}

install=$(render)
upgrade=$(render --is-upgrade --set infraSetup.iggy.maxTopicSize=32MiB --set infraSetup.iggy.messageExpiry=2days \
  --set-json '{"infraSetup":{"iggy":{"topics":{"telemetry.raw.v1":{"messageExpiry":"2sec"}}}}}')
helm template infra "$chart" --show-only templates/iggy-setup.yaml --is-upgrade | grep -q 'post-upgrade'
image=$(helm template infra "$chart" --show-only templates/iggy-setup.yaml | awk -F'"' '/image:/ {print $2; exit}')
{
  cat <<'SETUP'
set -eu
export IGGY_ROOT_USERNAME=iggy IGGY_ROOT_PASSWORD=$(cat /proc/sys/kernel/random/uuid)
iggy-server >/dev/null &
export IGGY_USERNAME="$IGGY_ROOT_USERNAME" IGGY_PASSWORD="$IGGY_ROOT_PASSWORD"
export IGGY_TCP_SERVER_ADDRESS=127.0.0.1:8090 IGGY_STREAM=observable
for role in INGEST PROCESS STORE CONTROL HEALTH ALERTING QUERY; do
  export "IGGY_${role}_PASSWORD=$(cat /proc/sys/kernel/random/uuid)"
done
sleep 2
iggy --tcp-server-address "$IGGY_TCP_SERVER_ADDRESS" --tcp-reconnection-max-retries 1 ping
iggy stream create "$IGGY_STREAM"
iggy topic create "$IGGY_STREAM" change.markers.v1 1 none
SETUP
  printf '%s\n' "$install"
  cat <<'CHECK'
check_limits() {
  info=$(iggy_cmd topic get "$IGGY_STREAM" "$1")
  echo "$info" | grep -Eq "max_topic_size +\\| +$2 "
  echo "$info" | grep -Eq "message_expiry +\\| +$3 "
}
check_limits telemetry.raw.v1 67108864 86400000000
check_limits alerting.state.v1 67108864 86400000000
check_limits change.markers.v1 1073741824 86400000000
CHECK
  printf '%s\n' "$upgrade"
  cat <<'CHECK'
check_limits telemetry.raw.v1 33554432 2000000
check_limits alerting.state.v1 33554432 172800000000
check_limits change.markers.v1 1073741824 172800000000
for batch in 1 2 3 4 5; do
  head -c 9000000 /dev/zero | tr '\0' a | fold -w 32768 | iggy_cmd message send "$IGGY_STREAM" telemetry.raw.v1
done
for attempt in $(seq 1 30); do
  used=$(du -sk local_data/streams/0/topics/1 | awk '{print $1}')
  echo "telemetry.raw.v1 uses $used KiB"
  if [ "$used" -lt 32768 ]; then
    exit 0
  fi
  sleep 1
done
exit 1
CHECK
} | tr -d '\r' | MSYS_NO_PATHCONV=1 docker run --rm -i --security-opt seccomp=deploy/iggy/iggy-seccomp.json \
  -e IGGY_SHARDING_CPU_ALLOCATION=1 -e IGGY_NODE_ADVERTISED_ADDRESS=localhost \
  -e IGGY_QUIC_ENABLED=false -e IGGY_WEBSOCKET_ENABLED=false -e IGGY_DATA_MAINTENANCE_MESSAGES_INTERVAL=1s \
  --entrypoint /bin/sh "$image"
