import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { CopyButton } from "../components/ui/copy-button";
import { ErrorState } from "../components/ui/error-state";
import { Input } from "../components/ui/input";
import { Panel } from "../components/ui/panel";
import { AdminSurfaceNav } from "../features/admin/AdminSurfaceNav";
import {
  OTLP_GRPC_ENDPOINT,
  OTLP_HTTP_JSON_LOGS,
  OTLP_HTTP_JSON_METRICS,
  OTLP_HTTP_JSON_TRACES,
} from "../api/setup";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

type SnippetTab = "collector" | "node" | "python" | "go" | "curl";

const SNIPPET_TABS: { id: SnippetTab; label: string }[] = [
  { id: "collector", label: "OTel Collector" },
  { id: "node", label: "Node.js" },
  { id: "python", label: "Python" },
  { id: "go", label: "Go" },
  { id: "curl", label: "curl" },
];

function buildSnippet(
  id: SnippetTab,
  serviceName: string,
  envName: string,
  tokenPlaceholder: string,
): string {
  const svc = serviceName.trim() || "checkout-api";
  const env = envName.trim() || "production";
  const token = tokenPlaceholder.trim() || "<YOUR_INGEST_TOKEN>";

  switch (id) {
    case "collector":
      return `exporters:
  otlp:
    endpoint: ${OTLP_GRPC_ENDPOINT}
    headers:
      x-api-key: "${token}"
service:
  pipelines:
    traces:
      exporters: [otlp]`;
    case "node":
      return `OTEL_SERVICE_NAME=${svc} \\
OTEL_RESOURCE_ATTRIBUTES=deployment.environment=${env} \\
OTEL_EXPORTER_OTLP_ENDPOINT=${OTLP_GRPC_ENDPOINT} \\
OTEL_EXPORTER_OTLP_HEADERS="x-api-key=${token}" \\
npx @opentelemetry/auto-instrumentations-node`;
    case "python":
      return `OTEL_SERVICE_NAME=${svc} \\
OTEL_RESOURCE_ATTRIBUTES=deployment.environment=${env} \\
OTEL_EXPORTER_OTLP_ENDPOINT=${OTLP_GRPC_ENDPOINT} \\
OTEL_EXPORTER_OTLP_HEADERS="x-api-key=${token}" \\
opentelemetry-instrument python app.py`;
    case "go":
      return `import "go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"

exporter, err := otlptracehttp.New(ctx,
  otlptracehttp.WithEndpointURL("${OTLP_HTTP_JSON_TRACES}"),
  otlptracehttp.WithHeaders(map[string]string{"x-api-key": "${token}"}),
)`;
    case "curl":
      return `curl -X POST ${OTLP_HTTP_JSON_TRACES} \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${token}" \\
  -d '{"resourceSpans":[]}'`;
  }
}

