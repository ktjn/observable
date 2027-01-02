"""Guard the Helm lint gate against rewriting committed Chart.lock files.

`helm dependency update` re-resolves dependencies from Chart.yaml and rewrites
the tracked Chart.lock (including a fresh `generated` timestamp) on every run,
which dirties the working tree and can silently move a chart to a version other
than the one recorded in the lock. The gate must build from the committed lock
instead, so the lock stays the reproducible source of truth.
"""

from pathlib import Path
import re
import shutil
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[2]


def render_chart(chart: str, *args: str) -> str:
    helm = shutil.which("helm")
    if not helm:
        raise AssertionError("helm is required for Helm template render tests")
    result = subprocess.run(
        [helm, "template", "observable", str(ROOT / "charts" / chart), "--namespace", "observable", *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise AssertionError(f"helm template failed: {result.stderr or result.stdout}")
    return result.stdout


class HelmLintDeterminismTests(unittest.TestCase):
    def test_gate_builds_dependencies_from_the_committed_lock(self):
        script = (ROOT / "scripts/helm-lint.sh").read_text()
        self.assertNotIn(
            "helm dependency update",
            script,
            "helm-lint must not run `helm dependency update` (it rewrites Chart.lock)",
        )
        self.assertIn("helm dependency build", script)

    def test_gate_asserts_the_manifest_version_in_the_render(self):
        script = (ROOT / "scripts/helm-lint.sh").read_text()
        # The render assertion must read the manifest version, not just check
        # that some tag is present.
        self.assertIn("component-version.sh", script)
        self.assertIn("manifest pin", script)

    def test_deployments_do_not_install_unused_openfga(self):
        paths = [
            ROOT / "scripts/helm-lint.sh",
            ROOT / "scripts/kind-test.sh",
            *ROOT.glob("docker-compose*.yml"),
            *ROOT.glob("charts/observable-infra/*.yaml"),
            *ROOT.glob("charts/observable-infra/*.lock"),
            *ROOT.glob("charts/observable-infra/templates/*.yaml"),
        ]
        exclusions = (ROOT / "charts/observable-infra/.helmignore").read_text().splitlines()
        self.assertIn("charts/openfga-*.tgz", exclusions)
        self.assertIn("charts/openfga", exclusions)
        for path in paths:
            with self.subTest(path=path):
                self.assertFalse("openfga" in path.read_text(encoding="utf-8").lower(), str(path))

    def test_committed_locks_match_their_chart_versions(self):
        for chart_yaml in sorted((ROOT / "charts").glob("*/Chart.yaml")):
            lock = chart_yaml.with_name("Chart.lock")
            if not lock.exists():
                continue
            chart = chart_yaml.read_text()
            versions = re.findall(r"^\s*version:\s*\"?([0-9][0-9.]*)\"?\s*$", lock.read_text(), re.MULTILINE)
            self.assertTrue(versions, f"{lock} has no dependency versions")
            for version in versions:
                with self.subTest(chart=chart_yaml.parent.name, version=version):
                    self.assertIn(
                        version,
                        chart,
                        f"{lock} pins {version} but {chart_yaml.name} does not declare it",
                    )


class HelmChartRenderTests(unittest.TestCase):
    def test_frontend_route_defaults_and_overrides(self):
        default_render = render_chart("observable", "-s", "templates/frontend-route.yaml")
        self.assertIn("kind: HTTPRoute", default_render)
        self.assertIn("name: observable-frontend", default_render)
        self.assertIn("name: testbench-gateway", default_render)
        self.assertIn("namespace: observable", default_render)
        self.assertIn("sectionName: observable", default_render)
        self.assertIn("name: frontend", default_render)
        self.assertIn("port: 80", default_render)

        shared_gateway = render_chart(
            "observable",
            "-s",
            "templates/frontend-route.yaml",
            "--set",
            "gateway.name=traefik-gateway",
            "--set",
            "gateway.namespace=kube-system",
            "--set",
            "gateway.sectionName=web",
            "--set",
            "gateway.port=80",
            "--set",
            "gateway.zitadel.hostname=observable.example.lan",
        )
        self.assertIn("namespace: kube-system", shared_gateway)
        self.assertIn("sectionName: web", shared_gateway)
        self.assertIn('"observable.example.lan"', shared_gateway)

        explicit_host = render_chart(
            "observable",
            "-s",
            "templates/frontend-route.yaml",
            "--set",
            "gateway.zitadel.hostname=auth.example.lan",
            "--set",
            "gateway.frontend.hostname=ui.example.lan",
        )
        self.assertIn('"ui.example.lan"', explicit_host)
        self.assertNotIn('"auth.example.lan"', explicit_host)

        disabled_frontend = render_chart(
            "observable",
            "--set",
            "gateway.frontend.enabled=false",
        )
        self.assertNotIn("name: observable-frontend", disabled_frontend)
        self.assertIn("name: observable-zitadel", disabled_frontend)

        disabled_gateway = render_chart("observable", "--set", "gateway.enabled=false")
        self.assertNotIn("name: observable-frontend", disabled_gateway)
        self.assertNotIn("kind: HTTPRoute", disabled_gateway)

    def test_zitadel_route_honors_gateway_namespace_and_standard_ports(self):
        default_route = render_chart("observable", "-s", "templates/zitadel-route.yaml")
        self.assertIn("namespace: observable", default_route)
        self.assertIn('value: "localhost:8080"', default_route)

        lan_route = render_chart(
            "observable",
            "-s",
            "templates/zitadel-route.yaml",
            "--set",
            "gateway.namespace=kube-system",
            "--set",
            "zitadel.zitadel.configmapConfig.ExternalDomain=observable.example.lan",
            "--set",
            "zitadel.zitadel.configmapConfig.ExternalPort=80",
        )
        self.assertIn("namespace: kube-system", lan_route)
        self.assertIn('value: "observable.example.lan"', lan_route)
        self.assertNotIn("observable.example.lan:80", lan_route)

    def test_zitadel_bootstrap_uses_external_domain(self):
        rendered = render_chart(
            "observable",
            "-s",
            "templates/zitadel-bootstrap-job.yaml",
            "--set",
            "zitadel.zitadel.configmapConfig.ExternalDomain=observable.example.lan",
            "--set",
            "zitadel.zitadel.configmapConfig.ExternalPort=80",
        )
        self.assertIn('"observable.example.lan:80:observable-zitadel:8080"', rendered)
        self.assertIn('"observable.example.lan"', rendered)
        self.assertIn('Host: $ZITADEL_DOMAIN', rendered)
        self.assertIn('admin@observable.${ZITADEL_DOMAIN}', rendered)
        self.assertNotIn("Host: localhost", rendered)
        self.assertNotIn("Host:localhost", rendered)
        self.assertNotIn("admin@observable.localhost", rendered)

    def test_ingest_gateway_external_service(self):
        default_render = render_chart("observable", "-s", "templates/ingest-gateway.yaml")
        self.assertNotIn("name: ingest-gateway-external", default_render)

        enabled_render = render_chart(
            "observable",
            "-s",
            "templates/ingest-gateway.yaml",
            "--set",
            "services.ingestGateway.externalService.enabled=true",
        )
        self.assertIn("name: ingest-gateway-external", enabled_render)
        self.assertIn("type: LoadBalancer", enabled_render)
        ext_docs = [doc for doc in enabled_render.split("\n---\n") if "name: ingest-gateway-external" in doc]
        self.assertEqual(len(ext_docs), 1)
        ext_block = ext_docs[0]
        self.assertIn("name: otlp-grpc", ext_block)
        self.assertIn("port: 4317", ext_block)
        self.assertIn("name: otlp-http", ext_block)
        self.assertIn("port: 4318", ext_block)
        self.assertNotIn("4321", ext_block)
        self.assertNotIn("platform", ext_block)

    def test_infra_postgres_grants_connect_on_postgres_db(self):
        rendered = render_chart("observable-infra", "-s", "templates/postgres.yaml")
        self.assertIn("GRANT CONNECT ON DATABASE postgres TO observable;", rendered)

    def test_infra_clickhouse_is_single_node_statefulset(self):
        rendered = render_chart("observable-infra", "-s", "templates/clickhouse.yaml")
        self.assertIn("kind: StatefulSet", rendered)
        self.assertIn("name: clickhouse", rendered)
        self.assertIn("serviceName: clickhouse", rendered)
        self.assertIn("replicas: 1", rendered)
        self.assertIn("volumeClaimTemplates:", rendered)
        self.assertIn("path: /ping", rendered)
        self.assertNotIn("kind: Deployment", rendered)

        ephemeral = render_chart(
            "observable-infra",
            "-s",
            "templates/clickhouse.yaml",
            "--set",
            "clickhouse.persistence.enabled=false",
        )
        self.assertIn("emptyDir: {}", ephemeral)
        self.assertNotIn("volumeClaimTemplates:", ephemeral)

        for rel in ("scripts/kind-test.sh", "docs/runbooks/kubernetes-failure-drills.md"):
            text = (ROOT / rel).read_text()
            self.assertNotIn("deployment clickhouse", text, f"{rel} still references deployment clickhouse")
            self.assertNotIn("deployment/clickhouse", text, f"{rel} still references deployment/clickhouse")


if __name__ == "__main__":
    unittest.main()
