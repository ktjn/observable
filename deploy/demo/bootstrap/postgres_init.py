from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from config import DemoSecrets

_FIXED_DEV_KEY_HASHES = (
    "e18f3d8fb3eb31a042e4a55877e0276960294d0980b8076efaac30dabdbbf67b",
    "5cc0e90452dcc39f43c2b3d95048ef0067ccd862cb5c61e2e12cce10bdd53d8e",
    "48163672d1d8365582dfca2d833851ebcba12bf0a6faa4fe509402e28532b53c",
    "030125c5cc858af2101f76252b43d2584542ed00525857398835e21e91d126c7",
)


def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def ensure_postgres_initialized(
    data_dir: Path,
    run_dir: Path,
    pg_admin_password: str,
    pg_uid: int,
    pg_gid: int,
) -> Path:
    """Initialize PostgreSQL cluster on first start with loopback-only settings."""
    pg_data = data_dir / "postgres"
    pg_data.mkdir(parents=True, exist_ok=True)
    pg_run = Path("/run/postgresql")
    pg_run.mkdir(parents=True, exist_ok=True)

    if os.name == "posix":
        shutil.chown(pg_data, user=pg_uid, group=pg_gid)
        os.chmod(pg_data, 0o700)
        shutil.chown(pg_run, user=pg_uid, group=pg_gid)
        os.chmod(pg_run, 0o2775)

    if not (pg_data / "PG_VERSION").is_file():
        pw_fd, pw_tmp = tempfile.mkstemp(dir=run_dir, prefix=".pg-init-")
        try:
            with os.fdopen(pw_fd, "w", encoding="utf-8") as handle:
                handle.write(pg_admin_password)
            if os.name == "posix":
                shutil.chown(pw_tmp, user=pg_uid, group=pg_gid)
                os.chmod(pw_tmp, 0o600)
            subprocess.run(
                [
                    "gosu",
                    "postgres",
                    "/usr/lib/postgresql/19/bin/initdb",
                    "-D",
                    str(pg_data),
                    "--username=observable",
                    f"--pwfile={pw_tmp}",
                    "--auth=scram-sha-256",
                    "--encoding=UTF8",
                ],
                check=True,
                stdout=subprocess.DEVNULL,
            )
        finally:
            Path(pw_tmp).unlink(missing_ok=True)

    auto_conf = pg_data / "postgresql.auto.conf"
    auto_conf.write_text(
        "\n".join(
            [
                "listen_addresses = '127.0.0.1'",
                "port = 5432",
                "max_connections = 150",
                "shared_buffers = '128MB'",
                "unix_socket_directories = '/run/postgresql'",
                "log_min_messages = 'warning'",
                "",
            ]
        ),
        encoding="utf-8",
    )
    if os.name == "posix":
        shutil.chown(auto_conf, user=pg_uid, group=pg_gid)
        os.chmod(auto_conf, 0o600)

    return pg_data


def _psql(
    env: dict[str, str],
    *,
    database: str,
    sql: str | None = None,
    file_path: Path | None = None,
    tuples_only: bool = False,
) -> str:
    cmd = ["psql", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "5432", "-U", "observable", "-d", database]
    if tuples_only:
        cmd.extend(["-qAt"])
    if file_path is not None:
        cmd.extend(["-f", str(file_path)])
    elif sql is not None:
        cmd.extend(["-c", sql])
    res = subprocess.run(cmd, env=env, check=True, text=True, capture_output=True)
    return res.stdout.strip()


