import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "../../components/ui/badge";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { LoadingState } from "../../components/ui/loading-state";
import { MetricCard } from "../../components/ui/metric-card";
import { Panel } from "../../components/ui/panel";
import { TablePanel } from "../../components/ui/table-panel";
import { useRuntime } from "../../hooks/useRuntime";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatTimestamp } from "../../utils/formatTimestamp";
import { AdminSurfaceNav } from "./AdminSurfaceNav";

function healthTone(health: string): "good" | "warn" | "bad" | "neutral" {
  switch (health) {
    case "healthy":
      return "good";
    case "watch":
      return "warn";
    case "breach":
      return "bad";
    default:
      return "neutral";
  }
}

export function FleetManagementPage() {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { format } = useTimeDisplay();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["admin-fleet-hosts", tenantId],
    queryFn: () => runtime.infrastructure.list(tenantId, { entity_type: "host" }),
    enabled: !!tenantId,
    retry: false,
  });

  const hosts = data?.items ?? [];
  const healthyCount = hosts.filter((h) => h.health_state === "healthy").length;
  const degradedCount = hosts.filter((h) => h.health_state === "watch" || h.health_state === "breach").length;

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Administration</div>
          <h1>Fleet management</h1>
          <p className="mt-2 max-w-3xl text-sm text-[var(--muted)]">
            Active hosts and telemetry collectors reporting to this tenant. Remote agent configuration via
            OpAMP is planned.
          </p>
        </div>
      </div>

      <AdminSurfaceNav />

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Fleet summary">
        <MetricCard label="Reporting hosts" value={hosts.length} tone="info" />
        <MetricCard label="Healthy" value={healthyCount} tone="good" />
        <MetricCard
          label="Degraded / Breach"
          value={degradedCount}
          tone={degradedCount > 0 ? "warn" : "good"}
        />
        <MetricCard label="Remote config (OpAMP)" value="Planned" tone="info" />
      </section>

      {isLoading ? (
        <LoadingState>Loading reporting hosts…</LoadingState>
      ) : isError ? (
        <ErrorState
          title="Failed to load fleet hosts"
          description={error instanceof Error ? error.message : undefined}
          onRetry={() => refetch()}
        />
      ) : hosts.length === 0 ? (
        <Panel title="No reporting hosts yet" eyebrow="Collectors">
          <EmptyState
            title="No active collectors found"
            description="Connect an OpenTelemetry Collector or host agent to see live fleet inventory here."
          />
          <div className="mt-3">
            <Link to="/setup" className="text-sm font-medium text-[var(--brand)] hover:underline">
              Configure collector setup →
            </Link>
          </div>
        </Panel>
      ) : (
        <Panel title="Reporting hosts" eyebrow="Infrastructure bridge">
          <TablePanel>
            <table className="min-w-full border-collapse text-left text-sm">
              <thead className="bg-[var(--surface-subtle)] text-[var(--muted)]">
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Host
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Environment
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Health
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Services
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Last seen
                  </th>
                </tr>
              </thead>
              <tbody>
                {hosts.map((host) => (
                  <tr key={host.entity_id} className="modern-table-row">
                    <td className="px-3 py-2 font-medium">
                      <Link
                        to="/infrastructure/$entityType/$entityId"
                        params={{ entityType: host.entity_type, entityId: host.entity_id }}
                        className="text-[var(--brand)] hover:underline"
                      >
                        {host.display_name}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-xs text-[var(--muted)]">{host.environment ?? "—"}</td>
                    <td className="px-3 py-2">
                      <Badge tone={healthTone(host.health_state)}>{host.health_state}</Badge>
                    </td>
                    <td className="px-3 py-2 text-xs text-[var(--muted)]">
                      {host.related_services.length > 0 ? host.related_services.join(", ") : "—"}
                    </td>
                    <td className="px-3 py-2 text-xs text-[var(--muted)] tabular-nums">
                      {formatTimestamp(host.last_seen_unix_nano, format)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TablePanel>
        </Panel>
      )}
    </section>
  );
}
