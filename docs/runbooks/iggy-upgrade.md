# Apache Iggy Upgrade Runbook

**Incident class:** planned maintenance — upgrading the Apache Iggy broker and/or the `iggy` Rust client crate

Apache Iggy is pre-1.0 (ADR-050): the server image and the `iggy` crate are pinned and upgraded together (Renovate's `iggy` group never automerges), and there is no guaranteed on-disk compatibility across minor versions. The documented upgrade path is drain-and-wipe, not an in-place rolling upgrade. The queue holds only in-flight data — `telemetry.raw.v1` and `telemetry.normalized.v1` are the durable buffer between ingest and storage, not a system of record — so wiping it is safe once drained.

## When to use this runbook

Use this runbook when a Renovate PR (or manual bump) changes the `apache/iggy` server image tag and/or the `iggy` crate version, for any environment running the broker: Docker Compose, the `observable-infra` Helm chart, or `kind`.

## Procedure (Kubernetes / Helm)

1. **Stop ingest** so no new messages are written to `telemetry.raw.v1`:
   ```bash
   kubectl scale -n observable deploy/ingest-gateway --replicas=0
   ```
2. **Drain consumers to zero lag.** For each durable consumer group, compare the partition's current offset to the group's committed offset:
   ```bash
   kubectl exec -n observable -it statefulset/iggy -- iggy --tcp-server-address 127.0.0.1:8090 -u "$IGGY_ROOT_USERNAME" -p "$IGGY_ROOT_PASSWORD" topic get observable telemetry.raw.v1
   kubectl exec -n observable -it statefulset/iggy -- iggy --tcp-server-address 127.0.0.1:8090 -u "$IGGY_ROOT_USERNAME" -p "$IGGY_ROOT_PASSWORD" consumer-offset get stream-processor observable telemetry.raw.v1 0 --kind consumer-group
   kubectl exec -n observable -it statefulset/iggy -- iggy --tcp-server-address 127.0.0.1:8090 -u "$IGGY_ROOT_USERNAME" -p "$IGGY_ROOT_PASSWORD" topic get observable telemetry.normalized.v1
   kubectl exec -n observable -it statefulset/iggy -- iggy --tcp-server-address 127.0.0.1:8090 -u "$IGGY_ROOT_USERNAME" -p "$IGGY_ROOT_PASSWORD" consumer-offset get storage-writer observable telemetry.normalized.v1 0 --kind consumer-group
   ```
   Repeat until each partition's current offset equals the consumer group's committed offset (lag 0). `stream-processor` and `storage-writer` keep running during this step — they are what drains the backlog.
3. Once both groups are at zero lag, stop the remaining consumers:
   ```bash
   kubectl scale -n observable deploy/stream-processor deploy/storage-writer --replicas=0
   ```
4. **Wipe the data directory.** Scale the broker to zero, then delete its PVC (the StatefulSet's `datadir` volume claim):
   ```bash
   kubectl scale -n observable statefulset/iggy --replicas=0
   kubectl delete pvc -n observable datadir-iggy-0
   ```
5. **Upgrade.** Bump `iggy.image.tag` in `charts/observable-infra/values.yaml` (or via `--set`) to the new server version, and the `iggy` crate version in `Cargo.toml`/`Cargo.lock` to the matching client version, in the same change — they are pinned together.
   ```bash
   helm upgrade --install observable-infra charts/observable-infra --namespace observable --reuse-values --set iggy.image.tag=<new-tag>
   ```
6. **Recreate topics.** Rerun the `iggy-setup` provisioning Job to recreate the stream, both telemetry topics with `persisted` durability, and the per-service users:
   ```bash
   kubectl wait -n observable --for=condition=ready pod -l app.kubernetes.io/name=iggy --timeout=120s
   JOB_NAME="iggy-setup-upgrade-$(date +%s)"
   kubectl create job --from=job/iggy-setup -n observable "$JOB_NAME"
   kubectl wait -n observable --for=condition=complete "job/$JOB_NAME" --timeout=120s
   ```
7. **Restart.** Scale ingest, stream-processor, and storage-writer back up (deploy the new `iggy` crate version to these services at the same time, per step 5):
   ```bash
   kubectl scale -n observable deploy/ingest-gateway deploy/stream-processor deploy/storage-writer --replicas=1
   ```

## Procedure (Docker Compose)

1. Stop ingest: `docker compose stop ingest-gateway`.
2. Drain: watch `docker compose logs -f stream-processor storage-writer` until both report no pending work; there is no separate lag query without `kubectl exec` equivalents for this script-driven setup.
3. Stop remaining consumers: `docker compose stop stream-processor storage-writer`.
4. Wipe: `docker compose stop iggy && docker volume rm "$(docker volume ls -q --filter name=iggy_data)"` (the compose-project-prefixed form of the `iggy_data` named volume in `docker-compose.yml`).
5. Bump the `apache/iggy` tag in `docker-compose.yml` and the `iggy` crate version in `Cargo.toml`/`Cargo.lock` together.
6. `docker compose up -d iggy iggy-setup` to restart the broker and rerun provisioning.
7. `docker compose up -d ingest-gateway stream-processor storage-writer`.

## Verify

1. Confirm all topics exist with the expected durability:
   ```bash
   kubectl exec -n observable -it statefulset/iggy -- iggy --tcp-server-address 127.0.0.1:8090 -u "$IGGY_ROOT_USERNAME" -p "$IGGY_ROOT_PASSWORD" topic get observable telemetry.raw.v1
   ```
   `durability` and `consumer_offset_durability` must read `persisted` for `telemetry.raw.v1` and `telemetry.normalized.v1`.
2. Send a test trace through `ingest-gateway` and confirm it is queryable from `query-api` within a few seconds (same check as [the ingest pipeline runbook](ingest-queue-failure.md#restore-and-verify)).

## Rollback

There is no forward-compatible rollback once new-version data has been written: if the upgrade fails, revert the image tag and crate version together and repeat this procedure (wipe is required again, since the failed upgrade's data directory is not guaranteed readable by the older version either).