def _sql_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def bootstrap_postgres(
    *,
    data_dir: Path,
    secrets: DemoSecrets,
    migrations_dir: Path,
    health_creds_script: Path,
) -> None:
    """Create databases, run ordered idempotent migrations, rotate passwords, and provision keys."""
    env = {**os.environ, "PGPASSWORD": secrets.pg_admin_password}

    for db_name in ("observable", "zitadel"):
        exists = _psql(
            env,
            database="postgres",
            sql=f"SELECT 1 FROM pg_database WHERE datname = {_sql_literal(db_name)}",
            tuples_only=True,
        )
        if exists != "1":
            _psql(env, database="postgres", sql=f'CREATE DATABASE "{db_name}" OWNER observable')

    _psql(
        env,
        database="observable",
        sql=(
            "CREATE TABLE IF NOT EXISTS public._demo_applied_migrations ("
            "filename TEXT PRIMARY KEY, "
            "applied_at TIMESTAMPTZ NOT NULL DEFAULT now()"
            ");"
        ),
    )

    applied_raw = _psql(
        env,
        database="observable",
        sql="SELECT filename FROM public._demo_applied_migrations ORDER BY filename",
        tuples_only=True,
    )
    applied = {line.strip() for line in applied_raw.splitlines() if line.strip()}

    migration_files = sorted(migrations_dir.glob("*.sql"))
    if not migration_files:
        raise RuntimeError(f"No PostgreSQL migrations found in {migrations_dir}")

    for sql_file in migration_files:
        if sql_file.name in applied:
            continue
        _psql(env, database="observable", file_path=sql_file)
        _psql(
            env,
            database="observable",
            sql=(
                "INSERT INTO public._demo_applied_migrations (filename) "
                f"VALUES ({_sql_literal(sql_file.name)}) ON CONFLICT DO NOTHING"
            ),
        )

    role_passwords = {
        "observable_auth": secrets.pg_auth_password,
        "observable_control": secrets.pg_control_password,
        "observable_alerting": secrets.pg_alerting_password,
        "observable_catalog": secrets.pg_catalog_password,
        "observable_health": secrets.pg_health_password,
        "observable_response": secrets.pg_response_password,
        "observable_assist": secrets.pg_assist_password,
    }
    role_stmts = [
        f"ALTER ROLE {role} WITH PASSWORD {_sql_literal(pw)};"
        for role, pw in role_passwords.items()
    ]
    _psql(env, database="observable", sql=" ".join(role_stmts))

    fixed_list = ", ".join(_sql_literal(h) for h in _FIXED_DEV_KEY_HASHES)
    keys = [
        ("00000000-0000-0000-0000-000000000001", secrets.demo_self_obs_api_key, "observable-internal", "observable", "member"),
        ("00000000-0000-0000-0000-000000000002", secrets.demo_ingest_api_key, "demo-ingest-key", "prod", "member"),
        ("00000000-0000-0000-0000-000000000002", secrets.demo_viewer_api_key, "demo-viewer-key", "prod", "viewer"),
    ]
    key_stmts = [f"DELETE FROM auth.api_keys WHERE key_hash IN ({fixed_list});"]
    for tenant_id, plaintext, name, env_name, role in keys:
        digest = _sha256_hex(plaintext)
        key_stmts.append(
            "INSERT INTO auth.api_keys (tenant_id, key_hash, name, environment, role) "
            f"VALUES ({_sql_literal(tenant_id)}, {_sql_literal(digest)}, {_sql_literal(name)}, "
            f"{_sql_literal(env_name)}, {_sql_literal(role)}) ON CONFLICT (key_hash) DO NOTHING;"
        )
    _psql(env, database="observable", sql=" ".join(key_stmts))

    health_creds_file = data_dir / "secrets" / "health-worker.json"
    existing_health_creds: dict[str, str] = {}
    if health_creds_file.is_file():
        existing_health_creds = json.loads(health_creds_file.read_text(encoding="utf-8"))
    missing_tenants = [
        tenant_id
        for tenant_id in (
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
        )
        if tenant_id not in existing_health_creds
    ]
    if missing_tenants:
        admin_url = f"postgres://observable:{secrets.pg_admin_password}@127.0.0.1:5432/observable"
        cred_env = {**os.environ, "HEALTH_WORKER_ADMIN_DATABASE_URL": admin_url}
        for tenant_id in missing_tenants:
            subprocess.run(
                [
                    "python3",
                    str(health_creds_script),
                    "issue",
                    "--tenant",
                    tenant_id,
                    "--file",
                    str(health_creds_file),
                    "--ttl-days",
                    "365",
                ],
                env=cred_env,
                check=True,
                stdout=subprocess.DEVNULL,
            )
            subprocess.run(
                [
                    "python3",
                    str(health_creds_script),
                    "revoke",
                    "--tenant",
                    tenant_id,
                    "--keep-file",
                    str(health_creds_file),
                ],
                env=cred_env,
                check=True,
                stdout=subprocess.DEVNULL,
            )
        if os.name == "posix":
            os.chmod(health_creds_file, 0o600)
