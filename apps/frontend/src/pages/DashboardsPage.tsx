import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import type {
  CreateDashboardRequest,
  Dashboard,
  DashboardExport,
  DashboardPanelTimeRange,
  DashboardQueryKind,
} from "../api/dashboards";
import type { Preset } from "../router";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { ConfirmDialog } from "../components/ui/confirm-dialog";
import { DataFreshness } from "../components/ui/data-freshness";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { Select, SelectOption } from "../components/ui/select";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";
import { useOptionalTimeDisplay } from "../lib/timeDisplay";
import { formatTimestamp, isoToNs } from "../utils/formatTimestamp";

type DashboardStarterTemplate = "blank" | "service-red" | "error-triage";

function starterPanelsForTemplate(template: DashboardStarterTemplate): CreateDashboardRequest["panels"] {
  if (template === "service-red") {
    return [
      {
        title: "Latency & Throughput",
        panel_kind: "query",
        query_kind: "metrics",
        query_text: "request latency p95 and request rate by service",
        filters: {},
        preset: "1h",
        layout: { x: 0, y: 0, w: 6, h: 4 },
        time_range: { mode: "preset", preset: "1h" },
      },
      {
        title: "Error Logs",
        panel_kind: "query",
        query_kind: "logs",
        query_text: "error logs over time",
        filters: { status_filter: "error" },
        preset: "1h",
        layout: { x: 6, y: 0, w: 6, h: 4 },
        time_range: { mode: "preset", preset: "1h" },
      },
      {
        title: "Slow Error Traces",
        panel_kind: "query",
        query_kind: "traces",
        query_text: "slow or error traces",
        filters: { status_filter: "error" },
        preset: "1h",
        layout: { x: 0, y: 4, w: 12, h: 4 },
        time_range: { mode: "preset", preset: "1h" },
      },
    ];
  }
  if (template === "error-triage") {
    return [
      {
        title: "Recent Error Logs",
        panel_kind: "query",
        query_kind: "logs",
        query_text: "recent error logs",
        filters: { status_filter: "error" },
        preset: "1h",
        layout: { x: 0, y: 0, w: 6, h: 4 },
        time_range: { mode: "preset", preset: "1h" },
      },
      {
        title: "Failed Traces",
        panel_kind: "query",
        query_kind: "traces",
        query_text: "failed traces",
        filters: { status_filter: "error" },
        preset: "1h",
        layout: { x: 6, y: 0, w: 6, h: 4 },
        time_range: { mode: "preset", preset: "1h" },
      },
      {
        title: "Triage Notes",
        panel_kind: "text",
        content: "## Triage Checklist\n- Verify recent deployments\n- Inspect failing endpoints",
        filters: {},
        preset: null,
        layout: { x: 0, y: 4, w: 12, h: 3 },
      },
    ];
  }
  return [
    {
      title: "Notes",
      panel_kind: "text",
      content: "Add a chart or notes to get started.",
      filters: {},
      preset: null,
    },
  ];
}

