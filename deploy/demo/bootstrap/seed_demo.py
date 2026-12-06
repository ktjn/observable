from __future__ import annotations

import json
import os
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg

SEED_ROOT = Path("/opt/observable/seed")
SUPERVISION_DIR = Path("/opt/observable/demo/supervision")
for extra_path in (SEED_ROOT, SUPERVISION_DIR):
    if str(extra_path) not in sys.path:
        sys.path.insert(0, str(extra_path))

from config import atomic_write_text
from seed.inserter import Inserter
from seed.logs import LOG_COLS, generate_background_log, generate_request_log
from seed.metrics import POINT_COLS, SERIES_COLS, generate_metric_points, make_series_rows
from seed.traces import EVENT_COLS, SPAN_COLS, generate_trace
from seed.world import Operation, Service, Story, Tenant

DEMO_TENANT_ID = "00000000-0000-0000-0000-000000000002"
DEMO_DASHBOARD_ID = "30000000-0000-0000-0000-000000000001"
DEMO_PANEL_IDS = (
    "30000000-0000-0000-0000-000000000011",
    "30000000-0000-0000-0000-000000000012",
    "30000000-0000-0000-0000-000000000013",
)


def _build_demo_tenant(end_time: datetime) -> Tenant:
    profile = json.loads((SEED_ROOT / "seed" / "profiles" / "small.json").read_text(encoding="utf-8"))
    services = [
        Service(
            service_name=c["service_name"],
            service_version=c["service_version"],
            service_type=c["service_type"],
            operations=[Operation(**op) for op in c["operations"]],
            downstream=list(c["downstream"]),
            rps=max(0.15, min(float(c["rps"]) * 0.05, 0.6)),
        )
        for c in profile["service_catalog"]
    ]
    stories = [
        Story(
            story_type="latency_spike",
            service_name="order-api",
            window_start=end_time - timedelta(minutes=35),
            window_end=end_time - timedelta(minutes=15),
            params={"latency_factor": 3.5},
        ),
        Story(
            story_type="deployment",
            service_name="web-frontend",
            window_start=end_time - timedelta(minutes=25),
            window_end=end_time - timedelta(minutes=5),
            params={"new_version": "3.2.0", "error_spike_factor": 2.5},
        ),
    ]
    return Tenant(
        tenant_id=DEMO_TENANT_ID,
        name="dev-tenant",
        environment="prod",
        api_key_plaintext="",
        services=services,
        stories=stories,
    )


def _seed_postgres(pg_url: str, tenant: Tenant) -> None:
    with psycopg.connect(pg_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO control.tenants (id, name) VALUES (%s, %s) ON CONFLICT (id) DO NOTHING",
                (tenant.tenant_id, tenant.name),
            )
            for svc in tenant.services:
                cur.execute(
                    """
                    INSERT INTO alerting.slo_definitions (
                        tenant_id, service_name, environment, sli_type, target,
                        window_days, burn_rate_fast_threshold, burn_rate_slow_threshold, description
                    )
                    VALUES (%s, %s, %s, 'availability', 0.995, 30, 14.4, 1.0, %s)
                    ON CONFLICT (tenant_id, service_name, environment, sli_type) DO NOTHING
                    """,
                    (tenant.tenant_id, svc.service_name, tenant.environment, f"{svc.service_name} availability SLO"),
                )
                cur.execute(
                    """
                    INSERT INTO catalog.services (
                        tenant_id, business_name, operational_name, domain, description,
                        criticality, lifecycle, classification
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, 'live', 'internal')
                    ON CONFLICT DO NOTHING
                    """,
                    (
                        tenant.tenant_id,
                        svc.service_name.replace("-", " ").title(),
                        svc.service_name,
                        "commerce" if "order" in svc.service_name or "product" in svc.service_name else "platform",
                        f"Demo {svc.service_type} service ({svc.service_name})",
                        "critical" if svc.service_type in ("api", "frontend") else "high",
                    ),
                )
            cur.execute(
                """
                INSERT INTO control.dashboards (dashboard_id, tenant_id, name, visibility)
                VALUES (%s, %s, 'Demo Service Overview', 'public')
                ON CONFLICT (dashboard_id) DO NOTHING
                """,
                (DEMO_DASHBOARD_ID, tenant.tenant_id),
            )
            panels = [
                (DEMO_PANEL_IDS[0], "Recent Error Logs", "logs", "order-api", 0),
                (DEMO_PANEL_IDS[1], "Order API Traces", "traces", "order-api", 1),
                (DEMO_PANEL_IDS[2], "Request Volume", "metrics", "web-frontend", 2),
            ]
            for panel_id, title, kind, svc_name, pos in panels:
                cur.execute(
                    """
                    INSERT INTO control.dashboard_panels (
                        panel_id, dashboard_id, title, panel_kind, query_kind, service, position
                    )
                    VALUES (%s, %s, %s, 'query', %s, %s, %s)
                    ON CONFLICT (panel_id) DO NOTHING
                    """,
                    (panel_id, DEMO_DASHBOARD_ID, title, kind, svc_name, pos),
                )
        conn.commit()


