from __future__ import annotations

import json
import os
import secrets
import string
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping
from urllib.parse import urlsplit

try:
    import fcntl
except ImportError:
    fcntl = None  # type: ignore[assignment]

try:
    import msvcrt
except ImportError:
    msvcrt = None  # type: ignore[assignment]

VOLUME_FORMAT_VERSION = "2"
_ALLOWED_LOOPBACK_HOSTS = {"localhost", "127.0.0.1"}
_ALLOWED_LOG_LEVELS = {"error", "warn", "info", "debug"}
_ALLOWED_PROFILES = {"default", "pi"}
_ALNUM = string.ascii_letters + string.digits


class ConfigError(ValueError):
    """Raised when demo runtime configuration is invalid."""


class VolumeCompatibilityError(RuntimeError):
    """Raised when a persistent data directory has an unsupported format version."""


class DataLockError(RuntimeError):
    """Raised when another demo instance already holds the data directory lock."""


@dataclass(frozen=True)
class DemoConfig:
    public_url: str
    public_scheme: str
    public_host: str
    public_port: int
    seed_enabled: bool
    live_traffic: bool
    admin_password_override: str | None
    log_level: str
    profile: str
    data_dir: Path
    run_dir: Path


def _parse_bool(raw: str | None, default: bool, name: str) -> bool:
    if raw is None or raw.strip() == "":
        return default
    normalized = raw.strip().lower()
    if normalized in ("1", "true", "yes", "on"):
        return True
    if normalized in ("0", "false", "no", "off"):
        return False
    raise ConfigError(f"{name} must be a boolean (true/false), got {raw!r}")


def parse_demo_config(env: Mapping[str, str] | None = None) -> DemoConfig:
    """Parse and validate demo runtime environment configuration."""
    source = os.environ if env is None else env

    raw_url = source.get("DEMO_PUBLIC_URL", "http://localhost:8080").strip()
    if raw_url.endswith("/") and raw_url.count("/") >= 3:
        raw_url = raw_url.rstrip("/")
    parsed = urlsplit(raw_url)
    if parsed.scheme not in ("http", "https"):
        raise ConfigError(f"DEMO_PUBLIC_URL must use http or https scheme, got {raw_url!r}")
    if parsed.username or parsed.password:
        raise ConfigError("DEMO_PUBLIC_URL must not contain userinfo")
    if parsed.hostname not in _ALLOWED_LOOPBACK_HOSTS:
        raise ConfigError(
            f"DEMO_PUBLIC_URL host must be localhost or 127.0.0.1 for local demo safety, got {parsed.hostname!r}"
        )
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        raise ConfigError("DEMO_PUBLIC_URL must not include a path, query, or fragment")
    try:
        explicit_port = parsed.port
    except ValueError as exc:
        raise ConfigError(f"Invalid port in DEMO_PUBLIC_URL: {exc}") from exc
    default_port = 443 if parsed.scheme == "https" else 80
    port = explicit_port if explicit_port is not None else default_port
    canonical_url = f"{parsed.scheme}://{parsed.hostname}"
    if explicit_port is not None:
        canonical_url = f"{canonical_url}:{port}"

    profile = source.get("DEMO_PROFILE", "default").strip().lower() or "default"
    if profile not in _ALLOWED_PROFILES:
        raise ConfigError(f"DEMO_PROFILE must be one of {sorted(_ALLOWED_PROFILES)}, got {profile!r}")

    # The pi profile receives real host telemetry, so demo data is opt-in there.
    seed_enabled = _parse_bool(source.get("DEMO_SEED"), profile != "pi", "DEMO_SEED")
    live_traffic = _parse_bool(source.get("DEMO_LIVE_TRAFFIC"), False, "DEMO_LIVE_TRAFFIC")

    log_level = source.get("DEMO_LOG_LEVEL", "info").strip().lower()
    if log_level not in _ALLOWED_LOG_LEVELS:
        raise ConfigError(f"DEMO_LOG_LEVEL must be one of {sorted(_ALLOWED_LOG_LEVELS)}, got {log_level!r}")

    admin_password_override: str | None = None
    pw_file = source.get("DEMO_ADMIN_PASSWORD_FILE", "").strip()
    if pw_file:
        pw_path = Path(pw_file)
        if not pw_path.is_file():
            raise ConfigError(f"DEMO_ADMIN_PASSWORD_FILE does not exist: {pw_path}")
        admin_password_override = pw_path.read_text(encoding="utf-8").rstrip("\r\n")
    elif source.get("DEMO_ADMIN_PASSWORD", "").strip():
        admin_password_override = source["DEMO_ADMIN_PASSWORD"].strip()

    if admin_password_override is not None and len(admin_password_override) < 12:
        raise ConfigError("Demo admin password override must be at least 12 characters")

    data_dir = Path(source.get("DEMO_DATA_DIR", "/data"))
    run_dir = Path(source.get("DEMO_RUN_DIR", "/run/observable"))

    return DemoConfig(
        public_url=canonical_url,
        public_scheme=parsed.scheme,
        public_host=parsed.hostname,
        public_port=port,
        seed_enabled=seed_enabled,
        live_traffic=live_traffic,
        admin_password_override=admin_password_override,
        log_level=log_level,
        profile=profile,
        data_dir=data_dir,
        run_dir=run_dir,
    )


