import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { IncidentItem } from "../../api/incidents";
import { ActionFeedback, type ActionFeedbackStatus } from "../../components/ui/action-feedback";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { DataFreshness } from "../../components/ui/data-freshness";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { MetricCard } from "../../components/ui/metric-card";
import { Panel } from "../../components/ui/panel";
import { Select, SelectOption } from "../../components/ui/select";
import { CopyButton } from "../../components/ui/copy-button";
import { useAccessContext } from "../../hooks/useAccessContext";
import { useTenantContext } from "../../hooks/useTenantContext";
import { liveViewQueryOptions } from "../../hooks/useLiveRefresh";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatTimestamp, isoToNs } from "../../utils/formatTimestamp";
import { useRuntime } from "../../hooks/useRuntime";

type StatusFilter = "" | "triggered" | "acknowledged" | "investigating" | "resolved";
type SeverityFilter = "" | "critical" | "high" | "warning" | "info";
type IncidentSortBy = "newest" | "severity" | "status";
type IncidentListRow = IncidentItem & {
  owner?: string | null;
  acknowledged_by?: string | null;
};

const SEVERITY_RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  warning: 2,
  info: 3,
};

const STATUS_RANK: Record<string, number> = {
  triggered: 0,
  investigating: 1,
  acknowledged: 2,
  mitigated: 3,
  resolved: 4,
};

