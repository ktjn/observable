import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
FIRST = "a" * 64
SECOND = "b" * 64
TARGETS = ("ingest-gateway", "query-api", "alert-evaluator", "health-service", "frontend")
IDS = (FIRST, SECOND, "c" * 64, "d" * 64, "e" * 64)
DISCOVERY = ["compose", "ps", "--status", "running", "--orphans=false", "--no-trunc", "--format", "{{.ID}}", "{{.Service}}"]


class WatchdogDrillTests(unittest.TestCase):
    def run_drill(self, *, late=False, repeat=False, foreign_port=False, restart_exit=False, slow_inspect=False,
                  endpoint="npipe:////./pipe/dockerDesktopLinuxEngine"):
        git_bash = Path(os.environ.get("ProgramFiles", "/")) / "Git/bin/bash.exe"
        bash = str(git_bash) if git_bash.is_file() else "bash"
        self.assertIsNotNone(shutil.which("jq"), "The watchdog drill requires jq")

        with tempfile.TemporaryDirectory() as temp:
            fixture = Path(temp).resolve()
            out = fixture / "out"
            trace = fixture / "docker.log"
            rows = "\n".join(f"{cid} {name}" for cid, name in zip(IDS, TARGETS))
            commands = {
                "curl": "exit 0",
                "sleep": "exit 0",
                "python3": 'if [[ "$1" == -c ]]; then echo 25; fi',
                "date": """
clock=100
if [[ -f "$FIXTURE/clock" ]]; then clock=$(cat "$FIXTURE/clock"); fi
if [[ -f "$FIXTURE/restart-clock" ]]; then
    clock=$(cat "$FIXTURE/restart-clock")
    echo "$((clock + 60))" > "$FIXTURE/restart-clock"
fi
case "$1" in
    +%s) echo "$clock" ;;
    +%s%3N) echo "${clock}000" ;;
    *) exit 2 ;;
esac
""",
                "docker": f"""
printf '%s\n' "$*" >> "$FIXTURE/docker.log"
case "$1 $2" in
    'context inspect')
        printf 'desktop-linux %s\n' "$TEST_ENDPOINT"
        ;;
    'compose ps')
        if [[ "$*" == *--format* ]]; then
            printf '%s\n' '{rows}'
        else
            printf '%s\n' {' '.join(IDS)}
        fi
        ;;
    'port {FIRST}')
        if [[ "$FOREIGN_PORT" == 1 ]]; then echo '0.0.0.0:14318'; else echo '0.0.0.0:4318'; fi
        ;;
    'port {SECOND}')
        echo '127.0.0.1:8090'
        ;;
    'port {IDS[2]}')
        echo '0.0.0.0:4322'
        ;;
    'port {IDS[3]}')
        echo '0.0.0.0:4326'
        ;;
    'port {IDS[4]}')
        echo '0.0.0.0:5173'
        ;;
    'stop --time'|'compose stop')
        cat "$FIXTURE/loss" >> "$DRILL_OUT/notifications.jsonl"
        [[ "$LATE" == 1 ]] && echo 126 > "$FIXTURE/clock"
        ;;
    'start {FIRST}'|'compose start')
        if [[ "$RESTART_EXIT" == 1 ]]; then
            if [[ "$KEEP_EXITING" == 1 ]]; then
                cat "$FIXTURE/recovery" >> "$DRILL_OUT/notifications.jsonl"
            else
                grep -v '"alert-evaluator"' "$FIXTURE/recovery" >> "$DRILL_OUT/notifications.jsonl"
            fi
            echo 127 > "$FIXTURE/restart-clock"
        else
            cat "$FIXTURE/recovery" >> "$DRILL_OUT/notifications.jsonl"
        fi
        ;;
    'inspect --format')
        if [[ "$SLOW_INSPECT" == 1 ]]; then echo 400 > "$FIXTURE/clock"; fi
        shift 3
        for id; do
            if [[ "$id" == '{IDS[2]}' && "$RESTART_EXIT" == 1 && ( "$KEEP_EXITING" == 1 || ! -f "$FIXTURE/retried" ) ]]; then
                printf '%s exited\n' "$id"
            else
                printf '%s running\n' "$id"
            fi
        done
        ;;
    'start {IDS[2]}')
        if [[ ! -f "$FIXTURE/retried" ]]; then
            touch "$FIXTURE/retried"
            if [[ "$KEEP_EXITING" != 1 ]]; then
                grep '"alert-evaluator"' "$FIXTURE/recovery" >> "$DRILL_OUT/notifications.jsonl"
            fi
        fi
        ;;
    *) exit 2 ;;
esac
exit 0
""",
            }
            for name, command in commands.items():
                path = fixture / name
                path.write_text("#!/usr/bin/env bash\n" + command + "\n", encoding="utf-8", newline="\n")
                path.chmod(0o755)
            for name, event, at in (
                ("loss", "monitored_target_lost", "02:05.001" if late else "02:04.500"),
                ("recovery", "monitored_target_recovered", "02:08.000"),
            ):
                (fixture / name).write_text(
                    "".join(
                        json.dumps({"received_at": f"1970-01-01T00:{at}Z", "payload": {"event": event, "target": t}})
                        + "\n"
                        for t in TARGETS
                    ),
                    encoding="utf-8",
                )
            env = os.environ | {
                "FIXTURE": fixture.as_posix(),
                "DRILL_OUT": out.as_posix(),
                "LATE": str(int(late)),
                "REPEAT": str(int(repeat)),
                "FOREIGN_PORT": str(int(foreign_port)),
                "RESTART_EXIT": str(int(bool(restart_exit))),
                "KEEP_EXITING": str(int(restart_exit == "always")),
                "SLOW_INSPECT": str(int(slow_inspect)),
                "WATCHDOG_SINK_PORT": "0",
                "FRONTEND_PORT": "5173",
                "TEST_ENDPOINT": endpoint,
            }
            result = subprocess.run(
                [bash, "-c", '''
if command -v cygpath >/dev/null; then FIXTURE=$(cygpath -u "$FIXTURE"); fi
export PATH="$FIXTURE:$PATH"
[[ $(command -v docker) == "$FIXTURE/docker" ]] || exit 91
bash scripts/watchdog-drill.sh || exit $?
if [[ "$REPEAT" == 1 ]]; then bash scripts/watchdog-drill.sh; fi
'''],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                timeout=60,
            )
            self.assertTrue(trace.is_file(), result.stderr or result.stdout or str(result.returncode))
            reports = sorted(fixture.glob("out*/report.json"))
            return result, trace.read_text().splitlines(), {p.parent.name: json.loads(p.read_text()) for p in reports}

    def test_restores_only_the_containers_running_before_the_drill(self):
        result, commands, reports = self.run_drill()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(commands[1].split(), DISCOVERY)
        self.assertEqual([line.split()[1:] for line in commands if line.startswith("port ")], [
            [cid, port] for cid, port in zip(IDS, ("4318/tcp", "8090/tcp", "4322/tcp", "4326/tcp", "80/tcp"))
        ])
        self.assertIn(["stop", "--time", "0", *IDS], [line.split() for line in commands])
        self.assertEqual([line.split() for line in commands if line.startswith("start ")], [["start", *IDS]])
        report = reports["out"]
        self.assertEqual(report["lost_notified"], 5)
        self.assertEqual(report["recovered_notified"], 5)

    def test_rejects_all_loss_notifications_received_after_the_budget(self):
        result, _, reports = self.run_drill(late=True)
        report = reports["out"]
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertFalse(report["passed"])
        self.assertEqual(report["detection_budget_seconds"], 25)
        self.assertEqual(report["lost_notified"], 0)
        self.assertEqual(report["recovered_notified"], 5)

    def test_repeated_drill_preserves_previous_report(self):
        result, _, reports = self.run_drill(repeat=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(reports), 2)
        self.assertIn("out", reports)
        self.assertTrue(all(report["passed"] for report in reports.values()))
        for path in reports:
            self.assertIn(f"/{path}/report.json", result.stdout)

    def test_refuses_to_stop_project_with_different_published_port(self):
        result, commands, reports = self.run_drill(foreign_port=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("ingest-gateway", result.stdout)
        self.assertTrue(all(command.startswith(("context inspect ", "compose ps ", "port ")) for command in commands))
        self.assertEqual(reports, {})

    def test_refuses_remote_docker_context_before_any_project_command(self):
        for endpoint in ("ssh://ops@example.test", "tcp://192.0.2.1:2375", "npipe:////host/pipe/docker_engine"):
            with self.subTest(endpoint=endpoint):
                result, commands, reports = self.run_drill(endpoint=endpoint)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertEqual(len(commands), 1)
                self.assertTrue(commands[0].startswith("context inspect "))
                self.assertIn("local Docker endpoint", result.stdout)
                self.assertEqual(reports, {})

    def test_recovers_captured_service_that_exits_after_initial_restart(self):
        result, commands, reports = self.run_drill(restart_exit=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        restarts = [command.split() for command in commands if command.startswith("start ")]
        self.assertEqual(restarts, [["start", *IDS], ["start", IDS[2]]])
        self.assertEqual(reports["out"]["recovered_notified"], len(TARGETS))

    def test_reports_failed_recovery_when_a_container_keeps_exiting(self):
        result, commands, reports = self.run_drill(restart_exit="always")
        self.assertEqual(result.returncode, 1, result.stderr)
        report = reports["out"]
        self.assertEqual(report["recovered_notified"], len(TARGETS))
        self.assertEqual(report["containers_running"], len(IDS) - 1)
        self.assertFalse(report["passed"])
        restarts = [command.split() for command in commands if command.startswith("start ")]
        self.assertGreater(len(restarts), 1)
        self.assertTrue(all(args == ["start", IDS[2]] for args in restarts[1:]))

    def test_rejects_container_state_observed_after_recovery_deadline(self):
        result, _, reports = self.run_drill(slow_inspect=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        report = reports["out"]
        self.assertEqual(report["recovered_notified"], len(TARGETS))
        self.assertEqual(report["containers_running"], len(IDS))
        self.assertFalse(report["passed"])