export default function SetupPage() {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const [activeTab, setActiveTab] = useState<SnippetTab>("collector");
  const [serviceName, setServiceName] = useState("checkout-api");
  const [envName, setEnvName] = useState("production");
  const [tokenPlaceholder, setTokenPlaceholder] = useState("<YOUR_INGEST_TOKEN>");
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["setup", "first-signal", tenantId],
    queryFn: () => runtime.setup.getFirstSignalStatus(tenantId),
    refetchInterval: (query) => (query.state.data?.state === "waiting" ? 5_000 : false),
    retry: false,
  });

  const statusText = isLoading
    ? "Checking telemetry"
    : data?.state === "detected"
      ? "First signal detected"
      : data?.state === "error"
        ? "First signal check failed"
        : "Waiting for first signal";

  const activeSnippet = SNIPPET_TABS.find((s) => s.id === activeTab) ?? SNIPPET_TABS[0];
  const activeCode = buildSnippet(activeSnippet.id, serviceName, envName, tokenPlaceholder);

  return (
    <section className="page-stack" aria-labelledby="setup-heading">
      <div className="page-header flex-wrap gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Onboarding</div>
          <h1 id="setup-heading">Setup</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/getting-started" className="text-xs font-medium text-[var(--brand)] hover:underline">
            Onboarding wizard →
          </Link>
          <Link to="/setup/tokens" className="text-xs font-medium text-[var(--brand)] hover:underline">
            Manage ingestion tokens →
          </Link>
          <Link to="/setup/llm" className="text-xs font-medium text-[var(--brand)] hover:underline">
            Configure LLM →
          </Link>
          <Button variant="secondary" onClick={() => void refetch()}>
            Recheck
          </Button>
        </div>
      </div>

      <AdminSurfaceNav />

      <div className="detail-grid">
        <Panel eyebrow="Local ingest" title="Collector endpoint">
          <dl className="definition-grid">
            <div>
              <dt>OTLP gRPC Ingestion URL</dt>
              <dd className="flex items-center gap-1.5">
                <code className="text-xs">{OTLP_GRPC_ENDPOINT}</code>
                <CopyButton value={OTLP_GRPC_ENDPOINT} label="Copy OTLP gRPC URL" visibility="always" />
              </dd>
            </div>
            <div>
              <dt>OTLP HTTP/JSON Traces</dt>
              <dd className="flex items-center gap-1.5">
                <code className="text-xs">{OTLP_HTTP_JSON_TRACES}</code>
                <CopyButton value={OTLP_HTTP_JSON_TRACES} label="Copy Traces URL" visibility="always" />
              </dd>
            </div>
            <div>
              <dt>OTLP HTTP/JSON Metrics</dt>
              <dd className="flex items-center gap-1.5">
                <code className="text-xs">{OTLP_HTTP_JSON_METRICS}</code>
                <CopyButton value={OTLP_HTTP_JSON_METRICS} label="Copy Metrics URL" visibility="always" />
              </dd>
            </div>
            <div>
              <dt>OTLP HTTP/JSON Logs</dt>
              <dd className="flex items-center gap-1.5">
                <code className="text-xs">{OTLP_HTTP_JSON_LOGS}</code>
                <CopyButton value={OTLP_HTTP_JSON_LOGS} label="Copy Logs URL" visibility="always" />
              </dd>
            </div>
          </dl>
        </Panel>

        <Panel
          eyebrow="Validation"
          title="First signal"
          actions={
            <div className="flex items-center gap-2">
              {!isError && data?.state === "waiting" && (
                <span className="text-[11px] text-[var(--muted)]">Auto-checking every 5s</span>
              )}
              <Badge tone={isError ? "bad" : data?.state === "detected" ? "good" : "warn"}>
                {isError ? "Unavailable" : statusText}
              </Badge>
            </div>
          }
        >
          {isError ? (
            <ErrorState
              title="First signal check unavailable"
              description={error instanceof Error ? error.message : undefined}
              onRetry={() => void refetch()}
            />
          ) : (
            <dl className="definition-grid">
              <div>
                <dt>Traces</dt>
                <dd>{data?.traces ?? 0}</dd>
              </div>
              <div>
                <dt>Logs</dt>
                <dd>{data?.logs ?? 0}</dd>
              </div>
              <div>
                <dt>Metrics</dt>
                <dd>{data?.metrics ?? 0}</dd>
              </div>
            </dl>
          )}
        </Panel>
      </div>

      <Panel eyebrow="Instrumentation" title="Quickstart snippets">
        <section aria-label="Quickstart snippets" className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase text-[var(--muted)]">Service name</span>
              <Input
                aria-label="Service name"
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase text-[var(--muted)]">Environment</span>
              <Input aria-label="Environment" value={envName} onChange={(e) => setEnvName(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase text-[var(--muted)]">Token</span>
              <Input
                aria-label="Token placeholder"
                value={tokenPlaceholder}
                onChange={(e) => setTokenPlaceholder(e.target.value)}
              />
            </label>
          </div>
          <div
            role="tablist"
            aria-label="SDK quickstarts"
            className="flex flex-wrap gap-1 border-b border-[var(--border)] pb-2"
          >
            {SNIPPET_TABS.map((snippet) => {
              const selected = snippet.id === activeSnippet.id;
              return (
                <button
                  key={snippet.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(snippet.id)}
                  className={[
                    "rounded px-2.5 py-1 text-xs font-semibold transition-colors",
                    selected
                      ? "bg-[var(--brand)] text-[var(--bg)]"
                      : "text-[var(--muted)] hover:text-[var(--text)]",
                  ].join(" ")}
                >
                  {snippet.label}
                </button>
              );
            })}
          </div>
          <div className="relative rounded border border-[var(--border)] bg-[var(--surface-inset)] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--muted)]">{activeSnippet.label}</span>
              <CopyButton
                value={activeCode}
                label={`Copy ${activeSnippet.label} snippet`}
                visibility="always"
              />
            </div>
            <pre className="m-0 overflow-x-auto text-xs font-mono text-[var(--text)]">
              <code>{activeCode}</code>
            </pre>
          </div>
        </section>
      </Panel>
    </section>
  );
}
