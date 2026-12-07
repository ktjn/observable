import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import type {
  Dashboard,
  DashboardExport,
  DashboardPanelTimeRange,
  DashboardQueryKind,
} from "../api/dashboards";
import type { Preset } from "../router";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { ConfirmDialog } from "../components/ui/confirm-dialog";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { Select, SelectOption } from "../components/ui/select";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";
import { useOptionalTimeDisplay } from "../lib/timeDisplay";
import { formatTimestamp, isoToNs } from "../utils/formatTimestamp";

export default function DashboardsPage() {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { format } = useOptionalTimeDisplay();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | "private" | "public">("all");
  const [sortBy, setSortBy] = useState<"newest" | "name" | "panels">("newest");

  // Create affordance state
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery({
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
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
    },
    onError: (err) => {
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
        panels: [
          {
            title: "Notes",
            panel_kind: "text",
            content: "Add a chart or notes to get started.",
            filters: {},
            preset: null,
          },
        ],
      });
      await queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
      router.navigate({ to: `/dashboards/${created.dashboard_id}` });
      setCreating(false);
      setNewName("");
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreateSubmitting(false);
    }
  }

  function handleCancelCreate() {
    setCreating(false);
    setNewName("");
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
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload: DashboardExport = JSON.parse(text);
      await runtime.dashboards.import(tenantId, payload);
      await queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
    } catch (err) {
      setActionError(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const visibleDashboards = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = (data?.items ?? []).filter((d) => {
      if (visibilityFilter !== "all" && d.visibility !== visibilityFilter) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "panels") return b.panels.length - a.panels.length;
      return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
  }, [data?.items, searchText, visibilityFilter, sortBy]);

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Saved Views</div>
          <h1>Dashboards</h1>
        </div>
        <div className="flex items-center gap-2">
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
  const formattedDate = new Date(dashboard.created_at).toLocaleDateString();
  const formattedExact = formatTimestamp(isoToNs(dashboard.created_at), format);

  return (
    <div className="flex flex-col border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="mb-1">
        <div className="flex items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
          <span>
            {panelCount} {panelCount === 1 ? "panel" : "panels"}
          </span>
          <Badge tone="info">{dashboard.visibility}</Badge>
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
