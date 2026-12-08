import { GridLayout, useContainerWidth, type LayoutItem } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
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

function dashboardFiltersToNlqFilters(filters: Record<string, unknown>): NonNullable<NlqIrLike["filters"]> {
  const result: NonNullable<NlqIrLike["filters"]> = [];
  const name = stringFilter(filters.name);
  const type = stringFilter(filters.type);
  const environment = stringFilter(filters.environment);

  if (name) result.push({ field: "metric_name", op: "=", value: name });
  if (type && type !== "all") result.push({ field: "metric_type", op: "=", value: type });
  if (environment && environment !== "all") {
    result.push({ field: "environment", op: "=", value: environment });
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

  const { data, isLoading, error, dataUpdatedAt } = useQuery({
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
      <ErrorState title="Dashboard could not be loaded" description={error ? String(error) : undefined} />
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

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Dashboard</div>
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
        <div className="flex items-center gap-2">
          <DataFreshness
            dataUpdatedAt={dataUpdatedAt}
            viewMode={hasHistoricalPanel ? "historical" : "live"}
          />
          {editMode ? (
            <>
              <Button variant="primary" onClick={saveLayout} disabled={updateMutation.isPending}>
                {updateMutation.isPending ? "Saving…" : "Done"}
              </Button>
              <Button variant="secondary" onClick={cancelEdit}>
                Cancel
              </Button>
            </>
          ) : (
            <>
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
                value={serviceOverride}
                onChange={(e) => setServiceOverride(e.target.value)}
                placeholder="All services"
                aria-label="Dashboard service variable"
                className="w-32 border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--text)]"
              />
            </label>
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
    });
  }

  return (
    <Panel title="New panel" eyebrow="Add">
      <form onSubmit={handleSubmit} className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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
    });
  }

  return (
    <Panel title={panel.title} eyebrow="Edit">
      <form onSubmit={handleSubmit} className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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

function DashboardPanelView({
  dashboardId,
  panel,
  globalRange,
  serviceOverride,
  environment,
  editMode,
  onDelete,
  onEdit,
}: {
  dashboardId: string;
  panel: DashboardPanel;
  globalRange: { fromMs: number; toMs: number };
  serviceOverride?: string;
  environment?: string;
  editMode: boolean;
  onDelete: () => void;
  onEdit: () => void;
}) {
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
          <TextPanel panel={panel} />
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

function createKeyAllocator() {
  const counts = new Map<string, number>();
  return (value: string) => {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    return `${value}#${count}`;
  };
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  const nextKey = createKeyAllocator();
  return tokens.map((part) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={nextKey(part)}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={nextKey(part)} className="rounded bg-[var(--surface-inset)] px-1 font-mono text-xs">
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function TextPanel({ panel }: { panel: DashboardPanel }) {
  const raw = panel.content ?? "";
  const lines = raw.split(/\r?\n/);
  const nextKey = createKeyAllocator();
  return (
    <div className="space-y-1.5 text-sm leading-6 text-[var(--text)]">
      {lines.map((line) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("### ")) {
          return (
            <h4 key={nextKey(trimmed)} className="m-0 text-xs font-bold uppercase text-[var(--text-strong)]">
              {renderInlineMarkdown(trimmed.slice(4))}
            </h4>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <h3 key={nextKey(trimmed)} className="m-0 text-sm font-bold text-[var(--text-strong)]">
              {renderInlineMarkdown(trimmed.slice(3))}
            </h3>
          );
        }
        if (trimmed.startsWith("# ")) {
          return (
            <h2 key={nextKey(trimmed)} className="m-0 text-base font-bold text-[var(--text-strong)]">
              {renderInlineMarkdown(trimmed.slice(2))}
            </h2>
          );
        }
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          return (
            <div key={nextKey(trimmed)} className="flex gap-1.5 pl-2">
              <span aria-hidden="true">•</span>
              <span>{renderInlineMarkdown(trimmed.slice(2))}</span>
            </div>
          );
        }
        return trimmed ? (
          <p key={nextKey(trimmed)} className="m-0">
            {renderInlineMarkdown(line)}
          </p>
        ) : null;
      })}
    </div>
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
  const hasQuestion = Boolean(panel.query_text?.trim());
  const effectiveService = serviceOverride ?? panel.service ?? undefined;
  const nlqFilters = dashboardFiltersToNlqFilters((panel.filters ?? {}) as Record<string, unknown>);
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

  const { data, isLoading, error } = useQuery({
    queryKey: [
      "dashboard-panel",
      tenantId,
      dashboardId,
      panel.panel_id,
      signal,
      filtersKey,
      panel.query_text,
      effectiveService ?? "",
      environment ?? "all",
      windowKey,
    ],
    queryFn: () =>
      runtime.nlq.execute(tenantId, {
        question: panel.query_text ?? undefined,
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
    return <ErrorState title="Panel query failed" description={String(error)} />;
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
