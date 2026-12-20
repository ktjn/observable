from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SUPERVISION_DIR = REPO_ROOT / "deploy" / "demo" / "supervision"
BOOTSTRAP_DIR = REPO_ROOT / "deploy" / "demo" / "bootstrap"
for _path in (SUPERVISION_DIR, BOOTSTRAP_DIR):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))


class DemoConfigTests(unittest.TestCase):
    def test_parse_demo_config_defaults_and_validation(self) -> None:
        from config import ConfigError, parse_demo_config

        cfg = parse_demo_config({})
        self.assertEqual(cfg.public_url, "http://localhost:8080")
        self.assertEqual(cfg.public_host, "localhost")
        self.assertEqual(cfg.public_port, 8080)
        self.assertTrue(cfg.seed_enabled)
        self.assertFalse(cfg.live_traffic)
        self.assertEqual(cfg.log_level, "info")

        cfg_ip = parse_demo_config({"DEMO_PUBLIC_URL": "http://127.0.0.1:18080", "DEMO_SEED": "false"})
        self.assertEqual(cfg_ip.public_url, "http://127.0.0.1:18080")
        self.assertEqual(cfg_ip.public_host, "127.0.0.1")
        self.assertEqual(cfg_ip.public_port, 18080)
        self.assertFalse(cfg_ip.seed_enabled)

        for bad_url in (
            "http://example.com:8080",
            "http://0.0.0.0:8080",
            "http://192.168.1.5:8080",
            "ftp://localhost:8080",
            "http://localhost:8080/subpath",
            "http://user:pass@localhost:8080",
            "not-a-url",
        ):
            with self.subTest(bad_url=bad_url):
                with self.assertRaises(ConfigError):
                    parse_demo_config({"DEMO_PUBLIC_URL": bad_url})

        with self.assertRaises(ConfigError):
            parse_demo_config({"DEMO_LOG_LEVEL": "verbose"})

    def test_secrets_backfill_logins_added_after_volume_creation(self) -> None:
        from config import load_or_create_secrets

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            first = load_or_create_secrets(data_dir, public_url="http://localhost:8080")
            secrets_file = data_dir / "secrets" / "secrets.json"
            payload = json.loads(secrets_file.read_text(encoding="utf-8"))
            del payload["pg_assist_password"]
            secrets_file.write_text(json.dumps(payload), encoding="utf-8")

            upgraded = load_or_create_secrets(data_dir, public_url="http://localhost:8080")
            self.assertRegex(upgraded.pg_assist_password, r"^[A-Za-z0-9]{28}$")
            self.assertEqual(upgraded.pg_auth_password, first.pg_auth_password)
            again = load_or_create_secrets(data_dir, public_url="http://localhost:8080")
            self.assertEqual(again.pg_assist_password, upgraded.pg_assist_password)

    def test_profile_selection_and_seed_default(self) -> None:
        from config import ConfigError, parse_demo_config

        self.assertEqual(parse_demo_config({}).profile, "default")
        pi = parse_demo_config({"DEMO_PROFILE": "PI"})
        self.assertEqual(pi.profile, "pi")
        self.assertFalse(pi.seed_enabled)
        self.assertTrue(parse_demo_config({"DEMO_PROFILE": "pi", "DEMO_SEED": "true"}).seed_enabled)
        with self.assertRaises(ConfigError):
            parse_demo_config({"DEMO_PROFILE": "edge"})

    def test_admin_password_file_preferred_and_validated(self) -> None:
        from config import ConfigError, parse_demo_config

        with tempfile.TemporaryDirectory() as tmp:
            pw_file = Path(tmp) / "admin.pw"
            pw_file.write_text("StrongDemoPass!2026\n", encoding="utf-8")
            cfg = parse_demo_config(
                {
                    "DEMO_ADMIN_PASSWORD": "IgnoredFallbackPassword!123",
                    "DEMO_ADMIN_PASSWORD_FILE": str(pw_file),
                }
            )
            self.assertEqual(cfg.admin_password_override, "StrongDemoPass!2026")

            with self.assertRaises(ConfigError):
                parse_demo_config({"DEMO_ADMIN_PASSWORD_FILE": str(Path(tmp) / "missing")})

            with self.assertRaises(ConfigError):
                parse_demo_config({"DEMO_ADMIN_PASSWORD": "short"})

    def test_volume_format_version_guards_non_empty_data(self) -> None:
        from config import VOLUME_FORMAT_VERSION, VolumeCompatibilityError, ensure_volume_format

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            data_dir.mkdir()

            ensure_volume_format(data_dir)
            self.assertEqual((data_dir / ".format-version").read_text(encoding="utf-8").strip(), VOLUME_FORMAT_VERSION)

            ensure_volume_format(data_dir)

            (data_dir / ".format-version").write_text("999\n", encoding="utf-8")
            sentinel = data_dir / "keep.txt"
            sentinel.write_text("untouched", encoding="utf-8")
            with self.assertRaises(VolumeCompatibilityError):
                ensure_volume_format(data_dir)
            self.assertEqual(sentinel.read_text(encoding="utf-8"), "untouched")

            (data_dir / ".format-version").unlink()
            with self.assertRaises(VolumeCompatibilityError):
                ensure_volume_format(data_dir)
            self.assertEqual(sentinel.read_text(encoding="utf-8"), "untouched")

    def test_exclusive_data_lock_rejects_second_writer(self) -> None:
        from config import DataLockError, acquire_data_lock

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            lock = acquire_data_lock(data_dir)
            try:
                probe = subprocess.run(
                    [
                        sys.executable,
                        "-c",
                        (
                            "import sys; from pathlib import Path; "
                            f"sys.path.insert(0, {str(SUPERVISION_DIR)!r}); "
                            "from config import DataLockError, acquire_data_lock; "
                            f"acquire_data_lock(Path({str(data_dir)!r}))"
                        ),
                    ],
                    capture_output=True,
                    text=True,
                )
                self.assertNotEqual(probe.returncode, 0)
                self.assertIn("DataLockError", probe.stderr)

                with self.assertRaises(DataLockError):
                    acquire_data_lock(data_dir)
            finally:
                lock.release()

            lock2 = acquire_data_lock(data_dir)
            lock2.release()

    def test_secrets_generated_once_restricted_and_redacted(self) -> None:
        from config import SecretRedactor, load_or_create_secrets

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            first = load_or_create_secrets(data_dir, public_url="http://localhost:8080")
            second = load_or_create_secrets(data_dir, public_url="http://localhost:8080")

            self.assertEqual(first.to_dict(), second.to_dict())
            self.assertRegex(first.zitadel_masterkey, r"^[A-Za-z0-9]{32}$")
            self.assertGreaterEqual(len(first.session_secret), 32)
            self.assertGreaterEqual(len(first.internal_service_token), 32)
            self.assertNotIn("dev-api-key-0000", first.to_dict().values())
            self.assertNotIn("dev-internal-token-0000", first.to_dict().values())

            secrets_file = data_dir / "secrets" / "secrets.json"
            creds_file = data_dir / "secrets" / "demo-credentials.txt"
            self.assertTrue(secrets_file.is_file())
            self.assertTrue(creds_file.is_file())
            creds_text = creds_file.read_text(encoding="utf-8")
            self.assertIn(first.admin_password, creds_text)
            self.assertIn(first.demo_ingest_api_key, creds_text)
            self.assertIn("admin@observable.localhost", creds_text)

            if os.name == "posix":
                self.assertEqual((data_dir / "secrets").stat().st_mode & 0o777, 0o700)
                self.assertEqual(secrets_file.stat().st_mode & 0o777, 0o600)
                self.assertEqual(creds_file.stat().st_mode & 0o777, 0o600)

            redactor = SecretRedactor(first.secret_values())
            sanitized = redactor.redact(
                f"login password={first.admin_password} token={first.internal_service_token}"
            )
            self.assertNotIn(first.admin_password, sanitized)
            self.assertNotIn(first.internal_service_token, sanitized)
            self.assertIn("[REDACTED]", sanitized)