def atomic_write_text(path: Path, content: str, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        if os.name == "posix":
            os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def ensure_volume_format(data_dir: Path) -> None:
    """Validate or initialize the data directory format version without mutating incompatible volumes."""
    data_dir.mkdir(parents=True, exist_ok=True)
    version_file = data_dir / ".format-version"
    ignored = {".demo.lock", "lost+found"}
    entries = [p for p in data_dir.iterdir() if p.name not in ignored]

    if version_file.exists():
        found = version_file.read_text(encoding="utf-8").strip()
        if found != VOLUME_FORMAT_VERSION:
            raise VolumeCompatibilityError(
                f"Incompatible data volume format {found!r} (expected {VOLUME_FORMAT_VERSION!r}). "
                "Stop the container and remove or migrate the volume explicitly."
            )
        return

    if entries:
        raise VolumeCompatibilityError(
            f"Data directory {data_dir} is non-empty and missing .format-version; "
            "refusing to mutate or wipe unrecognized state."
        )

    atomic_write_text(version_file, f"{VOLUME_FORMAT_VERSION}\n", mode=0o644)


class DataLock:
    def __init__(self, fd: int, path: Path) -> None:
        self._fd = fd
        self.path = path
        self._released = False

    def release(self) -> None:
        if self._released:
            return
        self._released = True
        try:
            if fcntl is not None:
                fcntl.flock(self._fd, fcntl.LOCK_UN)
            elif msvcrt is not None:
                os.lseek(self._fd, 0, os.SEEK_SET)
                msvcrt.locking(self._fd, msvcrt.LK_UNLCK, 1)
        finally:
            os.close(self._fd)


def acquire_data_lock(data_dir: Path) -> DataLock:
    """Acquire an exclusive non-blocking lock on the demo data root."""
    data_dir.mkdir(parents=True, exist_ok=True)
    lock_path = data_dir / ".demo.lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        if fcntl is not None:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        elif msvcrt is not None:
            if os.fstat(fd).st_size == 0:
                os.write(fd, b"\0")
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
    except OSError as exc:
        os.close(fd)
        raise DataLockError(
            f"Another observable-demo instance already holds the lock at {lock_path}"
        ) from exc
    return DataLock(fd, lock_path)


@dataclass(frozen=True)
class DemoSecrets:
    pg_admin_password: str
    pg_auth_password: str
    pg_control_password: str
    pg_alerting_password: str
    pg_catalog_password: str
    pg_health_password: str
    pg_response_password: str
    pg_assist_password: str
    ch_password: str
    iggy_root_password: str
    iggy_ingest_password: str
    iggy_process_password: str
    iggy_store_password: str
    iggy_control_password: str
    iggy_health_password: str
    iggy_alerting_password: str
    iggy_query_password: str
    session_secret: str
    internal_service_token: str
    zitadel_masterkey: str
    admin_password: str
    demo_ingest_api_key: str
    demo_viewer_api_key: str
    demo_self_obs_api_key: str

    def to_dict(self) -> dict[str, str]:
        return {
            "pg_admin_password": self.pg_admin_password,
            "pg_auth_password": self.pg_auth_password,
            "pg_control_password": self.pg_control_password,
            "pg_alerting_password": self.pg_alerting_password,
            "pg_catalog_password": self.pg_catalog_password,
            "pg_health_password": self.pg_health_password,
            "pg_response_password": self.pg_response_password,
            "pg_assist_password": self.pg_assist_password,
            "ch_password": self.ch_password,
            "iggy_root_password": self.iggy_root_password,
            "iggy_ingest_password": self.iggy_ingest_password,
            "iggy_process_password": self.iggy_process_password,
            "iggy_store_password": self.iggy_store_password,
            "iggy_control_password": self.iggy_control_password,
            "iggy_health_password": self.iggy_health_password,
            "iggy_alerting_password": self.iggy_alerting_password,
            "iggy_query_password": self.iggy_query_password,
            "session_secret": self.session_secret,
            "internal_service_token": self.internal_service_token,
            "zitadel_masterkey": self.zitadel_masterkey,
            "admin_password": self.admin_password,
            "demo_ingest_api_key": self.demo_ingest_api_key,
            "demo_viewer_api_key": self.demo_viewer_api_key,
            "demo_self_obs_api_key": self.demo_self_obs_api_key,
        }

    def secret_values(self) -> list[str]:
        return list(self.to_dict().values())


_BACKFILLED_SECRETS = ("pg_assist_password",)


def _rand_alnum(length: int) -> str:
    return "".join(secrets.choice(_ALNUM) for _ in range(length))


def _rand_password() -> str:
    chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice("!@#%^-_=+"),
    ] + [secrets.choice(_ALNUM) for _ in range(20)]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def _render_credentials_file(secrets_obj: DemoSecrets, public_url: str) -> str:
    return (
        "Observable Single-Container Demo Credentials\n"
        "==========================================\n"
        f"UI URL:            {public_url}\n"
        "Admin Username:    admin@observable.localhost\n"
        f"Admin Password:    {secrets_obj.admin_password}\n"
        f"Demo Ingest Key:   {secrets_obj.demo_ingest_api_key}\n"
        f"Demo Viewer Key:   {secrets_obj.demo_viewer_api_key}\n"
        "Demo Tenant ID:    00000000-0000-0000-0000-000000000002\n"
    )


