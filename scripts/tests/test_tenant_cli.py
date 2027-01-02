"""Unit tests for scripts/tenant.py (stdlib only)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "tenant.py"


class RecordingHandler(BaseHTTPRequestHandler):
    requests: list[tuple[str, str, dict[str, str], str]] = []
    next_status: int = 200
    next_body: dict = {}

    def _record_and_reply(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8") if length else ""
        RecordingHandler.requests.append(
            (self.command, self.path, {k.lower(): v for k, v in self.headers.items()}, body)
        )
        payload = json.dumps(RecordingHandler.next_body).encode("utf-8")
        self.send_response(RecordingHandler.next_status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:  # noqa: N802
        self._record_and_reply()

    def do_POST(self) -> None:  # noqa: N802
        self._record_and_reply()

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        pass


class TenantCliTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = HTTPServer(("127.0.0.1", 0), RecordingHandler)
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self) -> None:
        RecordingHandler.requests = []
        RecordingHandler.next_status = 200
        RecordingHandler.next_body = {}

    def _run(self, *args: str, env_overrides: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        env = {
            k: v
            for k, v in os.environ.items()
            if k not in ("OBSERVABLE_API_KEY", "OBSERVABLE_SESSION_TOKEN")
        }
        if env_overrides:
            env.update(env_overrides)
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            capture_output=True,
            text=True,
            env=env,
        )

    def test_list_tenants_returns_json(self) -> None:
        RecordingHandler.next_status = 200
        RecordingHandler.next_body = {"tenants": [{"id": "t-1", "name": "observable"}]}
        result = self._run("list", "--url", self.url)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), RecordingHandler.next_body)
        self.assertEqual(RecordingHandler.requests[0][0], "GET")
        self.assertEqual(RecordingHandler.requests[0][1], "/v1/tenants")

    def test_create_tenant_uses_api_key_env(self) -> None:
        RecordingHandler.next_status = 201
        RecordingHandler.next_body = {
            "id": "00000000-0000-0000-0000-000000000099",
            "name": "home",
            "retention_days": 30,
            "ingest_quota_per_sec": 100,
        }
        result = self._run(
            "create",
            "--url",
            self.url,
            "--name",
            "home",
            "--retention-days",
            "30",
            "--ingest-quota",
            "100",
            env_overrides={"OBSERVABLE_API_KEY": "secret-key"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["name"], "home")
        method, path, headers, raw_body = RecordingHandler.requests[0]
        self.assertEqual(method, "POST")
        self.assertEqual(path, "/v1/tenants")
        self.assertEqual(headers.get("authorization"), "Bearer secret-key")
        self.assertEqual(
            json.loads(raw_body),
            {"name": "home", "retention_days": 30, "ingest_quota_per_sec": 100},
        )

    def test_create_tenant_uses_session_cookie_env(self) -> None:
        RecordingHandler.next_status = 201
        RecordingHandler.next_body = {
            "id": "00000000-0000-0000-0000-000000000099",
            "name": "home",
            "retention_days": 30,
            "ingest_quota_per_sec": 100,
        }
        result = self._run(
            "create",
            "--url",
            self.url,
            "--name",
            "home",
            env_overrides={"OBSERVABLE_SESSION_TOKEN": "sess-token"},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(RecordingHandler.requests[0][2].get("cookie"), "session=sess-token")

    def test_create_tenant_requires_credentials(self) -> None:
        result = self._run("create", "--url", self.url, "--name", "home")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("OBSERVABLE_API_KEY", result.stderr)
        self.assertEqual(RecordingHandler.requests, [])

    def test_create_tenant_reports_http_error_status(self) -> None:
        for code in (409, 403):
            with self.subTest(status=code):
                RecordingHandler.next_status = code
                RecordingHandler.next_body = {"error": "failed"}
                result = self._run(
                    "create",
                    "--url",
                    self.url,
                    "--name",
                    "home",
                    env_overrides={"OBSERVABLE_API_KEY": "secret-key"},
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(str(code), result.stderr)


if __name__ == "__main__":
    unittest.main()
