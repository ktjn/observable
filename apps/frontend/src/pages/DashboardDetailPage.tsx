import { GridLayout, useContainerWidth, type LayoutItem } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type {
  DashboardPanel,
  DashboardPanelKind,
  DashboardPanelTimeRange,
  DashboardQueryKind,
  UpdateDashboardRequest,
} from "../api/dashboards";
import type { Preset } from "../router";
import { VisualizationPanel } from "../features/nlq/VisualizationPanel";
import { PanelTemplateLibrary, type PanelTemplate } from "../features/dashboards/PanelTemplateLibrary";
import type { NlqIrLike } from "../features/nlq/queryFilters";
import { Button } from "../components/ui/button";
import { ConfirmDialog } from "../components/ui/confirm-dialog";
import { Input } from "../components/ui/input";
import { Select, SelectOption } from "../components/ui/select";
import { LoadingState } from "../components/ui/loading-state";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { Panel } from "../components/ui/panel";
import { Badge } from "../components/ui/badge";
import { DataFreshness } from "../components/ui/data-freshness";
import { MarkdownContent } from "../components/shared/MarkdownContent";
import { LIVE_VIEW_REFRESH_INTERVAL_MS } from "../hooks/useLiveRefresh";
import { presetToMs, useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

function msToNsString(ms: number): string {
  return String(BigInt(Math.floor(ms)) * 1_000_000n);
}

function resolvePanelTimeRange(
  timeRange: DashboardPanelTimeRange,
  globalRange: { fromMs: number; toMs: number },
): { fromMs: number; toMs: number } {
  if (timeRange.mode === "absolute") {
    return { fromMs: timeRange.from_ms, toMs: timeRange.to_ms };
  }
  if (timeRange.mode === "preset") {
    const toMs = Date.now();
    return { fromMs: toMs - presetToMs(timeRange.preset), toMs };
  }
  return globalRange;
}

function panelToUpdate(panel: DashboardPanel): UpdateDashboardRequest["panels"][number] {
  return {
    panel_id: panel.panel_id,
    title: panel.title,
    panel_kind: panel.panel_kind,
    query_kind: panel.query_kind ?? null,
    service: panel.service,
    preset: (panel.preset as Preset | undefined) ?? null,
    filters: panel.filters as Record<string, unknown>,
    query_text: panel.query_text,
    content: panel.content,
    layout: panel.layout,
    time_range: panel.time_range as DashboardPanelTimeRange,
  };
}

function nextRowAfterPanels(panels: DashboardPanel[]): number {
  if (panels.length === 0) return 0;
  return Math.max(...panels.map((p) => p.layout.y + p.layout.h));
}

type PanelTimeRangeSelectValue = "global" | "15m" | "1h" | "24h";

function timeRangeToSelectValue(timeRange: DashboardPanelTimeRange | undefined): PanelTimeRangeSelectValue {
  if (timeRange?.mode === "preset") {
    if (timeRange.preset === "15m" || timeRange.preset === "1h" || timeRange.preset === "24h") {
      return timeRange.preset;
    }
  }
  return "global";
}

function selectValueToTimeRange(value: PanelTimeRangeSelectValue): DashboardPanelTimeRange {
  if (value === "global") return { mode: "global" };
  return { mode: "preset", preset: value };
}

const SEVERITY_MIN_NUMBER: Record<string, number> = {
  TRACE: 1,
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  WARNING: 13,
  ERROR: 17,
  FATAL: 21,
};

export function dashboardFiltersToNlqFilters(
  filters: Record<string, unknown>,
): NonNullable<NlqIrLike["filters"]> {
  const result: NonNullable<NlqIrLike["filters"]> = [];
  const name = stringFilter(filters.name) ?? stringFilter(filters.metric_name);
  const type = stringFilter(filters.type);
  const environment = stringFilter(filters.environment);
  const statusFilter = stringFilter(filters.status_filter)?.toLowerCase() ?? null;
  const severityFilter = stringFilter(filters.severity_filter)?.toUpperCase() ?? null;

  if (name) result.push({ field: "metric_name", op: "=", value: name });
  if (type && type !== "all") result.push({ field: "metric_type", op: "=", value: type });
  if (environment && environment !== "all") {
    result.push({ field: "environment", op: "=", value: environment });
  }
  if (statusFilter === "error") {
    result.push({ field: "status_code", op: "=", value: "ERROR" });
  } else if (statusFilter === "ok") {
    result.push({ field: "status_code", op: "!=", value: "ERROR" });
  }
  if (severityFilter && severityFilter !== "ALL") {
    const minSeverity = SEVERITY_MIN_NUMBER[severityFilter];
    if (minSeverity !== undefined) {
      result.push({ field: "severity_number", op: ">=", value: String(minSeverity) });
    }
  }

  return result;
}

function stringFilter(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export default function DashboardDetailPage() {
  const params = useParams({ strict: false }) as { dashboardId: string };
  const dashboardId = params.dashboardId;
  const { tenantId, environment: globalEnvironment } = useTenantContext();
  const runtime = useRuntime();
  const router = useRouter();
  const globalDateRange = useGlobalDateRange();
  const queryClient = useQueryClient();
  const [addPanelMode, setAddPanelMode] = useState<null | "templates" | "custom">(null);
  const [editingPanelId, setEditingPanelId] = useState<string | null>(null);
  const [deletePanelTarget, setDeletePanelTarget] = useState<DashboardPanel | null>(null);
  const [serviceOverride, setServiceOverride] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [stagedLayout, setStagedLayout] = useState<LayoutItem[] | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const { width, containerRef, mounted } = useContainerWidth({ initialWidth: 1200 });

  const { data, isLoading, error, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["dashboard", tenantId, dashboardId],
    queryFn: () => runtime.dashboards.get(tenantId, dashboardId),
  });

  const updateMutation = useMutation({
    mutationFn: (next: UpdateDashboardRequest) => runtime.dashboards.update(tenantId, dashboardId, next),
    onSuccess: (updated) => {
      setMutationError(null);
      queryClient.setQueryData(["dashboard", tenantId, dashboardId], updated);
    },
    onError: (err) => {
      setMutationError(err instanceof Error ? err.message : "Failed to save dashboard changes.");
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: () => {
      if (!data) throw new Error("No dashboard loaded");
      return runtime.dashboards.create(tenantId, {
        name: `${data.name} (Team view)`,
        panels: data.panels.map((p) => ({
          title: p.title,
          panel_kind: p.panel_kind,
          query_kind: p.query_kind ?? null,
          service: p.service ?? undefined,
          preset: (p.preset as Preset | undefined) ?? null,
          filters: p.filters as Record<string, unknown>,
          query_text: p.query_text ?? null,
          content: p.content ?? null,
          layout: p.layout,
          time_range: p.time_range as DashboardPanelTimeRange,
        })),
      });
    },
    onSuccess: (created) => {
      setMutationError(null);
      queryClient.invalidateQueries({ queryKey: ["dashboards", tenantId] });
      router.navigate({ to: `/dashboards/${created.dashboard_id}` });
    },
    onError: (err) => {
      setMutationError(err instanceof Error ? err.message : "Failed to duplicate dashboard.");
    },
  });

  function enterEditMode() {
    setEditMode(true);
  }

  function saveLayout() {
    if (!data) {
      setEditMode(false);
      return;
    }
    const panels = data.panels.map((panel) => {
      const staged = stagedLayout?.find((l) => l.i === panel.panel_id);
      if (!staged) return panelToUpdate(panel);
      return { ...panelToUpdate(panel), layout: { x: staged.x, y: staged.y, w: staged.w, h: staged.h } };
    });
    updateMutation.mutate(
      { name: data.name, panels },
      {
        onSuccess: () => {
          setStagedLayout(null);
          setEditMode(false);
        },
      },
    );
  }

  function cancelEdit() {
    setStagedLayout(null);
    setEditMode(false);
  }

  function deletePanel(panelId: string) {
    if (!data) return;
    updateMutation.mutate(
      {
        name: data.name,
        panels: data.panels.filter((p) => p.panel_id !== panelId).map(panelToUpdate),
      },
      {
        onSuccess: () => {
          setDeletePanelTarget(null);
        },
      },
    );
  }

  function addPanel(newPanel: {
    title: string;
    panel_kind: DashboardPanelKind;
    query_kind: DashboardQueryKind | null;
    service: string | null;
    query_text: string | null;
    content: string | null;
    time_range: DashboardPanelTimeRange;
  }) {
    if (!data) return;
    const y = nextRowAfterPanels(data.panels);
    const panel: UpdateDashboardRequest["panels"][number] = {
      title: newPanel.title,
      panel_kind: newPanel.panel_kind,
      query_kind: newPanel.query_kind,
      service: newPanel.service,
      preset: null,
      filters: {},
      query_text: newPanel.query_text,
      content: newPanel.content,
      layout: { x: 0, y, w: 12, h: 4 },
      time_range: newPanel.time_range,
    };
    updateMutation.mutate(
      {
        name: data.name,
        panels: [...data.panels.map(panelToUpdate), panel],
      },
      {
        onSuccess: () => {
          setAddPanelMode(null);
        },
      },
    );
  }

  function duplicatePanel(source: DashboardPanel) {
    if (!data) return;
    const y = nextRowAfterPanels(data.panels);
    const copy: UpdateDashboardRequest["panels"][number] = {
      title: `${source.title} (Copy)`,
      panel_kind: source.panel_kind,
      query_kind: source.query_kind ?? null,
      service: source.service,
      preset: (source.preset as Preset | undefined) ?? null,
      filters: source.filters as Record<string, unknown>,
      query_text: source.query_text,
      content: source.content,
      layout: { x: 0, y, w: source.layout.w, h: source.layout.h },
      time_range: source.time_range as DashboardPanelTimeRange,
    };
    updateMutation.mutate({
      name: data.name,
      panels: [...data.panels.map(panelToUpdate), copy],
    });
  }

  async function handleExportDashboard() {
    if (!data) return;
    try {
      setMutationError(null);
      const exported = await runtime.dashboards.export(tenantId, data.dashboard_id);
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${data.name.replace(/\s+/g, "-").toLowerCase()}.dashboard.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : "Export failed");
    }
  }

  function handleRefreshPanels() {
    void queryClient.invalidateQueries({ queryKey: ["dashboard-panel", tenantId, dashboardId] });
  }

  function addTemplatePanel(template: PanelTemplate) {
    if (!data) return;
    const y = nextRowAfterPanels(data.panels);
    const panel: UpdateDashboardRequest["panels"][number] = {
      title: template.title,
      panel_kind: template.panel_kind,
      query_kind: template.query_kind,
      service: template.service,
      preset: null,
      filters: {},
      query_text: template.query_text,
      content: template.content,
      layout: { x: 0, y, w: 12, h: 4 },
      time_range: { mode: "global" },
    };
    updateMutation.mutate(
      {
        name: data.name,
        panels: [...data.panels.map(panelToUpdate), panel],
      },
      {
        onSuccess: () => {
          setAddPanelMode(null);
        },
      },
    );
  }

  function editPanel(
    panelId: string,
    changes: {
      title: string;
      panel_kind: DashboardPanelKind;
      query_kind: DashboardQueryKind | null;
      service: string | null;
      query_text: string | null;
      content: string | null;
      time_range: DashboardPanelTimeRange;
    },
  ) {
    if (!data) return;
    updateMutation.mutate(
      {
        name: data.name,
        panels: data.panels.map((p) =>
          p.panel_id !== panelId
            ? panelToUpdate(p)
            : {
                ...panelToUpdate(p),
                title: changes.title,
                panel_kind: changes.panel_kind,
                query_kind: changes.query_kind,
                service: changes.service,
                query_text: changes.query_text,
                content: changes.content,
                time_range: changes.time_range,
              },
        ),
      },
      {
        onSuccess: () => {
          setEditingPanelId(null);
        },
      },
    );
  }

  function renameDashboard(name: string) {
    if (!data || !name.trim() || name.trim() === data.name) {
      setEditingName(false);
      return;
    }
    updateMutation.mutate(
      { name: name.trim(), panels: data.panels.map(panelToUpdate) },
      {
        onSuccess: () => {
          setEditingName(false);
        },
      },
    );
  }

  if (isLoading) return <LoadingState>Loading dashboard…</LoadingState>;
  if (error || !data) {
    return (
      <ErrorState
        title="Dashboard could not be loaded"
        description={error ? String(error) : undefined}
        onRetry={() => void refetch()}
      />
    );
  }

  const meta = data as unknown as {
    owner?: string;
    description?: string;
    updated_at?: string;
    created_at?: string;
  };
  const ownerLabel = meta.owner?.trim() || "Unassigned";
  const purposeLabel = meta.description?.trim() || "Not specified";
  const lastRevisedRaw = meta.updated_at || meta.created_at;
  const lastRevisedMs = lastRevisedRaw ? Date.parse(lastRevisedRaw) : NaN;
  const isMaintained = Number.isFinite(lastRevisedMs)
    ? Date.now() - lastRevisedMs <= 90 * 24 * 60 * 60 * 1000
    : true;
  const hasHistoricalPanel = data.panels.some(
    (p) => (p.time_range as DashboardPanelTimeRange | undefined)?.mode === "absolute",
  );
  const serviceOptions = Array.from(
    new Set(data.panels.map((p) => p.service).filter((s): s is string => Boolean(s?.trim()))),
  ).sort((a, b) => a.localeCompare(b));

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
            <Link to="/dashboards" className="text-[var(--brand)] no-underline hover:underline">
              ← Dashboards
            </Link>
            <span>/</span>
            <span>Dashboard</span>
          </div>
          {editingName ? (
            <InlineNameEditor
              initialValue={data.name}
              onSave={renameDashboard}
              onCancel={() => setEditingName(false)}
            />
          ) : (
            <h1>
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 text-inherit hover:opacity-70"
                title="Click to rename"
                aria-label={`Rename dashboard "${data.name}"`}
                onClick={() => setEditingName(true)}
              >
                {data.name}
              </button>
            </h1>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DataFreshness
            dataUpdatedAt={dataUpdatedAt}
            viewMode={hasHistoricalPanel ? "historical" : "live"}
          />
          {editMode ? (
            <>
              {stagedLayout !== null && <Badge tone="warn">Unsaved layout</Badge>}
              <Button variant="primary" onClick={saveLayout} disabled={updateMutation.isPending}>
                {updateMutation.isPending ? "Saving…" : "Done"}
              </Button>
              <Button variant="secondary" onClick={cancelEdit}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={handleRefreshPanels}>
                Refresh
              </Button>
              <Button variant="secondary" onClick={handleExportDashboard}>
                Export JSON
              </Button>
              <Button
                variant="secondary"
                data-testid="duplicate-dashboard-button"
                onClick={() => duplicateMutation.mutate()}
                disabled={duplicateMutation.isPending}
              >
                {duplicateMutation.isPending ? "Cloning…" : "Duplicate for team"}
              </Button>
              <Button variant="secondary" onClick={enterEditMode}>
                Edit layout
              </Button>
              <Button variant="primary" onClick={() => setAddPanelMode("templates")}>
                Add panel
              </Button>
            </>
          )}
        </div>
      </div>

      {mutationError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded border border-[var(--bad)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]"
        >
          <span>{mutationError}</span>
          <button type="button" className="text-xs underline" onClick={() => setMutationError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <Panel>
        <div
          data-testid="dashboard-governance-meta"
          className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--muted)]"
        >
          <div className="flex flex-wrap items-center gap-3">
            <span>
              Owner: <strong className="text-[var(--text)]">{ownerLabel}</strong>
            </span>
            <span>
              Purpose: <strong className="text-[var(--text)]">{purposeLabel}</strong>
            </span>
            {lastRevisedRaw && (
              <span>
                Last revised: <strong className="text-[var(--text)]">{lastRevisedRaw.slice(0, 10)}</strong>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5">
              <span>$service</span>
              <input
                type="text"
                list="dashboard-service-options"
                value={serviceOverride}
                onChange={(e) => setServiceOverride(e.target.value)}
                placeholder="All services"
                aria-label="Dashboard service variable"
                className="w-32 border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--text)]"
              />
              <datalist id="dashboard-service-options">
                {serviceOptions.map((svc) => (
                  <option key={svc} value={svc} />
                ))}
              </datalist>
            </label>
            {serviceOverride && (
              <button
                type="button"
                aria-label="Clear service variable"
                onClick={() => setServiceOverride("")}
                className="border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
              >
                Clear
              </button>
            )}
            <Badge tone={isMaintained ? "good" : "warn"}>
              {isMaintained ? "Maintained" : "Needs review"}
            </Badge>
          </div>
        </div>
      </Panel>

      {addPanelMode === "templates" && (
        <PanelTemplateLibrary
          onSelectTemplate={addTemplatePanel}
          onCustomPanel={() => setAddPanelMode("custom")}
          onCancel={() => setAddPanelMode(null)}
        />
      )}

      {addPanelMode === "custom" && (
        <AddPanelForm
          onAdd={addPanel}
          onCancel={() => setAddPanelMode(null)}
          isPending={updateMutation.isPending}
        />
      )}

      {editingPanelId &&
        (() => {
          const targetPanel = data.panels.find((p) => p.panel_id === editingPanelId);
          return targetPanel ? (
            <aside aria-label="Edit panel drawer">
              <EditPanelForm
                key={targetPanel.panel_id}
                panel={targetPanel}
                onSave={(changes) => editPanel(targetPanel.panel_id, changes)}
                onCancel={() => setEditingPanelId(null)}
                isPending={updateMutation.isPending}
              />
            </aside>
          ) : null;
        })()}

      <div ref={containerRef}>
        {mounted && (
          <GridLayout
            width={width}
            className="dashboard-grid"
            gridConfig={{ cols: 12, rowHeight: 100, margin: [12, 12] as [number, number] }}
            dragConfig={{ enabled: editMode, handle: ".panel-drag-handle" }}
            resizeConfig={{ enabled: editMode, handles: ["s", "e", "se"] }}
            layout={
              stagedLayout ??
              data.panels.map((p) => ({
                i: p.panel_id,
                x: p.layout.x,
                y: p.layout.y,
                w: p.layout.w,
                h: p.layout.h,
                minW: 2,
                minH: 1,
              }))
            }
            onLayoutChange={(layout) => {
              if (editMode) setStagedLayout([...layout]);
            }}
          >
            {data.panels.map((panel) => (
              <div key={panel.panel_id} className="min-w-0">
                <DashboardPanelView
                  dashboardId={data.dashboard_id}
                  panel={panel}
                  globalRange={{ fromMs: globalDateRange.fromMs, toMs: globalDateRange.toMs }}
                  serviceOverride={serviceOverride.trim() || undefined}
                  environment={globalEnvironment ?? undefined}
                  editMode={editMode}
                  onDelete={() => setDeletePanelTarget(panel)}
                  onEdit={() => setEditingPanelId(panel.panel_id)}
                  onDuplicate={() => duplicatePanel(panel)}
                />
              </div>
            ))}
          </GridLayout>
        )}
      </div>

      <ConfirmDialog
        open={deletePanelTarget !== null}
        title="Delete Panel"
        description={`Remove panel "${deletePanelTarget?.title}" from this dashboard?`}
        confirmLabel="Confirm Delete Panel"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={updateMutation.isPending}
        onConfirm={() => {
          if (deletePanelTarget) deletePanel(deletePanelTarget.panel_id);
        }}
        onCancel={() => setDeletePanelTarget(null)}
      />
    </section>
  );
}

function AddPanelForm({
  onAdd,
  onCancel,
  isPending,
}: {
  onAdd: (panel: {
    title: string;
    panel_kind: DashboardPanelKind;
    query_kind: DashboardQueryKind | null;
    service: string | null;
    query_text: string | null;
    content: string | null;
    time_range: DashboardPanelTimeRange;
  }) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const [title, setTitle] = useState("");
  const [panelKind, setPanelKind] = useState<DashboardPanelKind>("query");
  const [queryKind, setQueryKind] = useState<DashboardQueryKind>("logs");
  const [service, setService] = useState("");
  const [queryText, setQueryText] = useState("");
  const [content, setContent] = useState("");
  const [timeRange, setTimeRange] = useState<PanelTimeRangeSelectValue>("global");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    onAdd({
      title: title.trim(),
      panel_kind: panelKind,
      query_kind: panelKind === "query" ? queryKind : null,
      service: panelKind === "query" && service.trim() ? service.trim() : null,
      query_text: panelKind === "query" && queryText.trim() ? queryText.trim() : null,
      content: panelKind === "text" ? content : null,
      time_range: panelKind === "query" ? selectValueToTimeRange(timeRange) : { mode: "global" },
    });
  }

  return (
    <Panel title="New panel" eyebrow="Add">
      <form onSubmit={handleSubmit} className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Title</span>
            <Input
              required
              placeholder="Panel title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Kind</span>
            <Select value={panelKind} onChange={(e) => setPanelKind(e.target.value as DashboardPanelKind)}>
              <SelectOption value="query">Query</SelectOption>
              <SelectOption value="text">Text</SelectOption>
            </Select>
          </label>
          {panelKind === "query" && (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase text-[var(--muted)]">Signal</span>
                <Select
                  value={queryKind}
                  onChange={(e) => setQueryKind(e.target.value as DashboardQueryKind)}
                >
                  <SelectOption value="logs">Logs</SelectOption>
                  <SelectOption value="traces">Traces</SelectOption>
                  <SelectOption value="metrics">Metrics</SelectOption>
                </Select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase text-[var(--muted)]">Service</span>
                <Input placeholder="Optional" value={service} onChange={(e) => setService(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase text-[var(--muted)]">Time range</span>
                <Select
                  aria-label="Time range"
                  value={timeRange}
                  onChange={(e) => setTimeRange(e.target.value as PanelTimeRangeSelectValue)}
                >
                  <SelectOption value="global">Global</SelectOption>
                  <SelectOption value="15m">Last 15m</SelectOption>
                  <SelectOption value="1h">Last 1h</SelectOption>
                  <SelectOption value="24h">Last 24h</SelectOption>
                </Select>
              </label>
            </>
          )}
        </div>
        {panelKind === "query" ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Query</span>
            <Input
              placeholder="Natural language question, e.g. error rate over time"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
            />
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Content</span>
            <textarea
              className="min-h-[80px] w-full resize-y border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 py-1 font-[family-name:'IBM_Plex_Mono',monospace] text-[11px] text-[var(--text)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
              placeholder="Panel text content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </label>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={!title.trim() || isPending}>
            {isPending ? "Saving…" : "Add panel"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function EditPanelForm({
  panel,
  onSave,
  onCancel,
  isPending,
}: {
  panel: DashboardPanel;
  onSave: (changes: {
    title: string;
    panel_kind: DashboardPanelKind;
    query_kind: DashboardQueryKind | null;
    service: string | null;
    query_text: string | null;
    content: string | null;
    time_range: DashboardPanelTimeRange;
  }) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const [title, setTitle] = useState(panel.title);
  const [panelKind, setPanelKind] = useState<DashboardPanelKind>(panel.panel_kind);
  const [queryKind, setQueryKind] = useState<DashboardQueryKind>(
    (panel.query_kind as DashboardQueryKind) ?? "logs",
  );
  const [service, setService] = useState(panel.service ?? "");
  const [queryText, setQueryText] = useState(panel.query_text ?? "");
  const [content, setContent] = useState(panel.content ?? "");
  const [timeRange, setTimeRange] = useState<PanelTimeRangeSelectValue>(() =>
    timeRangeToSelectValue(panel.time_range as DashboardPanelTimeRange | undefined),
  );

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    onSave({
      title: title.trim(),
      panel_kind: panelKind,
      query_kind: panelKind === "query" ? queryKind : null,
      service: panelKind === "query" && service.trim() ? service.trim() : null,
      query_text: panelKind === "query" && queryText.trim() ? queryText.trim() : null,
      content: panelKind === "text" ? content : null,
      time_range: panelKind === "query" ? selectValueToTimeRange(timeRange) : { mode: "global" },
    });
  }

  return (
    <Panel title={panel.title} eyebrow="Edit">
      <form onSubmit={handleSubmit} className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Title</span>
            <Input
              required
              placeholder="Panel title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Kind</span>
            <Select value={panelKind} onChange={(e) => setPanelKind(e.target.value as DashboardPanelKind)}>
              <SelectOption value="query">Query</SelectOption>
              <SelectOption value="text">Text</SelectOption>
            </Select>
          </label>
          {panelKind === "query" && (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase text-[var(--muted)]">Signal</span>
                <Select
                  value={queryKind}
                  onChange={(e) => setQueryKind(e.target.value as DashboardQueryKind)}
                >
                  <SelectOption value="logs">Logs</SelectOption>
                  <SelectOption value="traces">Traces</SelectOption>
                  <SelectOption value="metrics">Metrics</SelectOption>
                </Select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase text-[var(--muted)]">Service</span>
                <Input placeholder="Optional" value={service} onChange={(e) => setService(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase text-[var(--muted)]">Time range</span>
                <Select
                  aria-label="Time range"
                  value={timeRange}
                  onChange={(e) => setTimeRange(e.target.value as PanelTimeRangeSelectValue)}
                >
                  <SelectOption value="global">Global</SelectOption>
                  <SelectOption value="15m">Last 15m</SelectOption>
                  <SelectOption value="1h">Last 1h</SelectOption>
                  <SelectOption value="24h">Last 24h</SelectOption>
                </Select>
              </label>
            </>
          )}
        </div>
        {panelKind === "query" ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Query</span>
            <Input
              placeholder="Natural language question, e.g. error rate over time"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
            />
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">Content</span>
            <textarea
              className="min-h-[80px] w-full resize-y border border-[var(--border-strong)] bg-[var(--surface-raised)] px-2 py-1 font-[family-name:'IBM_Plex_Mono',monospace] text-[11px] text-[var(--text)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
              placeholder="Panel text content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </label>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={!title.trim() || isPending}>
            {isPending ? "Saving…" : "Save"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function InlineNameEditor({
  initialValue,
  onSave,
  onCancel,
}: {
  initialValue: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") onSave(value);
    if (e.key === "Escape") onCancel();
  }

  return (
    <Input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onSave(value)}
      onKeyDown={handleKeyDown}
      className="text-xl font-bold"
    />
  );
}

function exploreRouteForSignal(signal: string): "/logs" | "/traces" | "/metrics" {
  if (signal === "traces") return "/traces";
  if (signal === "metrics") return "/metrics";
  return "/logs";
}

function DashboardPanelView({
  dashboardId,
  panel,
  globalRange,
  serviceOverride,
  environment,
  editMode,
  onDelete,
  onEdit,
  onDuplicate,
}: {
  dashboardId: string;
  panel: DashboardPanel;
  globalRange: { fromMs: number; toMs: number };
  serviceOverride?: string;
  environment?: string;
  editMode: boolean;
  onDelete: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
}) {
  const effectiveService = serviceOverride ?? panel.service ?? undefined;
  const resolvedRange = resolvePanelTimeRange(panel.time_range as DashboardPanelTimeRange, globalRange);
  const signal = panel.query_kind ?? "logs";

  return (
    <Panel
      title={panel.title}
      eyebrow={panel.panel_kind === "text" ? "Text" : (panel.query_kind ?? "Query")}
      className="h-full"
      actions={
        <>
          {editMode && (
            <div
              className="panel-drag-handle flex h-7 w-7 cursor-grab items-center justify-center touch-none text-[var(--muted)] hover:text-[var(--text)] active:cursor-grabbing select-none"
              title="Drag to move"
            >
              ⠿
            </div>
          )}
          {panel.panel_kind === "query" && (
            <Link
              to={exploreRouteForSignal(signal)}
              search={{
                service: effectiveService,
                from: resolvedRange.fromMs,
                to: resolvedRange.toMs,
              }}
              aria-label={`Explore panel ${panel.title}`}
              className="flex h-7 items-center px-2 text-xs text-[var(--brand)] no-underline hover:underline"
            >
              Explore →
            </Link>
          )}
          <button
            type="button"
            aria-label={`Duplicate panel ${panel.title}`}
            disabled={editMode}
            className="flex h-7 items-center px-2 text-xs text-[var(--muted)] hover:text-[var(--text)] focus:outline-none disabled:opacity-40 disabled:cursor-not-allowed"
            onClick={onDuplicate}
          >
            Duplicate
          </button>
          <button
            type="button"
            aria-label={`Edit panel ${panel.title}`}
            disabled={editMode}
            className="flex h-7 items-center px-2 text-xs text-[var(--muted)] hover:text-[var(--text)] focus:outline-none disabled:opacity-40 disabled:cursor-not-allowed"
            onClick={onEdit}
          >
            Edit
          </button>
          <button
            type="button"
            aria-label={`Delete panel ${panel.title}`}
            disabled={editMode}
            className="flex h-7 w-7 items-center justify-center text-[var(--muted)] hover:text-[var(--bad)] focus:outline-none disabled:opacity-40 disabled:cursor-not-allowed"
            onClick={onDelete}
          >
            ×
          </button>
        </>
      }
    >
      <div className="h-full min-h-[100px] overflow-auto">
        {panel.panel_kind === "text" ? (
          <MarkdownContent content={panel.content ?? ""} emptyText="Empty note." />
        ) : (
          <QueryPanel
            dashboardId={dashboardId}
            panel={panel}
            globalRange={globalRange}
            serviceOverride={serviceOverride}
            environment={environment}
          />
        )}
      </div>
    </Panel>
  );
}

function QueryPanel({
  dashboardId,
  panel,
  globalRange,
  serviceOverride,
  environment,
}: {
  dashboardId: string;
  panel: DashboardPanel;
  globalRange: { fromMs: number; toMs: number };
  serviceOverride?: string;
  environment?: string;
}) {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const timeRange = panel.time_range as DashboardPanelTimeRange;
  const resolved = resolvePanelTimeRange(timeRange, globalRange);
  const signal = panel.query_kind ?? "logs";
  const panelFilters = (panel.filters ?? {}) as Record<string, unknown>;
  const resolvedQuestion = panel.query_text?.trim() || stringFilter(panelFilters.query) || undefined;
  const hasQuestion = Boolean(resolvedQuestion);
  const effectiveService = serviceOverride ?? panel.service ?? undefined;
  const nlqFilters = dashboardFiltersToNlqFilters(panelFilters);
  if (environment && !nlqFilters.some((f) => f.field === "environment")) {
    nlqFilters.push({ field: "environment", op: "=", value: environment });
  }
  const baseIr: NlqIrLike = {
    operation: signal === "metrics" && !hasQuestion ? "catalog" : "table",
    signals: [signal],
    catalog_field: signal === "metrics" && !hasQuestion ? "metric_name" : undefined,
    filters: nlqFilters,
    time_range: {
      from: msToNsString(resolved.fromMs),
      to: msToNsString(resolved.toMs),
    },
  };

  const windowKey =
    timeRange.mode === "preset" ? `preset:${timeRange.preset}` : `${resolved.fromMs}:${resolved.toMs}`;
  const filtersKey = JSON.stringify(panel.filters ?? {});

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [
      "dashboard-panel",
      tenantId,
      dashboardId,
      panel.panel_id,
      signal,
      filtersKey,
      resolvedQuestion ?? "",
      effectiveService ?? "",
      environment ?? "all",
      windowKey,
    ],
    queryFn: () =>
      runtime.nlq.execute(tenantId, {
        question: resolvedQuestion,
        mode: "execute",
        service_name: effectiveService,
        base_ir: baseIr,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: timeRange.mode === "absolute" ? false : LIVE_VIEW_REFRESH_INTERVAL_MS,
    refetchIntervalInBackground: false,
  });

  if (isLoading) return <LoadingState>Loading panel…</LoadingState>;
  if (error) {
    return (
      <ErrorState title="Panel query failed" description={String(error)} onRetry={() => void refetch()} />
    );
  }
  if (data?.type !== "frame") {
    return (
      <EmptyState title="No panel data" description="This panel returned no data for the selected range." />
    );
  }
  return (
    <div className="grid gap-2">
      <VisualizationPanel frame={data.frame} />
      <p className="m-0 text-xs italic text-[var(--muted)]">{data.frame.approximation_statement}</p>
    </div>
  );
}
