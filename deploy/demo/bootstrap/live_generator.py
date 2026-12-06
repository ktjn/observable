from __future__ import annotations

import json
import os
import random
import signal
import sys
import time
import urllib.error
import urllib.request

_RUNNING = True


def _on_term(_signum: int, _frame: object) -> None:
    global _RUNNING
    _RUNNING = False


def _post_otlp(path: str, token: str, payload: dict) -> None:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:4318{path}",
        data=data,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5):
            pass
    except urllib.error.URLError:
        pass


def main() -> int:
    signal.signal(signal.SIGTERM, _on_term)
    signal.signal(signal.SIGINT, _on_term)

    token = os.environ["DEMO_INGEST_API_KEY"]
    interval_s = float(os.environ.get("DEMO_LIVE_INTERVAL_SECONDS", "5.0"))
    services = ("order-api", "product-api", "web-frontend")
    rng = random.Random()

    while _RUNNING:
        now_ns = time.time_ns()
        end_ns = now_ns + rng.randint(5_000_000, 80_000_000)
        svc = rng.choice(services)
        trace_id = f"{rng.getrandbits(128):032x}"
        span_id = f"{rng.getrandbits(64):016x}"
        is_err = rng.random() < 0.05

        _post_otlp(
            "/v1/traces",
            token,
            {
                "resourceSpans": [
                    {
                        "resource": {
                            "attributes": [{"key": "service.name", "value": {"stringValue": svc}}]
                        },
                        "scopeSpans": [
                            {
                                "spans": [
                                    {
                                        "traceId": trace_id,
                                        "spanId": span_id,
                                        "name": "GET /health-check",
                                        "startTimeUnixNano": str(now_ns),
                                        "endTimeUnixNano": str(end_ns),
                                        "status": {"code": 2 if is_err else 1},
                                    }
                                ]
                            }
                        ],
                    }
                ]
            },
        )
        _post_otlp(
            "/v1/logs",
            token,
            {
                "resourceLogs": [
                    {
                        "resource": {
                            "attributes": [{"key": "service.name", "value": {"stringValue": svc}}]
                        },
                        "scopeLogs": [
                            {
                                "logRecords": [
                                    {
                                        "timeUnixNano": str(now_ns),
                                        "severityNumber": 17 if is_err else 9,
                                        "body": {"stringValue": f"demo live request trace={trace_id}"},
                                        "traceId": trace_id,
                                        "spanId": span_id,
                                    }
                                ]
                            }
                        ],
                    }
                ]
            },
        )
        _post_otlp(
            "/v1/metrics",
            token,
            {
                "resourceMetrics": [
                    {
                        "resource": {
                            "attributes": [{"key": "service.name", "value": {"stringValue": svc}}]
                        },
                        "scopeMetrics": [
                            {
                                "metrics": [
                                    {
                                        "name": "http.server.request_count",
                                        "sum": {
                                            "dataPoints": [
                                                {"asDouble": 1.0, "timeUnixNano": str(now_ns)}
                                            ],
                                            "aggregationTemporality": 1,
                                            "isMonotonic": True,
                                        },
                                    }
                                ]
                            }
                        ],
                    }
                ]
            },
        )

        slept = 0.0
        while _RUNNING and slept < interval_s:
            step = min(0.5, interval_s - slept)
            time.sleep(step)
            slept += step

    return 0


if __name__ == "__main__":
    sys.exit(main())
