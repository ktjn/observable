from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

REQUIRED_TOPICS = (
    "telemetry.raw.v1",
    "telemetry.normalized.v1",
    "deployment.markers.v1",
    "change.markers.v1",
    "health.transitions.v1",
    "alerting.state.v1",
)


def prepare_redpanda_dirs(data_dir: Path, rp_uid: int, rp_gid: int) -> None:
    rp_root = data_dir / "redpanda"
    for sub in ("data", "coredump"):
        target = rp_root / sub
        target.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":
            shutil.chown(target, user=rp_uid, group=rp_gid)
    if os.name == "posix":
        shutil.chown(rp_root, user=rp_uid, group=rp_gid)


def bootstrap_redpanda_topics() -> None:
    """Create all required Redpanda topics idempotently."""
    existing_proc = subprocess.run(
        ["rpk", "topic", "list", "--brokers", "127.0.0.1:9092"],
        check=True,
        text=True,
        capture_output=True,
    )
    existing = {
        line.split()[0]
        for line in existing_proc.stdout.splitlines()[1:]
        if line.strip()
    }
    for topic in REQUIRED_TOPICS:
        if topic in existing:
            continue
        subprocess.run(
            ["rpk", "topic", "create", topic, "--brokers", "127.0.0.1:9092"],
            check=True,
            text=True,
            capture_output=True,
        )
