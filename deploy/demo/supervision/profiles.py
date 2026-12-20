"""Runtime profiles for the single-container distribution.

`default` keeps the evaluation behaviour. `pi` targets a Raspberry Pi 5 (8 GB)
that also drives a display: it bounds memory and cuts disk writes that do not
come from telemetry (ADR-051, docs/raspberry-pi.md).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Mapping


@dataclass(frozen=True)
class IggyTopicRetention:
    segment_size: str
    max_topic_size: str
    message_expiry: str


@dataclass(frozen=True)
class RuntimeProfile:
    name: str
    clickhouse_overlay: str | None = None
    iggy_env: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))
    storage_writer_env: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))
    iggy_retention: IggyTopicRetention | None = None


_PROFILES = {
    "default": RuntimeProfile(name="default"),
    "pi": RuntimeProfile(
        name="pi",
        clickhouse_overlay="clickhouse-pi.xml",
        iggy_env=MappingProxyType({"IGGY_MEMORY_POOL_SIZE": "512 MiB"}),
        storage_writer_env=MappingProxyType(
            {
                # Fewer, larger inserts mean fewer ClickHouse parts to write and merge.
                "STORAGE_WRITER_FLUSH_INTERVAL_MS": "10000",
                # The span DELETE mutation rewrites parts; once a day is enough at home volume.
                "RETENTION_CHECK_INTERVAL_SECONDS": "86400",
            }
        ),
        iggy_retention=IggyTopicRetention(
            segment_size="16MiB",
            max_topic_size="256MiB",
            message_expiry="1day",
        ),
    ),
}


def runtime_profile(name: str) -> RuntimeProfile:
    return _PROFILES[name]
