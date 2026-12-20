from __future__ import annotations

import os
import pwd
import shutil
import socket
import subprocess
import sys
import urllib.request
from pathlib import Path

DEMO_ROOT = Path("/opt/observable/demo")
SUPERVISION_DIR = DEMO_ROOT / "supervision"
BOOTSTRAP_DIR = DEMO_ROOT / "bootstrap"
for path in (SUPERVISION_DIR, BOOTSTRAP_DIR):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from clickhouse_init import bootstrap_clickhouse, prepare_clickhouse_runtime
from config import (
    ConfigError,
    DataLockError,
    DemoConfig,
    DemoSecrets,
    SecretRedactor,
    VolumeCompatibilityError,
    acquire_data_lock,
    ensure_volume_format,
    load_or_create_secrets,
    parse_demo_config,
)
from iggy_init import IGGY_ROOT_USERNAME, bootstrap_iggy_stream, prepare_iggy_dirs
from postgres_init import bootstrap_postgres, ensure_postgres_initialized
from process_manager import ProcessManager, ProcessSpec, StartupError
from profiles import RuntimeProfile, runtime_profile
from zitadel_bootstrap import bootstrap_zitadel_oidc, prepare_zitadel_config

REQUIRED_EXECUTABLES = (
    "/usr/local/bin/auth-service",
    "/usr/local/bin/ingest-gateway",
    "/usr/local/bin/stream-processor",
    "/usr/local/bin/storage-writer",
    "/usr/local/bin/query-api",
    "/usr/local/bin/admin-service",
    "/usr/local/bin/alert-evaluator",
    "/usr/local/bin/catalog-service",
    "/usr/local/bin/health-service",
    "/usr/lib/postgresql/19/bin/postgres",
    "/usr/lib/postgresql/19/bin/initdb",
    "/usr/bin/psql",
    "/usr/bin/pg_isready",
    "/usr/bin/clickhouse-server",
    "/usr/bin/clickhouse-client",
    "/usr/local/bin/iggy-server",
    "/usr/local/bin/iggy",
    "/app/zitadel",
    "/usr/sbin/nginx",
    "/usr/bin/python3",
    "/usr/bin/curl",
    "/usr/bin/jq",
    "/usr/bin/openssl",
)


def _verify_inventory() -> None:
    missing = [exe for exe in REQUIRED_EXECUTABLES if not os.access(exe, os.X_OK)]
    if missing:
        raise RuntimeError(f"Missing required executables in demo image: {', '.join(missing)}")
    if not Path("/usr/share/nginx/html/index.html").is_file():
        raise RuntimeError("Missing production frontend assets at /usr/share/nginx/html/index.html")
    if not Path("/proto/otlp").is_dir():
        raise RuntimeError("Missing OTLP proto definitions at /proto/otlp")


def _http_ready(url: str, *, host_header: str | None = None) -> bool:
    req = urllib.request.Request(url, method="GET")
    if host_header:
        req.add_header("Host", host_header)
    try:
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def _tcp_ready(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=1.0):
            return True
    except OSError:
        return False


