from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

IGGY_STREAM = "observable"
# 18091, not Iggy's usual 8090: query-api already binds 127.0.0.1:8090 inside
# this single container's shared loopback namespace.
IGGY_TCP_ADDRESS = "127.0.0.1:18091"
IGGY_ROOT_USERNAME = "iggy"

PERSISTED_TOPICS = ("telemetry.raw.v1", "telemetry.normalized.v1")
REPLICATED_TOPICS = (
    "deployment.markers.v1",
    "change.markers.v1",
    "health.transitions.v1",
    "alerting.state.v1",
    "telemetry.watermarks.v1",
)
SERVICE_STREAM_PERMISSIONS = {
    "observable_ingest": "read_stream,read_topics,send_messages,poll_messages",
    "observable_process": "read_stream,read_topics,send_messages,poll_messages",
    "observable_store": "read_stream,read_topics,send_messages,poll_messages",
    "observable_control": "read_stream,read_topics,send_messages",
    "observable_health": "read_stream,read_topics,send_messages",
    "observable_alerting": "read_stream,read_topics,send_messages",
    "observable_query": "read_stream,read_topics,poll_messages",
}


def prepare_iggy_dirs(data_dir: Path, iggy_uid: int, iggy_gid: int) -> None:
    iggy_root = data_dir / "iggy"
    iggy_root.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        shutil.chown(iggy_root, user=iggy_uid, group=iggy_gid)


def _iggy(*args: str, password: str) -> str:
    res = subprocess.run(
        ["iggy", "--tcp-server-address", IGGY_TCP_ADDRESS, *args],
        env={**os.environ, "IGGY_USERNAME": IGGY_ROOT_USERNAME, "IGGY_PASSWORD": password},
        text=True,
        capture_output=True,
    )
    return res.stdout + res.stderr


def _run_iggy(*args: str, password: str) -> None:
    subprocess.run(
        ["iggy", "--tcp-server-address", IGGY_TCP_ADDRESS, *args],
        env={**os.environ, "IGGY_USERNAME": IGGY_ROOT_USERNAME, "IGGY_PASSWORD": password},
        check=True,
        text=True,
        capture_output=True,
    )


def _ensure_topic(topic: str, durability: str, *, password: str) -> None:
    if "| Topic id" in _iggy("topic", "get", IGGY_STREAM, topic, password=password):
        return
    args = ["topic", "create"]
    if durability == "persisted":
        args += ["--durability", "persisted", "--consumer-offset-durability", "persisted"]
    args += [IGGY_STREAM, topic, "1", "none"]
    _run_iggy(*args, password=password)


def bootstrap_iggy_stream(root_password: str, service_passwords: dict[str, str]) -> None:
    """Create the observable stream, its topics, and per-service users idempotently."""
    if "| Stream ID" not in _iggy("stream", "get", IGGY_STREAM, password=root_password):
        _run_iggy("stream", "create", IGGY_STREAM, password=root_password)

    stream_id = None
    for line in _iggy("stream", "get", IGGY_STREAM, password=root_password).splitlines():
        if "Stream ID" in line:
            digits = "".join(ch for ch in line.split("|")[2] if ch.isdigit())
            if digits:
                stream_id = digits
                break
    if not stream_id:
        raise RuntimeError(f"Failed to parse Iggy stream ID for '{IGGY_STREAM}'")

    for topic in PERSISTED_TOPICS:
        _ensure_topic(topic, "persisted", password=root_password)
    for topic in REPLICATED_TOPICS:
        _ensure_topic(topic, "replicated", password=root_password)

    for username, perms in SERVICE_STREAM_PERMISSIONS.items():
        if "| User ID" in _iggy("user", "get", username, password=root_password):
            continue
        _run_iggy(
            "user",
            "create",
            username,
            service_passwords[username],
            "--stream-permissions",
            f"{stream_id}:{perms}",
            password=root_password,
        )
