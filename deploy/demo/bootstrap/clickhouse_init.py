from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
from pathlib import Path

from config import atomic_write_text


def prepare_clickhouse_runtime(
    *,
    data_dir: Path,
    run_dir: Path,
    template_xml: Path,
    ch_password: str,
    ch_uid: int,
    ch_gid: int,
    profile_xml: Path | None = None,
) -> Path:
    """Prepare ClickHouse runtime config directory with loopback-only binding and generated auth."""
    ch_data = data_dir / "clickhouse"
    for sub in ("", "log", "tmp", "user_files", "format_schemas", "access", "caches"):
        target = ch_data / sub if sub else ch_data
        target.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":
            shutil.chown(target, user=ch_uid, group=ch_gid)

    ch_conf = run_dir / "clickhouse"
    if ch_conf.exists():
        shutil.rmtree(ch_conf)
    shutil.copytree("/etc/clickhouse-server", ch_conf)

    docker_related = ch_conf / "config.d" / "docker_related_config.xml"
    docker_related.unlink(missing_ok=True)
    shutil.copyfile(template_xml, ch_conf / "config.d" / "demo.xml")
    if profile_xml is not None:
        # config.d files merge in name order; "zz-" keeps the profile after demo.xml.
        shutil.copyfile(profile_xml, ch_conf / "config.d" / "zz-profile.xml")

    pw_sha256 = hashlib.sha256(ch_password.encode("utf-8")).hexdigest()
    users_d = ch_conf / "users.d"
    users_d.mkdir(parents=True, exist_ok=True)
    (users_d / "demo.xml").write_text(
        (
            "<clickhouse>\n"
            "  <users>\n"
            "    <default>\n"
            "      <password remove=\"1\" />\n"
            f"      <password_sha256_hex>{pw_sha256}</password_sha256_hex>\n"
            "      <networks replace=\"1\">\n"
            "        <ip>127.0.0.1/32</ip>\n"
            "        <ip>::1/128</ip>\n"
            "      </networks>\n"
            "    </default>\n"
            "  </users>\n"
            "</clickhouse>\n"
        ),
        encoding="utf-8",
    )
    if os.name == "posix":
        for root, dirs, files in os.walk(ch_conf):
            shutil.chown(root, user=ch_uid, group=ch_gid)
            for name in dirs:
                shutil.chown(Path(root) / name, user=ch_uid, group=ch_gid)
            for name in files:
                shutil.chown(Path(root) / name, user=ch_uid, group=ch_gid)
        os.chmod(users_d / "demo.xml", 0o600)

    return ch_conf / "config.xml"


def bootstrap_clickhouse(
    *,
    data_dir: Path,
    ch_password: str,
    migrations_dir: Path,
) -> None:
    """Create the observable database and apply ClickHouse SQL migrations idempotently."""
    base_cmd = [
        "clickhouse-client",
        "--host",
        "127.0.0.1",
        "--port",
        "9000",
        "--user",
        "default",
        "--password",
        ch_password,
    ]
    subprocess.run([*base_cmd, "--query", "CREATE DATABASE IF NOT EXISTS observable"], check=True)

    markers_dir = data_dir / "markers" / "clickhouse"
    markers_dir.mkdir(parents=True, exist_ok=True)

    migration_files = sorted(migrations_dir.glob("*.sql"))
    if not migration_files:
        raise RuntimeError(f"No ClickHouse migrations found in {migrations_dir}")

    for sql_file in migration_files:
        marker = markers_dir / f"{sql_file.name}.done"
        if marker.is_file():
            continue
        sql_text = sql_file.read_text(encoding="utf-8")
        subprocess.run(
            [*base_cmd, "--database", "observable", "--multiquery"],
            input=sql_text,
            text=True,
            check=True,
        )
        atomic_write_text(marker, "ok\n", mode=0o644)