def _pg_ready() -> bool:
    res = subprocess.run(
        ["pg_isready", "-h", "127.0.0.1", "-p", "5432", "-U", "observable"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def _iggy_ready() -> bool:
    res = subprocess.run(
        ["iggy", "--tcp-server-address", "127.0.0.1:18091", "ping"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def _uid_gid(username: str) -> tuple[int, int]:
    entry = pwd.getpwnam(username)
    return entry.pw_uid, entry.pw_gid


def _render_nginx_conf(run_dir: Path) -> Path:
    www_uid, www_gid = _uid_gid("www-data")
    for sub in ("nginx-client-body", "nginx-proxy", "nginx-fastcgi", "nginx-uwsgi", "nginx-scgi"):
        d = run_dir / sub
        d.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":
            shutil.chown(d, user=www_uid, group=www_gid)
    template = (DEMO_ROOT / "config" / "nginx.conf.template").read_text(encoding="utf-8")
    nginx_conf = run_dir / "nginx.conf"
    nginx_conf.write_text(
        "\n".join(
            [
                "user www-data;",
                "worker_processes auto;",
                "pid /run/observable/nginx.pid;",
                "events { worker_connections 1024; }",
                "http {",
                "    include /etc/nginx/mime.types;",
                "    default_type application/octet-stream;",
                "    sendfile on;",
                "    keepalive_timeout 65;",
                "    access_log off;",
                "    error_log /dev/stderr warn;",
                "    client_body_temp_path /run/observable/nginx-client-body;",
                "    proxy_temp_path /run/observable/nginx-proxy;",
                "    fastcgi_temp_path /run/observable/nginx-fastcgi;",
                "    uwsgi_temp_path /run/observable/nginx-uwsgi;",
                "    scgi_temp_path /run/observable/nginx-scgi;",
                template,
                "}",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return nginx_conf


def _common_service_env(cfg: DemoConfig, secrets: DemoSecrets) -> dict[str, str]:
    rust_level = {"error": "error", "warn": "warn", "info": "info", "debug": "debug"}[cfg.log_level]
    return {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "OBSERVABLE_ENV": "dev",
        "RUST_LOG": rust_level,
        "OBSERVABLE_SELF_OBSERVABILITY_MODE": "self",
        "OBSERVABLE_SELF_OBSERVABILITY_OTLP_ENDPOINT": "http://127.0.0.1:4317",
        "OBSERVABLE_SELF_OBSERVABILITY_BEARER_TOKEN": secrets.demo_self_obs_api_key,
        "CLICKHOUSE_URL": "http://127.0.0.1:8123",
        "CLICKHOUSE_USER": "default",
        "CLICKHOUSE_PASSWORD": secrets.ch_password,
        "IGGY_STREAM": "observable",
        "AUTH_SERVICE_URL": "http://127.0.0.1:4319",
        "ADMIN_SERVICE_URL": "http://127.0.0.1:4324",
        "ALERT_EVALUATOR_URL": "http://127.0.0.1:4322",
        "CATALOG_URL": "http://127.0.0.1:4325",
        "HEALTH_URL": "http://127.0.0.1:4326",
        "INTERNAL_SERVICE_TOKEN": secrets.internal_service_token,
        "INGEST_TOPIC": "telemetry.raw.v1",
        "NORMALIZED_TOPIC": "telemetry.normalized.v1",
        "DEPLOYMENT_MARKERS_TOPIC": "deployment.markers.v1",
        "CHANGE_MARKERS_TOPIC": "change.markers.v1",
        "HEALTH_TRANSITIONS_TOPIC": "health.transitions.v1",
        "ALERTING_STATE_TOPIC": "alerting.state.v1",
    }


def _service_specs(
    cfg: DemoConfig,
    secrets: DemoSecrets,
    zitadel_client_id: str,
    obs_uid: int,
    obs_gid: int,
    profile: RuntimeProfile,
) -> list[ProcessSpec]:
    base_env = _common_service_env(cfg, secrets)
    src_health_creds = cfg.data_dir / "secrets" / "health-worker.json"
    health_creds = cfg.run_dir / "health-worker.json"
    if src_health_creds.is_file():
        shutil.copyfile(src_health_creds, health_creds)
        if os.name == "posix":
            shutil.chown(health_creds, user=obs_uid, group=obs_gid)
            os.chmod(health_creds, 0o600)

    def _pg_url(user: str, password: str) -> str:
        return f"postgres://{user}:{password}@127.0.0.1:5432/observable"

    auth_env = {
        **base_env,
        "AUTH_SERVICE_PORT": "4319",
        "DATABASE_URL": _pg_url("observable_auth", secrets.pg_auth_password),
        "AUTH_DATABASE_URL": _pg_url("observable_auth", secrets.pg_auth_password),
        "ZITADEL_ISSUER": cfg.public_url,
        "ZITADEL_API_BASE": "http://127.0.0.1:8082",
        "ZITADEL_CLIENT_ID": zitadel_client_id,
        "ZITADEL_REDIRECT_URI": f"{cfg.public_url}/auth/callback",
        "SESSION_SECRET": secrets.session_secret,
    }
    admin_env = {
        **base_env,
        "ADMIN_SERVICE_PORT": "4324",
        "DATABASE_URL": _pg_url("observable_control", secrets.pg_control_password),
        "CONTROL_DATABASE_URL": _pg_url("observable_control", secrets.pg_control_password),
        "RESPONSE_DATABASE_URL": _pg_url("observable_response", secrets.pg_response_password),
        "QUEUE_URL": f"iggy://observable_control:{secrets.iggy_control_password}@127.0.0.1:18091",
    }
    for passthrough in ("LLM_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL", "LLM_URL"):
        if os.environ.get(passthrough):
            admin_env[passthrough] = os.environ[passthrough]

    catalog_env = {
        **base_env,
        "CATALOG_SERVICE_PORT": "4325",
        "DATABASE_URL": _pg_url("observable_catalog", secrets.pg_catalog_password),
        "CATALOG_DATABASE_URL": _pg_url("observable_catalog", secrets.pg_catalog_password),
    }
    alert_env = {
        **base_env,
        "ALERT_EVALUATOR_PORT": "4322",
        "ALERT_EVAL_INTERVAL_SECONDS": "60",
        "DATABASE_URL": _pg_url("observable_alerting", secrets.pg_alerting_password),
        "ALERTING_DATABASE_URL": _pg_url("observable_alerting", secrets.pg_alerting_password),
        "QUEUE_URL": f"iggy://observable_alerting:{secrets.iggy_alerting_password}@127.0.0.1:18091",
    }
    ingest_env = {
        **base_env,
        "INGEST_GATEWAY_HTTP_JSON_PORT": "4318",
        "INGEST_GATEWAY_GRPC_PORT": "4317",
        "INGEST_GATEWAY_PLATFORM_PORT": "4321",
        "QUEUE_URL": f"iggy://observable_ingest:{secrets.iggy_ingest_password}@127.0.0.1:18091",
    }
    health_env = {
        **base_env,
        "HEALTH_SERVICE_PORT": "4326",
        "HEALTH_DATABASE_URL": _pg_url("observable_health", secrets.pg_health_password),
        "HEALTH_WORKER_CREDENTIALS_FILE": str(health_creds),
        "QUEUE_URL": f"iggy://observable_health:{secrets.iggy_health_password}@127.0.0.1:18091",
    }
    storage_env = {
        **base_env,
        "STORAGE_WRITER_PORT": "4320",
        "QUEUE_URL": f"iggy://observable_store:{secrets.iggy_store_password}@127.0.0.1:18091",
        **profile.storage_writer_env,
    }
    processor_env = {
        **base_env,
        "STREAM_PROCESSOR_PLATFORM_PORT": "4323",
        "QUEUE_URL": f"iggy://observable_process:{secrets.iggy_process_password}@127.0.0.1:18091",
    }
    query_env = {
        **base_env,
        "QUERY_API_PORT": "8090",
        "ASSIST_DATABASE_URL": _pg_url("observable_assist", secrets.pg_assist_password),
        "QUEUE_URL": f"iggy://observable_query:{secrets.iggy_query_password}@127.0.0.1:18091",
    }
    for passthrough in ("LLM_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL", "LLM_URL"):
        if os.environ.get(passthrough):
            query_env[passthrough] = os.environ[passthrough]

    return [
        ProcessSpec(
            name="auth-service",
            argv=["/usr/local/bin/auth-service"],
            env=auth_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4319/readyz"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
        ),
        ProcessSpec(
            name="admin-service",
            argv=["/usr/local/bin/admin-service"],
            env=admin_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4324/health"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
        ),
        ProcessSpec(
            name="catalog-service",
            argv=["/usr/local/bin/catalog-service"],
            env=catalog_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4325/readyz"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
        ),
        ProcessSpec(
            name="alert-evaluator",
            argv=["/usr/local/bin/alert-evaluator"],
            env=alert_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4322/health"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
        ),
        ProcessSpec(
            name="ingest-gateway",
            argv=["/usr/local/bin/ingest-gateway"],
            env=ingest_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4318/health"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
            shutdown_priority=90,
        ),
        ProcessSpec(
            name="health-service",
            argv=["/usr/local/bin/health-service"],
            env=health_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4326/readyz"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
        ),
        ProcessSpec(
            name="storage-writer",
            argv=["/usr/local/bin/storage-writer"],
            env=storage_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4320/health"),
            ready_timeout_s=45.0,
            stop_timeout_s=6.0,
            shutdown_priority=75,
        ),
        ProcessSpec(
            name="stream-processor",
            argv=["/usr/local/bin/stream-processor"],
            env=processor_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:4323/health"),
            ready_timeout_s=45.0,
            stop_timeout_s=6.0,
            shutdown_priority=80,
        ),
        ProcessSpec(
            name="query-api",
            argv=["/usr/local/bin/query-api"],
            env=query_env,
            uid=obs_uid,
            gid=obs_gid,
            ready_check=lambda: _http_ready("http://127.0.0.1:8090/health"),
            ready_timeout_s=45.0,
            stop_timeout_s=3.0,
        ),
    ]


def main() -> int:
    redactor = SecretRedactor([])
    pm = ProcessManager(status_bind=("127.0.0.1", 18080))
    lock = None

    def log(msg: str) -> None:
        print(f"[demo-supervisor] {redactor.redact(msg)}", flush=True)

    pm.log_fn = log
    pm.install_signal_handlers()

    try:
        _verify_inventory()
        cfg = parse_demo_config()
        cfg.run_dir.mkdir(parents=True, exist_ok=True)
        lock = acquire_data_lock(cfg.data_dir)
        ensure_volume_format(cfg.data_dir)
        secrets = load_or_create_secrets(
            cfg.data_dir,
            public_url=cfg.public_url,
            admin_password_override=cfg.admin_password_override,
        )
        redactor = SecretRedactor(secrets.secret_values())
        profile = runtime_profile(cfg.profile)
        log(f"Runtime profile: {profile.name}")

        pm.start_status_server()
        log("Starting backing infrastructure (PostgreSQL, ClickHouse, Apache Iggy)")

        pg_uid, pg_gid = _uid_gid("postgres")
        ch_uid, ch_gid = _uid_gid("clickhouse")
        iggy_uid, iggy_gid = _uid_gid("iggy")
        z_uid, z_gid = _uid_gid("zitadel")
        obs_uid, obs_gid = _uid_gid("observable")

        pg_data = ensure_postgres_initialized(
            cfg.data_dir, cfg.run_dir, secrets.pg_admin_password, pg_uid, pg_gid
        )
        ch_config = prepare_clickhouse_runtime(
            data_dir=cfg.data_dir,
            run_dir=cfg.run_dir,
            template_xml=DEMO_ROOT / "config" / "clickhouse-demo.xml",
            ch_password=secrets.ch_password,
            ch_uid=ch_uid,
            ch_gid=ch_gid,
            profile_xml=(
                DEMO_ROOT / "config" / profile.clickhouse_overlay
                if profile.clickhouse_overlay
                else None
            ),
        )
        prepare_iggy_dirs(cfg.data_dir, iggy_uid, iggy_gid)

        pm.start_one(
            ProcessSpec(
                name="postgres",
                argv=["/usr/lib/postgresql/19/bin/postgres", "-D", str(pg_data)],
                uid=pg_uid,
                gid=pg_gid,
                ready_check=_pg_ready,
                ready_timeout_s=60.0,
                stop_timeout_s=6.0,
                shutdown_priority=10,
            )
        )
        pm.start_one(
            ProcessSpec(
                name="clickhouse",
                argv=["/usr/bin/clickhouse-server", f"--config-file={ch_config}"],
                uid=ch_uid,
                gid=ch_gid,
                ready_check=lambda: _tcp_ready("127.0.0.1", 8123) and _tcp_ready("127.0.0.1", 9000),
                ready_timeout_s=60.0,
                stop_timeout_s=6.0,
                shutdown_priority=10,
            )
        )
        pm.start_one(
            ProcessSpec(
                name="iggy",
                argv=["/usr/local/bin/iggy-server"],
                env={
                    "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
                    "IGGY_ROOT_USERNAME": IGGY_ROOT_USERNAME,
                    "IGGY_ROOT_PASSWORD": secrets.iggy_root_password,
                    "IGGY_PATH": str(cfg.data_dir / "iggy"),
                    "IGGY_TCP_ADDRESS": "127.0.0.1:18091",
                    "IGGY_HTTP_ADDRESS": "127.0.0.1:18092",
                    "IGGY_QUIC_ENABLED": "false",
                    "IGGY_WEBSOCKET_ENABLED": "false",
                    "IGGY_HTTP_METRICS_ENABLED": "false",
                    "IGGY_SHARDING_CPU_ALLOCATION": "1",
                    "IGGY_NODE_ADVERTISED_ADDRESS": "localhost",
                    **profile.iggy_env,
                },
                uid=iggy_uid,
                gid=iggy_gid,
                ready_check=_iggy_ready,
                ready_timeout_s=60.0,
                stop_timeout_s=6.0,
                shutdown_priority=10,
            )
        )

        log("Running database migrations, grants, and topic initialization")
        bootstrap_postgres(
            data_dir=cfg.data_dir,
            secrets=secrets,
            migrations_dir=Path("/opt/observable/migrations/postgres"),
            health_creds_script=Path("/opt/observable/scripts/health-worker-credential.py"),
        )
        bootstrap_clickhouse(
            data_dir=cfg.data_dir,
            ch_password=secrets.ch_password,
            migrations_dir=Path("/opt/observable/migrations/clickhouse"),
        )
        bootstrap_iggy_stream(
            secrets.iggy_root_password,
            {
                "observable_ingest": secrets.iggy_ingest_password,
                "observable_process": secrets.iggy_process_password,
                "observable_store": secrets.iggy_store_password,
                "observable_control": secrets.iggy_control_password,
                "observable_health": secrets.iggy_health_password,
                "observable_alerting": secrets.iggy_alerting_password,
                "observable_query": secrets.iggy_query_password,
            },
            retention=profile.iggy_retention,
        )

        log("Starting Zitadel and bootstrapping OIDC client")
        steps_path = prepare_zitadel_config(
            data_dir=cfg.data_dir,
            run_dir=cfg.run_dir,
            admin_password=secrets.admin_password,
            zitadel_uid=z_uid,
            zitadel_gid=z_gid,
        )
        zitadel_env = {
            "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
            "ZITADEL_DATABASE_POSTGRES_HOST": "127.0.0.1",
            "ZITADEL_DATABASE_POSTGRES_PORT": "5432",
            "ZITADEL_DATABASE_POSTGRES_DATABASE": "zitadel",
            "ZITADEL_DATABASE_POSTGRES_USER_USERNAME": "observable",
            "ZITADEL_DATABASE_POSTGRES_USER_PASSWORD": secrets.pg_admin_password,
            "ZITADEL_DATABASE_POSTGRES_USER_SSL_MODE": "disable",
            "ZITADEL_DATABASE_POSTGRES_ADMIN_USERNAME": "observable",
            "ZITADEL_DATABASE_POSTGRES_ADMIN_PASSWORD": secrets.pg_admin_password,
            "ZITADEL_DATABASE_POSTGRES_ADMIN_SSL_MODE": "disable",
            "ZITADEL_MASTERKEY": secrets.zitadel_masterkey,
            "ZITADEL_EXTERNALDOMAIN": cfg.public_host,
            "ZITADEL_EXTERNALPORT": str(cfg.public_port),
            "ZITADEL_EXTERNALINSECURE": "true" if cfg.public_scheme == "http" else "false",
            "ZITADEL_LOG_LEVEL": "warn",
        }
        pm.start_one(
            ProcessSpec(
                name="zitadel",
                argv=[
                    "/app/zitadel",
                    "start-from-init",
                    "--masterkeyFromEnv",
                    "--tlsMode",
                    "disabled",
                    "--port",
                    "8082",
                    "--steps",
                    str(steps_path),
                ],
                env=zitadel_env,
                uid=z_uid,
                gid=z_gid,
                ready_check=lambda: _http_ready("http://127.0.0.1:8082/debug/healthz", host_header=cfg.public_host),
                ready_timeout_s=120.0,
                stop_timeout_s=5.0,
                shutdown_priority=30,
            )
        )
        zitadel_client_id = bootstrap_zitadel_oidc(
            data_dir=cfg.data_dir,
            public_url=cfg.public_url,
            public_host=cfg.public_host,
            public_port=cfg.public_port,
            admin_password=secrets.admin_password,
        )

        log("Starting Observable services")
        for spec in _service_specs(cfg, secrets, zitadel_client_id, obs_uid, obs_gid, profile):
            pm.start_one(spec)

        nginx_conf = _render_nginx_conf(cfg.run_dir)
        pm.start_one(
            ProcessSpec(
                name="nginx",
                argv=["/usr/sbin/nginx", "-c", str(nginx_conf), "-g", "daemon off;"],
                ready_check=lambda: _http_ready("http://127.0.0.1:8080/"),
                ready_timeout_s=20.0,
                stop_timeout_s=5.0,
                shutdown_priority=95,
            )
        )

        if cfg.seed_enabled:
            log("Running deterministic demo dataset seed")
            seed_env = {
                **os.environ,
                "DEMO_DATA_DIR": str(cfg.data_dir),
                "DEMO_PG_PASSWORD": secrets.pg_admin_password,
                "DEMO_CH_PASSWORD": secrets.ch_password,
            }
            subprocess.run(
                ["/opt/observable/seed/.venv/bin/python", str(BOOTSTRAP_DIR / "seed_demo.py")],
                env=seed_env,
                check=True,
            )

        if cfg.live_traffic:
            log("Starting bounded live traffic generator")
            pm.start_one(
                ProcessSpec(
                    name="live-generator",
                    argv=["/usr/bin/python3", str(BOOTSTRAP_DIR / "live_generator.py")],
                    env={
                        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                        "DEMO_INGEST_API_KEY": secrets.demo_ingest_api_key,
                    },
                    uid=obs_uid,
                    gid=obs_gid,
                    critical=False,
                    ready_check=None,
                    stop_timeout_s=5.0,
                    shutdown_priority=100,
                )
            )

        with pm._lock:
            pm.status = "ready"
        log(f"Observable demo ready at {cfg.public_url} (run `observable-demo-credentials` via docker exec)")
        return pm.supervise()

    except (ConfigError, VolumeCompatibilityError, DataLockError, StartupError) as exc:
        log(f"Startup aborted: {exc}")
        pm.status = "failed"
        pm.failure_reason = redactor.redact(str(exc))
        pm.stop_all(mark_stopping=False)
        return 1
    except Exception as exc:
        log(f"Fatal error: {exc}")
        pm.status = "failed"
        pm.failure_reason = redactor.redact(str(exc))
        pm.stop_all(mark_stopping=False)
        return 1
    finally:
        pm.stop_status_server()
        if lock is not None:
            lock.release()


if __name__ == "__main__":
    sys.exit(main())
