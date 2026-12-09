#!/bin/bash
set -euo pipefail
# Apply ClickHouse, PostgreSQL, and Apache Iggy migrations/setup
docker compose run --rm clickhouse-setup
docker compose run --rm postgres-setup
docker compose run --rm iggy-setup