def load_or_create_secrets(
    data_dir: Path,
    public_url: str,
    admin_password_override: str | None = None,
) -> DemoSecrets:
    """Load persisted demo secrets or generate and store them atomically on first boot."""
    secrets_dir = data_dir / "secrets"
    secrets_dir.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        os.chmod(secrets_dir, 0o700)

    secrets_path = secrets_dir / "secrets.json"
    creds_path = secrets_dir / "demo-credentials.txt"

    if secrets_path.is_file():
        payload = json.loads(secrets_path.read_text(encoding="utf-8"))
        changed = False
        # Logins added after a volume was created get generated on its next start.
        for key in _BACKFILLED_SECRETS:
            if key not in payload:
                payload[key] = _rand_alnum(28)
                changed = True
        if admin_password_override and payload.get("admin_password") != admin_password_override:
            payload["admin_password"] = admin_password_override
            changed = True
        loaded = DemoSecrets(**payload)
        if changed:
            atomic_write_text(secrets_path, json.dumps(loaded.to_dict(), indent=2, sort_keys=True) + "\n", 0o600)
        creds_text = _render_credentials_file(loaded, public_url)
        if not creds_path.is_file() or creds_path.read_text(encoding="utf-8") != creds_text:
            atomic_write_text(creds_path, creds_text, 0o600)
        return loaded

    generated = DemoSecrets(
        pg_admin_password=_rand_alnum(28),
        pg_auth_password=_rand_alnum(28),
        pg_control_password=_rand_alnum(28),
        pg_alerting_password=_rand_alnum(28),
        pg_catalog_password=_rand_alnum(28),
        pg_health_password=_rand_alnum(28),
        pg_response_password=_rand_alnum(28),
        pg_assist_password=_rand_alnum(28),
        ch_password=_rand_alnum(28),
        iggy_root_password=_rand_alnum(28),
        iggy_ingest_password=_rand_alnum(28),
        iggy_process_password=_rand_alnum(28),
        iggy_store_password=_rand_alnum(28),
        iggy_control_password=_rand_alnum(28),
        iggy_health_password=_rand_alnum(28),
        iggy_alerting_password=_rand_alnum(28),
        iggy_query_password=_rand_alnum(28),
        session_secret=secrets.token_urlsafe(36),
        internal_service_token=secrets.token_urlsafe(32),
        zitadel_masterkey=_rand_alnum(32),
        admin_password=admin_password_override or _rand_password(),
        demo_ingest_api_key=f"obs_demo_{secrets.token_hex(16)}",
        demo_viewer_api_key=f"obs_demo_view_{secrets.token_hex(16)}",
        demo_self_obs_api_key=f"obs_self_{secrets.token_hex(16)}",
    )
    atomic_write_text(secrets_path, json.dumps(generated.to_dict(), indent=2, sort_keys=True) + "\n", 0o600)
    atomic_write_text(creds_path, _render_credentials_file(generated, public_url), 0o600)
    return generated


class SecretRedactor:
    """Redacts known secret strings from diagnostic output."""

    def __init__(self, values: Iterable[str]) -> None:
        self._values = sorted({v for v in values if len(v) >= 6}, key=len, reverse=True)

    def redact(self, text: str) -> str:
        out = text
        for val in self._values:
            out = out.replace(val, "[REDACTED]")
        return out