class ProcessManagerTests(unittest.TestCase):
    def _fake_sleep_spec(
        self,
        name: str,
        *,
        marker_dir: Path,
        delay_ready_s: float = 0.0,
        critical: bool = True,
        ignore_term: bool = False,
        exit_after_s: float | None = None,
    ):
        from process_manager import ProcessSpec

        ready_file = marker_dir / f"{name}.ready"
        stop_file = marker_dir / f"{name}.stopped"
        code = (
            "import signal, sys, time\n"
            "from pathlib import Path\n"
            f"ready_file = Path({str(ready_file)!r})\n"
            f"stop_file = Path({str(stop_file)!r})\n"
            f"delay = {delay_ready_s!r}\n"
            f"ignore_term = {ignore_term!r}\n"
            f"exit_after = {exit_after_s!r}\n"
            "running = True\n"
            "def on_term(signum, frame):\n"
            "    global running\n"
            "    if not ignore_term:\n"
            "        running = False\n"
            "signal.signal(signal.SIGTERM, on_term)\n"
            "if delay > 0:\n"
            "    time.sleep(delay)\n"
            "ready_file.write_text('ok', encoding='utf-8')\n"
            "started = time.monotonic()\n"
            "while running:\n"
            "    if exit_after is not None and time.monotonic() - started >= exit_after:\n"
            "        sys.exit(2)\n"
            "    time.sleep(0.05)\n"
            "stop_file.write_text('clean', encoding='utf-8')\n"
        )
        return ProcessSpec(
            name=name,
            argv=[sys.executable, "-c", code],
            critical=critical,
            ready_check=lambda rf=ready_file: rf.exists(),
            ready_timeout_s=5.0,
            stop_timeout_s=1.0,
        )

    def test_ordered_startup_healthz_and_graceful_shutdown(self) -> None:
        from process_manager import ProcessManager

        with tempfile.TemporaryDirectory() as tmp:
            marker_dir = Path(tmp)
            order: list[str] = []
            pm = ProcessManager(status_bind=("127.0.0.1", 0), stop_hook=lambda name: order.append(name))
            specs = [
                self._fake_sleep_spec("db", marker_dir=marker_dir, delay_ready_s=0.15),
                self._fake_sleep_spec("api", marker_dir=marker_dir, delay_ready_s=0.1),
                self._fake_sleep_spec("web", marker_dir=marker_dir),
            ]
            specs[0].shutdown_priority = 10
            specs[1].shutdown_priority = 90
            specs[2].shutdown_priority = 50

            pm.start_status_server()
            try:
                port = pm.status_port
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=2)
                self.assertEqual(ctx.exception.code, 503)
                ctx.exception.close()

                pm.start_all(specs)
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=2) as resp:
                    self.assertEqual(resp.status, 200)
                    payload = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(payload["status"], "ready")
                self.assertEqual(set(payload["components"].keys()), {"db", "api", "web"})

                timer = threading.Timer(0.2, pm.request_shutdown)
                timer.start()
                rc = pm.supervise()
                self.assertEqual(rc, 0)
                self.assertEqual(order, ["api", "web", "db"])
                for name in ("db", "api", "web"):
                    self.assertIsNotNone(pm.children[name].proc.poll())
                    if os.name == "posix":
                        self.assertTrue((marker_dir / f"{name}.stopped").exists())
            finally:
                pm.stop_status_server()

    def test_sigkill_fallback_when_child_ignores_sigterm(self) -> None:
        from process_manager import ProcessManager

        with tempfile.TemporaryDirectory() as tmp:
            marker_dir = Path(tmp)
            pm = ProcessManager(status_bind=("127.0.0.1", 0))
            stubborn = self._fake_sleep_spec(
                "stubborn", marker_dir=marker_dir, ignore_term=True
            )
            stubborn.stop_timeout_s = 0.25
            pm.start_status_server()
            try:
                pm.start_all([stubborn])
                timer = threading.Timer(0.1, pm.request_shutdown)
                timer.start()
                rc = pm.supervise()
                self.assertEqual(rc, 0)
                self.assertIsNotNone(pm.children["stubborn"].proc.poll())
                self.assertFalse((marker_dir / "stubborn.stopped").exists())
            finally:
                pm.stop_status_server()

    def test_critical_child_exit_triggers_fail_fast_and_reaps_siblings(self) -> None:
        from process_manager import ProcessManager

        with tempfile.TemporaryDirectory() as tmp:
            marker_dir = Path(tmp)
            pm = ProcessManager(status_bind=("127.0.0.1", 0))
            specs = [
                self._fake_sleep_spec("db", marker_dir=marker_dir),
                self._fake_sleep_spec("api", marker_dir=marker_dir, exit_after_s=0.35),
            ]
            pm.start_status_server()
            try:
                pm.start_all(specs)
                rc = pm.supervise()
                self.assertNotEqual(rc, 0)
                self.assertEqual(pm.status, "failed")
                if os.name == "posix":
                    self.assertTrue((marker_dir / "db.stopped").exists())
                for child in pm.children.values():
                    self.assertIsNotNone(child.proc.poll())
            finally:
                pm.stop_status_server()

    def test_readiness_timeout_cleans_up_started_children(self) -> None:
        from process_manager import ProcessManager, ProcessSpec, StartupError

        with tempfile.TemporaryDirectory() as tmp:
            marker_dir = Path(tmp)
            pm = ProcessManager(status_bind=("127.0.0.1", 0))
            db_spec = self._fake_sleep_spec("db", marker_dir=marker_dir)
            never_ready = ProcessSpec(
                name="stuck",
                argv=[sys.executable, "-c", "import time; time.sleep(30)"],
                critical=True,
                ready_check=lambda: False,
                ready_timeout_s=0.4,
                stop_timeout_s=0.5,
            )
            pm.start_status_server()
            try:
                with self.assertRaises(StartupError):
                    pm.start_all([db_spec, never_ready])
                self.assertEqual(pm.status, "failed")
                for child in pm.children.values():
                    self.assertIsNotNone(child.proc.poll())
            finally:
                pm.stop_status_server()