export default function DashboardsPage() {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { format } = useOptionalTimeDisplay();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | "private" | "public">("all");
  const [sortBy, setSortBy] = useState<"newest" | "name" | "panels">("newest");

  // Create affordance state
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createTemplate, setCreateTemplate] = useState<DashboardStarterTemplate>("blank");
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const { data, dataUpdatedAt, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["dashboards", tenantId],
    queryFn: () => runtime.dashboards.list(tenantId),
  });

  const [deleteTarget, setDeleteTarget] = useState<Dashboard | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (dashboardId: string) => runtime.dashboards.delete(tenantId, dashboardId),
    onSuccess: () => {
      setDeleteTarget(null);
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Delete failed");
    },
  });

  const cloneMutation = useMutation({
    mutationFn: (dashboard: Dashboard) =>
      runtime.dashboards.create(tenantId, {
        name: `${dashboard.name} (Copy)`,
        panels: dashboard.panels.map((p) => ({
          title: p.title,
          panel_kind: p.panel_kind,
          query_kind: (p.query_kind as DashboardQueryKind | undefined) ?? null,
          service: p.service ?? undefined,
          preset: (p.preset as Preset | undefined) ?? null,
          filters: p.filters as Record<string, unknown>,
          query_text: p.query_text ?? null,
          content: p.content ?? null,
          layout: p.layout,
          time_range: p.time_range as DashboardPanelTimeRange,
        })),
      }),
    onSuccess: (created) => {
      setActionError(null);
      setActionStatus(`Cloned dashboard as "${created.name}".`);
      queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
    },
    onError: (err) => {
      setActionStatus(null);
      setActionError(err instanceof Error ? err.message : "Clone failed");
    },
  });

  async function handleCreate() {
    if (!newName.trim()) return;
    setCreateSubmitting(true);
    setCreateError(null);
    try {
      const created = await runtime.dashboards.create(tenantId, {
        name: newName.trim(),
        panels: starterPanelsForTemplate(createTemplate),
      });
      await queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
      router.navigate({ to: `/dashboards/${created.dashboard_id}` });
      setCreating(false);
      setNewName("");
      setCreateTemplate("blank");
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreateSubmitting(false);
    }
  }

  function handleCancelCreate() {
    setCreating(false);
    setNewName("");
    setCreateTemplate("blank");
    setCreateError(null);
  }

  async function handleExport(dashboard: Dashboard) {
    try {
      setActionError(null);
      const exported = await runtime.dashboards.export(tenantId, dashboard.dashboard_id);
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${dashboard.name.replace(/\s+/g, "-").toLowerCase()}.dashboard.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    setActionError(null);
    setActionStatus(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload: DashboardExport = JSON.parse(text);
      const imported = await runtime.dashboards.import(tenantId, payload);
      await queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
      setActionStatus(`Imported dashboard "${imported.name}".`);
    } catch (err) {
      setActionError(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const allDashboards = data?.items ?? [];
  const totalPanels = allDashboards.reduce((sum, d) => sum + d.panels.length, 0);
  const publicCount = allDashboards.filter((d) => d.visibility === "public").length;
  const privateCount = allDashboards.filter((d) => d.visibility !== "public").length;

  const visibleDashboards = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = allDashboards.filter((d) => {
      if (visibilityFilter !== "all" && d.visibility !== visibilityFilter) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "panels") return b.panels.length - a.panels.length;
      return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
  }, [allDashboards, searchText, visibilityFilter, sortBy]);

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Saved Views</div>
          <div className="flex flex-wrap items-center gap-3">
            <h1>Dashboards</h1>
            <DataFreshness dataUpdatedAt={dataUpdatedAt} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {creating ? (
            <>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Dashboard name"
                aria-label="New dashboard name"
                className="px-2.5 py-1 text-sm border border-[var(--border)] bg-transparent text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--brand)]"
                onKeyDown={(e) => e.key === "Enter" && handleCreate()}
                // biome-ignore lint/a11y/noAutofocus: revealed on demand by "New dashboard", so moving focus here is the expected behaviour rather than a surprise on page load
                autoFocus
              />
              <Select
                aria-label="Dashboard template"
                value={createTemplate}
                onChange={(e) => setCreateTemplate(e.target.value as DashboardStarterTemplate)}
                className="max-w-[150px]"
              >
                <SelectOption value="blank">Blank</SelectOption>
                <SelectOption value="service-red">Service RED</SelectOption>
                <SelectOption value="error-triage">Error Triage</SelectOption>
              </Select>
              <Button onClick={handleCreate} disabled={createSubmitting}>
                {createSubmitting ? "Creating…" : "Create"}
              </Button>
              <Button variant="secondary" onClick={handleCancelCreate}>
                Cancel
              </Button>
              {createError && <span className="text-sm text-[var(--bad)]">{createError}</span>}
            </>
          ) : (
            <>
              <Button onClick={() => setCreating(true)}>New dashboard</Button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                className="hidden"
                aria-label="Import dashboard JSON file"
                onChange={handleImportFile}
              />
              <Button variant="secondary" onClick={() => fileInputRef.current?.click()}>
                Import
              </Button>
            </>
          )}
        </div>
      </div>

      {actionError && (
        <p role="alert" className="text-sm text-[var(--bad)]">
          {actionError}
        </p>
      )}
      {actionStatus && (
        <div
          role="status"
          className="flex items-center justify-between border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--good)]"
        >
          <span>{actionStatus}</span>
          <button
            type="button"
            onClick={() => setActionStatus(null)}
            aria-label="Dismiss status"
            className="text-[var(--muted)] hover:text-[var(--text)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {allDashboards.length > 0 && (
        <section aria-label="Dashboard summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MetricCard label="Total Dashboards" value={allDashboards.length} />
          <MetricCard label="Total Panels" value={totalPanels} />
          <MetricCard label="Public" value={publicCount} tone={publicCount > 0 ? "info" : "neutral"} />
          <MetricCard label="Private" value={privateCount} />
        </section>
      )}

      {(data?.items.length ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search dashboards…"
            aria-label="Search dashboards"
            className="min-w-[200px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--brand)] focus:outline-none"
          />
          <Select
            aria-label="Filter visibility"
            value={visibilityFilter}
            onChange={(e) => setVisibilityFilter(e.target.value as "all" | "private" | "public")}
            className="max-w-[140px]"
          >
            <SelectOption value="all">All visibility</SelectOption>
            <SelectOption value="private">Private</SelectOption>
            <SelectOption value="public">Public</SelectOption>
          </Select>
          <Select
            aria-label="Sort dashboards"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "newest" | "name" | "panels")}
            className="max-w-[150px]"
          >
            <SelectOption value="newest">Newest first</SelectOption>
            <SelectOption value="name">Name (A–Z)</SelectOption>
            <SelectOption value="panels">Most panels</SelectOption>
          </Select>
        </div>
      )}

      {isLoading ? (
        <LoadingState>Loading dashboards…</LoadingState>
      ) : isError ? (
        <ErrorState
          title="Dashboards could not be loaded"
          description={error instanceof Error ? error.message : undefined}
          onRetry={() => void refetch()}
        />
      ) : data?.items.length === 0 ? (
        <EmptyState
          title="No dashboards yet"
          description="Create your first dashboard by promoting a query from Logs, Traces, or Metrics."
        />
      ) : visibleDashboards.length === 0 ? (
        <EmptyState
          title="No matching dashboards"
          description="Try clearing the search query or visibility filter."
        />
      ) : (
        <section
          className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
          aria-label="Dashboard cards"
        >
          {visibleDashboards.map((dashboard) => (
            <DashboardCard
              key={dashboard.dashboard_id}
              dashboard={dashboard}
              format={format}
              onExport={() => handleExport(dashboard)}
              onClone={() => cloneMutation.mutate(dashboard)}
              onDelete={() => setDeleteTarget(dashboard)}
              deletePending={deleteMutation.isPending}
              clonePending={cloneMutation.isPending}
            />
          ))}
        </section>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Dashboard"
        description={`Delete dashboard "${deleteTarget?.name}"? This cannot be undone.`}
        confirmLabel="Delete Dashboard"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.dashboard_id)}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}

