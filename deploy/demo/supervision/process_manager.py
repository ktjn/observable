from __future__ import annotations

import json
import os
import signal
import subprocess
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable


class StartupError(RuntimeError):
    """Raised when a supervised process fails to start or become ready."""


@dataclass
class ProcessSpec:
    name: str
    argv: list[str]
    env: dict[str, str] | None = None
    cwd: str | None = None
    uid: int | None = None
    gid: int | None = None
    critical: bool = True
    ready_check: Callable[[], bool] | None = None
    ready_timeout_s: float = 30.0
    ready_interval_s: float = 0.25
    stop_timeout_s: float = 10.0
    shutdown_priority: int = 50


@dataclass
class ManagedChild:
    spec: ProcessSpec
    proc: subprocess.Popen[bytes]
    state: str = "starting"
    exit_code: int | None = None


class ProcessManager:
    """Supervises demo child processes, readiness probes, reaping, and ordered shutdown."""

    def __init__(
        self,
        *,
        status_bind: tuple[str, int] = ("127.0.0.1", 18080),
        stop_hook: Callable[[str], None] | None = None,
        log_fn: Callable[[str], None] | None = None,
    ) -> None:
        self.status_bind = status_bind
        self.stop_hook = stop_hook
        self.log_fn = log_fn or (lambda msg: print(msg, flush=True))
        self.status = "starting"
        self.failure_reason: str | None = None
        self.children: dict[str, ManagedChild] = {}
        self.start_order: list[str] = []
        self._lock = threading.Lock()
        self._shutdown_event = threading.Event()
        self._sigchld_event = threading.Event()
        self._server: ThreadingHTTPServer | None = None
        self._server_thread: threading.Thread | None = None

    @property
    def status_port(self) -> int:
        if self._server is None:
            return self.status_bind[1]
        return int(self._server.server_address[1])

    def start_status_server(self) -> None:
        manager = self

        class HealthHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                if self.path != "/healthz":
                    self.send_response(404)
                    self.end_headers()
                    return
                payload, code = manager.health_payload()
                body = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

        self._server = ThreadingHTTPServer(self.status_bind, HealthHandler)
        self._server_thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._server_thread.start()

    def stop_status_server(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._server_thread is not None:
            self._server_thread.join(timeout=2.0)
            self._server_thread = None

    def health_payload(self) -> tuple[dict[str, object], int]:
        with self._lock:
            components = {name: child.state for name, child in self.children.items()}
            payload: dict[str, object] = {
                "status": self.status,
                "components": components,
            }
            if self.failure_reason:
                payload["error"] = self.failure_reason
            code = 200 if self.status == "ready" else 503
            return payload, code

    def request_shutdown(self) -> None:
        self._shutdown_event.set()

    def install_signal_handlers(self) -> None:
        def _on_stop(_signum: int, _frame: object) -> None:
            self.request_shutdown()

        signal.signal(signal.SIGTERM, _on_stop)
        signal.signal(signal.SIGINT, _on_stop)
        if hasattr(signal, "SIGCHLD"):
            signal.signal(signal.SIGCHLD, lambda _s, _f: self._sigchld_event.set())

    def _spawn(self, spec: ProcessSpec) -> subprocess.Popen[bytes]:
        kwargs: dict[str, object] = {
            "cwd": spec.cwd,
            "env": spec.env,
            "stdin": subprocess.DEVNULL,
        }
        if os.name == "posix":
            kwargs["start_new_session"] = True
            if spec.uid is not None and os.geteuid() == 0:
                kwargs["user"] = spec.uid
                kwargs["extra_groups"] = []
                if spec.gid is not None:
                    kwargs["group"] = spec.gid
        return subprocess.Popen(spec.argv, **kwargs)  # type: ignore[arg-type]

    def _reap_zombies(self) -> None:
        if os.name != "posix":
            return
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                break
            if pid <= 0:
                break
            code = os.waitstatus_to_exitcode(status)
            with self._lock:
                for child in self.children.values():
                    if child.proc.pid == pid:
                        child.proc.returncode = code
                        child.exit_code = code
                        if child.state != "stopped":
                            child.state = "stopped" if code == 0 else "failed"

    def start_one(self, spec: ProcessSpec) -> ManagedChild:
        proc = self._spawn(spec)
        child = ManagedChild(spec=spec, proc=proc, state="starting")
        with self._lock:
            self.children[spec.name] = child
            self.start_order.append(spec.name)

        deadline = time.monotonic() + spec.ready_timeout_s
        while True:
            self._reap_zombies()
            polled = child.proc.poll()
            if polled is not None:
                child.exit_code = polled
                child.state = "failed"
                raise StartupError(f"process {spec.name} exited during startup with code {polled}")

            if spec.ready_check is None or spec.ready_check():
                with self._lock:
                    child.state = "running"
                return child

            if self._shutdown_event.is_set():
                raise StartupError(f"shutdown requested while waiting for {spec.name}")

            if time.monotonic() >= deadline:
                child.state = "failed"
                raise StartupError(
                    f"process {spec.name} did not become ready within {spec.ready_timeout_s:.1f}s"
                )
            time.sleep(spec.ready_interval_s)

    def start_all(self, specs: list[ProcessSpec]) -> None:
        try:
            for spec in specs:
                self.start_one(spec)
        except Exception as exc:
            with self._lock:
                self.status = "failed"
                self.failure_reason = str(exc)
            self.stop_all(mark_stopping=False)
            raise
        with self._lock:
            self.status = "ready"

    def _signal_group(self, proc: subprocess.Popen[bytes], sig: int) -> None:
        if os.name == "posix":
            try:
                os.killpg(proc.pid, sig)
                return
            except ProcessLookupError:
                return
            except PermissionError:
                pass
        if sig == signal.SIGTERM:
            proc.terminate()
        else:
            proc.kill()

    def _stop_child(self, child: ManagedChild) -> None:
        if self.stop_hook is not None:
            self.stop_hook(child.spec.name)
        proc = child.proc
        if proc.poll() is not None:
            child.exit_code = proc.returncode
            with self._lock:
                child.state = "stopped"
            return

        self._signal_group(proc, signal.SIGTERM)
        deadline = time.monotonic() + child.spec.stop_timeout_s
        while time.monotonic() < deadline:
            self._reap_zombies()
            if proc.poll() is not None:
                child.exit_code = proc.returncode
                with self._lock:
                    child.state = "stopped"
                return
            time.sleep(0.05)

        self._signal_group(proc, signal.SIGKILL)
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            pass
        self._reap_zombies()
        child.exit_code = proc.returncode
        with self._lock:
            child.state = "stopped"

    def stop_all(self, *, mark_stopping: bool = True) -> None:
        with self._lock:
            if mark_stopping and self.status != "failed":
                self.status = "stopping"
            order = [
                name
                for _, name in sorted(
                    enumerate(self.start_order),
                    key=lambda item: (self.children[item[1]].spec.shutdown_priority, item[0]),
                    reverse=True,
                )
            ]
        for name in order:
            child = self.children.get(name)
            if child is not None:
                self._stop_child(child)
        self._reap_zombies()

    def supervise(self, poll_interval_s: float = 0.2) -> int:
        while not self._shutdown_event.is_set():
            self._reap_zombies()
            failed_child: ManagedChild | None = None
            with self._lock:
                for name in self.start_order:
                    child = self.children[name]
                    polled = child.proc.poll()
                    if polled is not None:
                        child.exit_code = polled
                        if child.spec.critical:
                            child.state = "failed"
                            failed_child = child
                            break
                        if child.state != "stopped":
                            child.state = "stopped" if polled == 0 else "failed"
            if failed_child is not None:
                msg = f"critical process {failed_child.spec.name} exited unexpectedly (code {failed_child.exit_code})"
                self.log_fn(msg)
                with self._lock:
                    self.status = "failed"
                    self.failure_reason = msg
                self.stop_all(mark_stopping=False)
                return failed_child.exit_code if (failed_child.exit_code or 0) != 0 else 1

            self._sigchld_event.clear()
            self._shutdown_event.wait(timeout=poll_interval_s)

        self.stop_all(mark_stopping=True)
        return 0