if __name__ == "__main__":
    unittest.main()


class RuntimeProfileTests(unittest.TestCase):
    def test_default_profile_changes_nothing(self) -> None:
        from iggy_init import topic_create_args
        from profiles import runtime_profile

        profile = runtime_profile("default")
        self.assertIsNone(profile.clickhouse_overlay)
        self.assertEqual(dict(profile.iggy_env), {})
        self.assertEqual(dict(profile.storage_writer_env), {})
        self.assertEqual(
            topic_create_args("telemetry.raw.v1", "persisted", profile.iggy_retention),
            [
                "topic", "create",
                "--durability", "persisted", "--consumer-offset-durability", "persisted",
                "observable", "telemetry.raw.v1", "1", "none",
            ],
        )

    def test_pi_profile_bounds_only_non_replayed_topics(self) -> None:
        from iggy_init import BOUNDED_TOPICS, PERSISTED_TOPICS, REPLICATED_TOPICS, _retention_for, topic_create_args
        from profiles import runtime_profile

        retention = runtime_profile("pi").iggy_retention
        self.assertIsNotNone(retention)
        self.assertTrue(set(BOUNDED_TOPICS) <= set(PERSISTED_TOPICS + REPLICATED_TOPICS))
        # ingest-gateway replays deployment markers from the earliest offset.
        self.assertIsNone(_retention_for("deployment.markers.v1", retention))
        self.assertEqual(
            topic_create_args("telemetry.normalized.v1", "persisted", _retention_for("telemetry.normalized.v1", retention)),
            [
                "topic", "create",
                "--durability", "persisted", "--consumer-offset-durability", "persisted",
                "--max-topic-size", "256MiB", "--set", "segment_size=16MiB",
                "observable", "telemetry.normalized.v1", "1", "none", "1day",
            ],
        )

    def test_pi_clickhouse_overlay_exists_and_disables_system_logs(self) -> None:
        import xml.etree.ElementTree as ET

        from profiles import runtime_profile

        overlay = REPO_ROOT / "deploy" / "demo" / "config" / runtime_profile("pi").clickhouse_overlay
        root = ET.parse(overlay).getroot()
        self.assertEqual(root.findtext("max_server_memory_usage"), str(1 << 30))
        for table in ("query_log", "part_log", "metric_log", "asynchronous_metric_log", "trace_log", "text_log"):
            with self.subTest(table=table):
                element = root.find(table)
                self.assertIsNotNone(element)
                self.assertEqual(element.get("remove"), "1")
