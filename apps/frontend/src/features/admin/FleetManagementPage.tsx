import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { CopyableText } from "../../components/ui/copy-button";
import { DataFreshness } from "../../components/ui/data-freshness";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { MetricCard } from "../../components/ui/metric-card";
import { Panel } from "../../components/ui/panel";
import { Select, SelectOption } from "../../components/ui/select";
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
  const [searchQuery, setSearchQuery] = useState("");
  const [healthFilter, setHealthFilter] = useState<"all" | "healthy" | "watch" | "breach">("all");
  const [envFilter, setEnvFilter] = useState("all");

  const { data, dataUpdatedAt, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["admin-fleet-hosts", tenantId],
    queryFn: () => runtime.infrastructure.list(tenantId, { entity_type: "host" }),
    enabled: !!tenantId,
    retry: false,
  });

  const hosts = data?.items ?? [];
  const healthyCount = hosts.filter((h) => h.health_state === "healthy").length;
  const degradedCount = hosts.filter((h) => h.health_state === "watch" || h.health_state === "breach").length;
  const environments = useMemo(
    () => Array.from(new Set(hosts.map((h) => h.environment).filter((e): e is string => Boolean(e)))).sort(),
    [hosts],
  );
  const filteredHosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return hosts.filter((h) => {
      if (healthFilter !== "all" && h.health_state !== healthFilter) return false;
      if (envFilter !== "all" && (h.environment ?? "") !== envFilter) return false;
      if (q) {
        const hay = `${h.display_name} ${h.entity_id} ${h.related_services.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [hosts, searchQuery, healthFilter, envFilter]);
  const hasFilters = Boolean(searchQuery.trim() || healthFilter !== "all" || envFilter !== "all");

  return (
    <section className="page-stack">
      <div className="page-header flex-wrap gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Administration</div>
          <div className="flex flex-wrap items-center gap-3">
            <h1>Fleet management</h1>
            <DataFreshness dataUpdatedAt={dataUpdatedAt} />
          </div>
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
        <Panel
          title="Reporting hosts"
          eyebrow="Infrastructure bridge"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="search"
                aria-label="Search hosts"
                placeholder="Search hosts…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-44"
              />
              <Select
                aria-label="Filter by health"
                value={healthFilter}
                onChange={(e) => setHealthFilter(e.target.value as "all" | "healthy" | "watch" | "breach")}
                className="w-auto"
              >
                <SelectOption value="all">All health</SelectOption>
                <SelectOption value="healthy">Healthy</SelectOption>
                <SelectOption value="watch">Watch</SelectOption>
                <SelectOption value="breach">Breach</SelectOption>
              </Select>
              <Select
                aria-label="Filter by environment"
                value={envFilter}
                onChange={(e) => setEnvFilter(e.target.value)}
                className="w-auto"
              >
                <SelectOption value="all">All environments</SelectOption>
                {environments.map((env) => (
                  <SelectOption key={env} value={env}>
                    {env}
                  </SelectOption>
                ))}
              </Select>
              {hasFilters && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSearchQuery("");
                    setHealthFilter("all");
                    setEnvFilter("all");
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
          }
        >
          {filteredHosts.length === 0 ? (
            <EmptyState title="No matching hosts" description="Clear or adjust the host search filters." />
          ) : (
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
                  {filteredHosts.map((host) => (
                    <tr key={host.entity_id} className="modern-table-row">
                      <td className="px-3 py-2 font-medium">
                        <div className="flex flex-col gap-0.5">
                          <Link
                            to="/infrastructure/$entityType/$entityId"
                            params={{ entityType: host.entity_type, entityId: host.entity_id }}
                            className="text-[var(--brand)] hover:underline"
                          >
                            {host.display_name}
                          </Link>
                          <div className="text-xs text-[var(--muted)]">
                            <CopyableText value={host.entity_id} label="Copy host id" mono />
                          </div>
                        </div>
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
          )}
        </Panel>
      )}
    </section>
  );
}