def main() -> None:
    data_dir = Path(os.environ.get("DEMO_DATA_DIR", "/data"))
    marker = data_dir / "markers" / "demo-seeded"
    if marker.is_file():
        return

    pg_password = os.environ["DEMO_PG_PASSWORD"]
    ch_password = os.environ["DEMO_CH_PASSWORD"]
    pg_url = f"postgresql://observable:{pg_password}@127.0.0.1:5432/observable"

    end_time = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    start_time = end_time - timedelta(minutes=90)
    tenant = _build_demo_tenant(end_time)

    _seed_postgres(pg_url, tenant)

    inserter = Inserter(
        host="127.0.0.1",
        port=8123,
        user="default",
        password=ch_password,
        batch_size=5000,
    )
    try:
        existing = inserter.row_count("observable.spans", tenant.tenant_id)
        if existing == 0:
            all_series: list[list] = []
            series_by_svc: dict[str, list[list]] = {}
            for svc in tenant.services:
                rows = make_series_rows(tenant, svc)
                series_by_svc[svc.service_name] = rows
                all_series.extend(rows)
            inserter.insert_in_batches("observable.metric_series", SERIES_COLS, all_series, desc="metric_series")

            rng = random.Random(42)
            span_buf: list[list] = []
            event_buf: list[list] = []
            log_buf: list[list] = []
            point_buf: list[list] = []

            current = start_time
            while current < end_time:
                for svc in tenant.services:
                    op = rng.choice(svc.operations)
                    dt = current + timedelta(seconds=rng.uniform(0, 55))
                    sp_rows, ev_rows, trace_id, root_sid, is_error, dur_ms = generate_trace(
                        tenant, svc, op, dt, rng
                    )
                    span_buf.extend(sp_rows)
                    event_buf.extend(ev_rows)
                    log_buf.append(
                        generate_request_log(
                            tenant, svc, op, trace_id, root_sid, "ERROR" if is_error else "OK", dur_ms, dt, rng
                        )
                    )
                    if rng.random() < 0.2:
                        log_buf.append(generate_background_log(tenant, svc, current, rng))
                    point_buf.extend(
                        generate_metric_points(
                            tenant, svc, series_by_svc[svc.service_name], current, 10, rng
                        )
                    )
                current += timedelta(minutes=1)

            inserter.insert_in_batches("observable.spans", SPAN_COLS, span_buf, desc="spans")
            inserter.insert_in_batches("observable.span_events", EVENT_COLS, event_buf, desc="span_events")
            inserter.insert_in_batches("observable.logs", LOG_COLS, log_buf, desc="logs")
            inserter.insert_in_batches("observable.metric_points", POINT_COLS, point_buf, desc="metric_points")
    finally:
        inserter.close()

    atomic_write_text(marker, "ok\n", mode=0o644)


if __name__ == "__main__":
    main()