function DashboardCard({
  dashboard,
  format,
  onExport,
  onClone,
  onDelete,
  deletePending,
  clonePending,
}: {
  dashboard: Dashboard;
  format: import("../lib/timeDisplay").TimeFormat;
  onExport: () => void;
  onClone: () => void;
  onDelete: () => void;
  deletePending: boolean;
  clonePending: boolean;
}) {
  const panelCount = dashboard.panels.length;
  const signalKinds = Array.from(
    new Set(dashboard.panels.map((p) => (p.panel_kind === "text" ? "text" : (p.query_kind ?? "query")))),
  );
  const formattedDate = new Date(dashboard.created_at).toLocaleDateString();
  const formattedExact = formatTimestamp(isoToNs(dashboard.created_at), format);

  return (
    <div className="flex flex-col border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="mb-1">
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
          <span>
            {panelCount} {panelCount === 1 ? "panel" : "panels"}
          </span>
          <Badge tone="info">{dashboard.visibility}</Badge>
          {signalKinds.map((kind) => (
            <Badge key={kind} tone="neutral">
              {kind}
            </Badge>
          ))}
        </div>
        <h2 className="m-0 text-base font-bold text-[var(--text-strong)]">
          <Link
            to="/dashboards/$dashboardId"
            params={{ dashboardId: dashboard.dashboard_id }}
            className="text-inherit no-underline hover:text-[var(--brand)] hover:underline"
          >
            {dashboard.name}
          </Link>
        </h2>
        <div className="mt-0.5 text-xs text-[var(--muted)]" title={formattedExact}>
          Created {formattedDate}
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        <Link
          to="/dashboards/$dashboardId"
          params={{ dashboardId: dashboard.dashboard_id }}
          className="inline-flex min-h-9 items-center border border-[var(--border)] bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--text)] no-underline hover:border-[var(--brand)]"
        >
          Open
        </Link>
        <Button variant="secondary" onClick={onClone} disabled={clonePending}>
          Clone
        </Button>
        <Button variant="secondary" onClick={onExport}>
          Export
        </Button>
        <Button variant="secondary" onClick={onDelete} disabled={deletePending}>
          Delete
        </Button>
      </div>
    </div>
  );
}