function formatDurationMinutes(diffMs: number): string {
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatIncidentAge(
  triggeredAt: string,
  resolvedAt?: string | null,
  nowMs = Date.now(),
): string {
  const startMs = Date.parse(triggeredAt);
  const endMs = resolvedAt ? Date.parse(resolvedAt) : nowMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return "—";
  const formatted = formatDurationMinutes(endMs - startMs);
  return resolvedAt ? `Resolved (${formatted})` : formatted;
}

function severityColor(severity: string): "bad" | "warn" | "neutral" {
  switch (severity) {
    case "critical":
      return "bad";
    case "high":
    case "warning":
      return "warn";
    default:
      return "neutral";
  }
}

function statusColor(status: string): "bad" | "warn" | "good" | "neutral" {
  switch (status) {
    case "triggered":
      return "bad";
    case "acknowledged":
    case "investigating":
      return "warn";
    case "resolved":
      return "good";
    default:
      return "neutral";
  }
}

export function IncidentsPage() {
  const { tenantId } = useTenantContext();
  const { canMutateIncidents } = useAccessContext();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const { format } = useTimeDisplay();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("");
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<IncidentSortBy>("newest");
  const [feedback, setFeedback] = useState<{
    status: ActionFeedbackStatus;
    message: string;
    detail?: string;
  }>({ status: "idle", message: "" });

  const { data, dataUpdatedAt, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["incidents", tenantId],
    queryFn: () => runtime.incidents.list(tenantId),
    ...liveViewQueryOptions,
  });

  const acknowledgeMutation = useMutation({
    mutationFn: (incidentId: string) => runtime.incidents.acknowledge(tenantId, incidentId),
    onMutate: () => {
      setFeedback({ status: "pending", message: "Acknowledging incident…" });
    },
    onSuccess: () => {
      setFeedback({ status: "success", message: "Incident acknowledged" });
      queryClient.invalidateQueries({ queryKey: ["incidents", tenantId] });
    },
    onError: (err) => {
      setFeedback({
        status: "error",
        message: "Acknowledgement failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const items = (data?.items ?? []) as IncidentListRow[];
  const triggeredCount = items.filter((i) => i.status === "triggered").length;
  const acknowledgedCount = items.filter((i) => i.status === "acknowledged").length;
  const investigatingCount = items.filter((i) => i.status === "investigating").length;
  const resolvedCount = items.filter((i) => i.status === "resolved").length;

  const resolvedItems = items.filter(
    (i): i is IncidentListRow & { resolved_at: string } =>
      i.status === "resolved" && typeof i.resolved_at === "string",
  );
  const mttrMin = resolvedItems.length
    ? Math.round(
        resolvedItems.reduce(
          (sum, i) => sum + (new Date(i.resolved_at).getTime() - new Date(i.triggered_at).getTime()),
          0,
        ) /
          resolvedItems.length /
          60_000,
      )
    : null;

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = items.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (severityFilter && item.severity.toLowerCase() !== severityFilter) return false;
      if (query) {
        const owner = item.owner ?? item.acknowledged_by ?? "";
        const haystack = `${item.title} ${item.incident_id} ${owner}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === "severity") {
        const diff =
          (SEVERITY_RANK[a.severity.toLowerCase()] ?? 99) - (SEVERITY_RANK[b.severity.toLowerCase()] ?? 99);
        if (diff !== 0) return diff;
      } else if (sortBy === "status") {
        const diff =
          (STATUS_RANK[a.status.toLowerCase()] ?? 99) - (STATUS_RANK[b.status.toLowerCase()] ?? 99);
        if (diff !== 0) return diff;
      }
      return (Date.parse(b.triggered_at) || 0) - (Date.parse(a.triggered_at) || 0);
    });
  }, [items, searchQuery, severityFilter, sortBy, statusFilter]);

  const pillDefs: { label: string; value: StatusFilter; count: number; activeColor: string }[] = [
    { label: "All", value: "", count: items.length, activeColor: "var(--brand)" },
    { label: "Triggered", value: "triggered", count: triggeredCount, activeColor: "var(--bad)" },
    { label: "Acknowledged", value: "acknowledged", count: acknowledgedCount, activeColor: "var(--warn)" },
    { label: "Investigating", value: "investigating", count: investigatingCount, activeColor: "var(--warn)" },
    { label: "Resolved", value: "resolved", count: resolvedCount, activeColor: "var(--good)" },
  ];

  return (
    <section className="page-stack">
      <div className="page-header flex-wrap gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Reliability</div>
          <h1>Incidents</h1>
        </div>
        <DataFreshness dataUpdatedAt={dataUpdatedAt} />
      </div>

      <ActionFeedback
        status={feedback.status}
        message={feedback.message}
        detail={feedback.detail}
        onDismiss={
          feedback.status === "success" || feedback.status === "error"
            ? () => setFeedback({ status: "idle", message: "" })
            : undefined
        }
      />

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-5" aria-label="Incident summary">
        <MetricCard label="Total" value={items.length} tone="info" />
        <MetricCard label="Triggered" value={triggeredCount} tone={triggeredCount > 0 ? "bad" : "good"} />
        <MetricCard
          label="Acknowledged"
          value={acknowledgedCount}
          tone={acknowledgedCount > 0 ? "warn" : "info"}
        />
        <MetricCard label="Resolved" value={resolvedCount} tone="good" />
        <MetricCard label="MTTR" value={mttrMin !== null ? `${mttrMin}m` : "—"} tone="info" />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset
          className="m-0 min-w-0 border-0 p-0 flex flex-wrap items-center gap-1"
          aria-label="Filter incidents"
        >
          {pillDefs.map(({ label, value, count, activeColor }) => {
            const isActive = statusFilter === value;
            return (
              <button
                key={value || "all"}
                type="button"
                onClick={() => setStatusFilter(value)}
                className={[
                  "flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold border rounded transition-colors",
                  isActive
                    ? ""
                    : "border-[var(--border)] text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--text)]",
                ].join(" ")}
                style={isActive ? { borderColor: activeColor, color: activeColor } : undefined}
              >
                <span>{label}</span>
                <span aria-hidden="true">({count})</span>
              </button>
            );
          })}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            aria-label="Search incidents"
            placeholder="Search incidents…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-48"
          />
          <Select
            aria-label="Filter by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as SeverityFilter)}
            className="w-auto"
          >
            <SelectOption value="">All severities</SelectOption>
            <SelectOption value="critical">Critical</SelectOption>
            <SelectOption value="high">High</SelectOption>
            <SelectOption value="warning">Warning</SelectOption>
            <SelectOption value="info">Info</SelectOption>
          </Select>
          <Select
            aria-label="Sort incidents"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as IncidentSortBy)}
            className="w-auto"
          >
            <SelectOption value="newest">Newest first</SelectOption>
            <SelectOption value="severity">Highest severity</SelectOption>
            <SelectOption value="status">Status priority</SelectOption>
          </Select>
        </div>
      </div>

      <Panel eyebrow="Active and historical">
        {isLoading ? (
          <LoadingState>Loading incidents…</LoadingState>
        ) : isError ? (
          <ErrorState
            title="Failed to load incidents"
            description={error instanceof Error ? error.message : undefined}
            onRetry={() => refetch()}
          />
        ) : !filteredItems.length ? (
          <EmptyState title="No incidents found." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Incidents list">
              <thead>
                <tr className="border-b text-left">
                  <th className="pb-2 pr-4">Title</th>
                  <th className="pb-2 pr-4">Severity</th>
                  <th className="pb-2 pr-4">Status</th>
                  <th className="pb-2 pr-4">Owner</th>
                  <th className="pb-2 pr-4">Age</th>
                  <th className="pb-2 pr-4">Triggered At</th>
                  <th className="pb-2 pr-4">Resolved At</th>
                  {canMutateIncidents && <th className="pb-2 pr-4">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((incident) => {
                  const assignee = incident.owner ?? incident.acknowledged_by;
                  const rowClass = [
                    "modern-table-row border-l-2",
                    incident.status === "triggered"
                      ? "border-l-[var(--bad)]"
                      : incident.status === "acknowledged" || incident.status === "investigating"
                        ? "border-l-[var(--warn)]"
                        : "border-l-transparent",
                  ].join(" ");
                  return (
                    <tr key={incident.incident_id} className={rowClass}>
                      <td className="py-2 pr-4 group">
                        <span className="inline-flex items-center gap-1">
                          <Link
                            to="/incidents/$incidentId"
                            params={{ incidentId: incident.incident_id }}
                            className="font-medium hover:underline"
                          >
                            {incident.title}
                          </Link>
                          <CopyButton value={incident.title} label="Copy incident title" />
                        </span>
                      </td>
                      <td className="py-2 pr-4">
                        <Badge tone={severityColor(incident.severity)}>{incident.severity}</Badge>
                      </td>
                      <td className="py-2 pr-4">
                        <Badge tone={statusColor(incident.status)}>{incident.status}</Badge>
                      </td>
                      <td className="py-2 pr-4">
                        {assignee ? (
                          <span>{assignee}</span>
                        ) : incident.status === "triggered" ? (
                          <Badge tone={incident.severity === "critical" ? "bad" : "neutral"}>
                            Unassigned
                          </Badge>
                        ) : (
                          <span className="text-[var(--muted)]">—</span>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-[var(--muted)] tabular-nums">
                        {formatIncidentAge(incident.triggered_at, incident.resolved_at)}
                      </td>
                      <td className="py-2 pr-4 text-[var(--muted)]">
                        {formatTimestamp(isoToNs(incident.triggered_at), format)}
                      </td>
                      <td className="py-2 pr-4 text-[var(--muted)]">
                        {incident.resolved_at ? formatTimestamp(isoToNs(incident.resolved_at), format) : "—"}
                      </td>
                      {canMutateIncidents && (
                        <td className="py-2 pr-4">
                          {incident.status === "triggered" ? (
                            <Button
                              variant="secondary"
                              aria-label={`Acknowledge ${incident.title}`}
                              disabled={acknowledgeMutation.isPending}
                              onClick={() => acknowledgeMutation.mutate(incident.incident_id)}
                            >
                              Acknowledge
                            </Button>
                          ) : (
                            <span className="text-[var(--muted)]">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </section>
  );
}
