import importlib.util
import io
import json
import unittest
from tempfile import TemporaryDirectory
from contextlib import ExitStack, redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch


SCRIPT = Path(__file__).resolve().parents[1] / "platform-exercise.py"
SPEC = importlib.util.spec_from_file_location("platform_exercise", SCRIPT)
exercise = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exercise)
SEEDED_TENANT = "00000000-0000-0000-0000-000000000002"


class GrowthExerciseTests(unittest.TestCase):
    def test_growth_seeds_channel_and_all_rules_in_the_ingest_credentials_tenant(self):
        class FixtureCaptured(Exception):
            pass

        with patch.object(exercise, "psql", side_effect=FixtureCaptured) as postgres:
            with self.assertRaises(FixtureCaptured):
                exercise.main(["growth"])
        sql = postgres.call_args.args[0]
        self.assertIn("INSERT INTO alerting.notification_channels", sql)
        self.assertIn("INSERT INTO alerting.alert_rules", sql)
        self.assertEqual(sql.count(f"'{SEEDED_TENANT}'"), exercise.figures()["growth"]["rules"] + 1)

    def run_growth(self, *, active=1000, quiet=False, detection=3, missing_firing=False,
                   tenant=SEEDED_TENANT, dispatch=1, wrong_id=None, foreign_quiet=False,
                   notify_only_later_firing=False):
        growth = exercise.figures()["growth"]
        clock = Mock()
        wall = 1_800_000_000.0
        clock.monotonic.side_effect = clock.time.side_effect = lambda: wall

        def sleep(seconds):
            nonlocal wall
            wall += seconds

        clock.sleep.side_effect = sleep
        points = {}
        canary_firings = {}
        receipts = []
        span_observations = iter((75000, 80000))

        def receive_point(url, key, body):
            name = body["resourceMetrics"][0]["scopeMetrics"][0]["metrics"][0]["name"]
            _, run, _, number = name.split("_")
            rule = f"w5c {run} {number}"
            points[name] = wall
            canary_firings[rule] = wall + detection
            received = datetime.fromtimestamp(wall + detection + dispatch, timezone.utc).isoformat()
            receipts.append({"received_at": received, "payload": {
                "rule_name": rule, "tenant_id": tenant, "state": "active",
                "rule_id": f"rule-{number}", "firing_id": f"firing-{number}",
            }})
            if wrong_id and number == "0":
                receipts[-1]["payload"][wrong_id] = "another-id"
            if notify_only_later_firing and number == "0":
                receipts[-1]["payload"]["firing_id"] = "later-firing"
            if foreign_quiet and number == "0":
                receipts.append({"received_at": received, "payload": {
                    "rule_name": f"w5c {run} 500", "tenant_id": "other", "state": "active",
                }})
            return True

        def postgres(sql):
            self.assertIn(f"'{tenant}'", sql)
            if sql.startswith(("BEGIN", "UPDATE")):
                return ""
            if "alerting.alert_firings" in sql:
                rows = list(canary_firings.items())
                if quiet:
                    rows.append((rows[0][0].rsplit(" ", 1)[0] + " 500", wall))
                if missing_firing:
                    rows.pop(0)
                if "f.firing_id" in sql:
                    lines = [f"{name}|rule-{name.split()[-1]}|firing-{name.split()[-1]}|{start}"
                             for name, start in rows]
                    if notify_only_later_firing:
                        first_rule, first_start = rows[0]
                        lines.append(f"{first_rule}|rule-0|later-firing|{first_start + 0.5}")
                    return "\n".join(lines)
                return "\n".join(f"{name}|{start}" for name, start in rows)
            return str(active if "silenced = false" in sql else growth["rules"])

        def clickhouse(sql):
            self.assertIn(f"'{tenant}'", sql)
            if "observable.spans" in sql:
                return f"{next(span_observations)}\t500"
            return "\n".join(points)

        def accept_spans(url, key, run, config, stop, stats):
            stats.update(sent=100000, failed=0, seconds=20)

        with ExitStack() as stack:
            stack.enter_context(patch.dict(exercise.os.environ, {"EXERCISE_TENANT_ID": tenant}))
            for name, replacement in {
                "time": clock, "psql": postgres, "clickhouse": clickhouse,
                "ingest": accept_spans, "post": receive_point, "sink_events": lambda path: receipts,
            }.items():
                stack.enter_context(patch.object(exercise, name, replacement))
            views = stack.enter_context(patch.object(exercise, "Views"))
            views.return_value.verdict.return_value = ({}, [])
            output = stack.enter_context(redirect_stdout(io.StringIO()))
            status = exercise.main(["growth"])
            return status, json.loads(output.getvalue())

    def test_growth_evidence_separates_persisted_spans_firings_and_notifications(self):
        status, report = self.run_growth()
        self.assertEqual(status, 0, report["misses"])
        self.assertEqual(report["ingest"]["sent"], 100000)
        self.assertEqual(report["ingest"]["persisted_spans_at_observation"], 75000)
        self.assertEqual(report["ingest"]["persisted_services_at_observation"], 500)
        self.assertEqual(set(report["detection_seconds"].values()), {3.0})
        self.assertEqual(set(report["notification_seconds"].values()), {4.0})
        self.assertEqual(report["ingest"]["accepted_minus_persisted_at_observation"], 25000)
        self.assertEqual(report["ingest"]["accepted_minus_persisted_after_drain"], 20000)
        self.assertEqual(report["ingest"]["persistence_evidence"], "counts_differ_after_drain")

    def test_growth_requires_the_full_unsilenced_rule_population(self):
        status, report = self.run_growth(active=999)
        self.assertEqual(status, 1, report)
        self.assertEqual(report["rules_active"], 999)

    def test_growth_detects_a_quiet_firing_without_a_webhook(self):
        status, report = self.run_growth(quiet=True)
        self.assertEqual(status, 1, report)
        self.assertEqual(report["quiet_firings"], 1)

    def test_growth_cannot_substitute_a_webhook_for_a_persisted_canary_firing(self):
        status, report = self.run_growth(missing_firing=True)
        self.assertEqual(status, 1, report)
        self.assertEqual(report["notifications_lost"], 1)
        self.assertEqual(len(report["detection_seconds"]), 9)

    def test_growth_disallows_spending_the_dispatch_allowance_on_detection(self):
        status, report = self.run_growth(detection=61)
        self.assertEqual(status, 1, report)
        self.assertEqual(set(report["detection_seconds"].values()), {61.0})

    def test_growth_uses_the_selected_tenant_for_every_store_and_sink(self):
        status, report = self.run_growth(tenant="0bbdc251-e834-4c54-8df3-9320da862561")
        self.assertEqual(status, 0, report["misses"])

    def test_growth_rejects_invalid_tenant_ids_before_provisioning(self):
        with patch.dict(exercise.os.environ, {"EXERCISE_TENANT_ID": "invalid"}):
            with patch.object(exercise, "psql", side_effect=AssertionError("fixture created")):
                with self.assertRaises(ValueError):
                    exercise.main(["growth"])

    def test_growth_measures_actual_notification_dispatch(self):
        status, report = self.run_growth(dispatch=11)
        self.assertEqual(status, 1, report)
        self.assertEqual(set(report["dispatch_seconds"].values()), {11.0})

    def test_growth_receipts_must_match_the_persisted_rule_and_firing(self):
        for field in ("rule_id", "firing_id"):
            with self.subTest(field=field):
                status, report = self.run_growth(wrong_id=field)
                self.assertEqual(status, 1, report)
                self.assertEqual(report["notifications_lost"], 1)

    def test_growth_rejects_receipts_that_predate_their_firing(self):
        status, report = self.run_growth(dispatch=-1)
        self.assertEqual(status, 1, report)
        self.assertTrue(any("before its persisted firing" in miss for miss in report["misses"]))

    def test_growth_requires_receipt_for_the_first_detected_firing(self):
        status, report = self.run_growth(notify_only_later_firing=True)
        self.assertEqual(status, 1, report["misses"])
        self.assertEqual(report["notifications_lost"], 1)
        self.assertEqual(len(report["detection_seconds"]), 10)

    def test_growth_ignores_another_tenants_quiet_notice(self):
        status, report = self.run_growth(foreign_quiet=True)
        self.assertEqual(status, 0, report["misses"])

    def test_sink_reads_completed_json_lines_during_concurrent_appends(self):
        with TemporaryDirectory() as directory:
            path = Path(directory, "notifications.jsonl")
            path.write_bytes(b'{"payload": {}}\n{"pay')
            self.assertEqual(exercise.sink_events(path), [{"payload": {}}])
            path.write_bytes(b'{"payload": {}}\n{"pay\n')
            with self.assertRaises(json.JSONDecodeError):
                exercise.sink_events(path)


if __name__ == "__main__":
    unittest.main()
