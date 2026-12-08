import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import {
  formatNetworkRate,
  inferParentEntityType,
  type InfrastructureEntitySummary,
  type InfrastructureEntityType,
} from "../api/infrastructure";
import type { NlqIrLike } from "../features/nlq/queryFilters";
import { formatTimestamp } from "../utils/formatTimestamp";
import { useTimeDisplay } from "../lib/timeDisplay";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { useTenantContext } from "../hooks/useTenantContext";
import { liveViewQueryOptions } from "../hooks/useLiveRefresh";
import { useRuntime } from "../hooks/useRuntime";
import { Badge } from "../components/ui/badge";
import { DataFreshness } from "../components/ui/data-freshness";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { PillFilter } from "../components/ui/pill-filter";
import { Select, SelectOption } from "../components/ui/select";
import { TablePanel } from "../components/ui/table-panel";
import { UtilizationBar } from "../components/ui/utilization-bar";
import { QueryInput } from "../features/nlq/QueryInput";

const INFRA_BASE_IR: NlqIrLike = {
  operation: "inventory",
  signals: ["metrics"],
  filters: [],
  time_range: { from: "now-1h", to: "now" },
};

type InfrastructureTypeFilter = "all" | InfrastructureEntityType;

const ENTITY_TYPES: InfrastructureEntityType[] = ["host", "cluster", "namespace", "pod", "container"];

const route = getRouteApi("/infrastructure");

const ENTITY_TYPE_ICONS: Record<InfrastructureEntityType, React.ReactNode> = {
  host: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <rect x="1" y="2" width="12" height="10" rx="1" />
      <line x1="1" y1="6" x2="13" y2="6" />
      <line x1="1" y1="10" x2="13" y2="10" />
      <circle cx="11.5" cy="4" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="11.5" cy="8" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  ),
  cluster: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <polygon points="7,1 13,4.5 13,9.5 7,13 1,9.5 1,4.5" />
    </svg>
  ),
  namespace: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M4 1 L1 1 L1 13 L4 13" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 1 L13 1 L13 13 L10 13" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  pod: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <ellipse cx="7" cy="7" rx="6" ry="4" />
      <circle cx="4" cy="7" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="7" cy="7" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="10" cy="7" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  ),
  container: (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M7 1 L13 4 L13 10 L7 13 L1 10 L1 4 Z" />
      <line x1="7" y1="1" x2="7" y2="7" />
      <line x1="1" y1="4" x2="7" y2="7" />
      <line x1="13" y1="4" x2="7" y2="7" />
    </svg>
  ),
};

function applyFilters(
  items: InfrastructureEntitySummary[],
  entityType: InfrastructureTypeFilter,
  health: string,
  search: string,
  environment: string | null | undefined,
) {
  const sv = search.trim().toLowerCase();
  const envTarget = environment ? environment.toLowerCase() : null;
  return items.filter((item) => {
    if (envTarget && item.environment && item.environment.toLowerCase() !== envTarget) return false;
    if (envTarget && !item.environment) return false;
    if (entityType !== "all" && item.entity_type !== entityType) return false;
    if (health !== "all" && item.health_state !== health) return false;
    if (sv.length > 0) {
      const matchesText =
        item.display_name.toLowerCase().includes(sv) ||
        item.entity_id.toLowerCase().includes(sv) ||
        item.parent_display_name?.toLowerCase().includes(sv) === true ||
        item.related_services.some((s) => s.toLowerCase().includes(sv));
      if (!matchesText) return false;
    }
    return true;
  });
}

type SortKey =
  | "display_name"
  | "entity_type"
  | "health_state"
  | "cpu_usage"
  | "memory_usage"
  | "disk_usage"
  | "restart_count"
  | "error_rate"
  | "network_io"
  | "last_seen_unix_nano";

const HEALTH_RANK: Record<InfrastructureEntitySummary["health_state"], number> = {
  breach: 0,
  watch: 1,
  unknown: 2,
  healthy: 3,
};

function compareEntities(
  a: InfrastructureEntitySummary,
  b: InfrastructureEntitySummary,
  sortBy: SortKey,
  sortOrder: "asc" | "desc",
): number {
  const dir = sortOrder === "asc" ? 1 : -1;
  if (sortBy === "display_name" || sortBy === "entity_type") {
    return a[sortBy].localeCompare(b[sortBy]) * dir;
  }
  if (sortBy === "health_state") {
    return (HEALTH_RANK[a.health_state] - HEALTH_RANK[b.health_state]) * dir;
  }
  const av = a[sortBy] ?? -1;
  const bv = b[sortBy] ?? -1;
  return (av - bv) * dir;
}

type InfraViewMode = "list" | "hierarchy" | "map";
type MapColorBy = "health" | "cpu" | "memory" | "error_rate";
type OptionalInfraColumn = "disk" | "restarts" | "network" | "log_rate" | "environment";

const OPTIONAL_COLUMN_LABELS: Record<OptionalInfraColumn, string> = {
  disk: "Disk",
  restarts: "Restarts",
  network: "Network I/O",
  log_rate: "Log rate",
  environment: "Environment",
};

function utilizationBorderClass(value: number | null, warnAt = 0.6, badAt = 0.8): string {
  if (value === null) return "border-[var(--border)]";
  if (value >= badAt) return "border-[var(--status-danger-solid)]";
  if (value >= warnAt) return "border-[var(--status-warning-solid)]";
  return "border-[var(--status-success-solid)]";
}

function healthBorderClass(state: InfrastructureEntitySummary["health_state"]): string {
  if (state === "breach") return "border-[var(--status-danger-solid)]";
  if (state === "watch") return "border-[var(--status-warning-solid)]";
  if (state === "healthy") return "border-[var(--status-success-solid)]";
  return "border-[var(--border)]";
}

function InfraSortHeader({
  column,
  label,
  sortBy,
  sortOrder,
  onSort,
}: {
  column: SortKey;
  label: string;
  sortBy: SortKey;
  sortOrder: "asc" | "desc";
  onSort: (col: SortKey) => void;
}) {
  const ariaSort = sortBy === column ? (sortOrder === "asc" ? "ascending" : "descending") : "none";
  return (
    <th aria-sort={ariaSort}>
      <button type="button" className="sortable" onClick={() => onSort(column)}>
        {label}
        {sortBy === column && <span aria-hidden="true"> {sortOrder === "asc" ? "▲" : "▼"}</span>}
      </button>
    </th>
  );
}

function summarizeInfrastructure(items: InfrastructureEntitySummary[]) {
  return items.reduce(
    (acc, item) => {
      if (item.health_state === "healthy") acc.healthy += 1;
      else if (item.health_state === "watch") acc.watch += 1;
      else if (item.health_state === "breach") acc.breach += 1;
      else acc.unknown += 1;
      return acc;
    },
    { healthy: 0, watch: 0, breach: 0, unknown: 0 },
  );
}

export default function InfrastructureInventoryPage() {
  const routeSearch = route.useSearch();
  const navigate = useNavigate();
  const [userQuery, setUserQuery] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<InfraViewMode>(
    (routeSearch.view as InfraViewMode | undefined) ?? "list",
  );
  const [sortBy, setSortBy] = useState<SortKey>((routeSearch.sort as SortKey | undefined) ?? "health_state");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">(
    (routeSearch.order as "asc" | "desc" | undefined) ?? "asc",
  );
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Record<OptionalInfraColumn, boolean>>({
    disk: true,
    restarts: true,
    network: true,
    log_rate: true,
    environment: true,
  });
  const [mapColorBy, setMapColorBy] = useState<MapColorBy>("health");
  const healthFilter = routeSearch.health ?? "all";
  const entityTypeFilter = (routeSearch.type as InfrastructureTypeFilter) ?? "all";
  const search = routeSearch.search ?? "";

  function setHealthFilter(key: string) {
    void navigate({
      to: "/infrastructure",
      search: { ...routeSearch, health: key === "all" ? undefined : key },
    });
  }
  function setEntityTypeFilter(key: InfrastructureTypeFilter) {
    void navigate({
      to: "/infrastructure",
      search: { ...routeSearch, type: key === "all" ? undefined : key },
    });
  }
  function setSearch(value: string) {
    void navigate({
      to: "/infrastructure",
      search: { ...routeSearch, search: value || undefined },
      replace: true,
    });
  }

  function updateViewMode(next: InfraViewMode) {
    setViewMode(next);
    void navigate({
      to: "/infrastructure",
      search: { ...routeSearch, view: next === "list" ? undefined : next },
      replace: true,
    });
  }

  function handleSort(column: SortKey) {
    if (sortBy === column) {
      const nextOrder = sortOrder === "asc" ? "desc" : "asc";
      setSortOrder(nextOrder);
      void navigate({
        to: "/infrastructure",
        search: { ...routeSearch, sort: column, order: nextOrder },
        replace: true,
      });
    } else {
      setSortBy(column);
      setSortOrder("asc");
      void navigate({
        to: "/infrastructure",
        search: { ...routeSearch, sort: column, order: "asc" },
        replace: true,
      });
    }
  }

  const { format } = useTimeDisplay();
  const { fromMs, toMs } = useGlobalDateRange();
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();
  const from = String(BigInt(Math.floor(fromMs)) * 1_000_000n);
  const to = String(BigInt(Math.floor(toMs)) * 1_000_000n);

  const effectiveBaseIr = useMemo<NlqIrLike>(
    () => ({
      ...INFRA_BASE_IR,
      filters: environment ? [{ field: "environment", op: "eq", value: environment }] : [],
      time_range: { from, to },
    }),
    [environment, from, to],
  );

  const { data, isLoading, isError, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["infrastructure", "surface", tenantId, environment ?? "all", userQuery, fromMs, toMs],
    queryFn: async () => {
      const response = await runtime.nlq.execute(tenantId, {
        base_ir: effectiveBaseIr,
        question: userQuery ?? undefined,
        mode: "execute",
      });
      if (response.type !== "frame") {
        const notice =
          response.type === "decline" || response.type === "invalid_response"
            ? response.reason
            : response.type === "capabilities"
              ? response.hint
              : "Query returned non-tabular output.";
        return { items: [] as InfrastructureEntitySummary[], notice };
      }
      return {
        items: response.frame.data as unknown as InfrastructureEntitySummary[],
        notice: null as string | null,
      };
    },
    ...liveViewQueryOptions,
  });

  const items = data?.items ?? [];
  const nonFrameNotice = data?.notice ?? null;

  const filteredItems = useMemo(
    () =>
      applyFilters(items, entityTypeFilter, healthFilter, search, environment).sort((a, b) =>
        compareEntities(a, b, sortBy, sortOrder),
      ),
    [items, entityTypeFilter, healthFilter, search, environment, sortBy, sortOrder],
  );

  const typeCounts = useMemo(() => {
    const base = applyFilters(items, "all", healthFilter, search, environment);
    const counts: Partial<Record<InfrastructureTypeFilter, number>> = { all: base.length };
    for (const item of base) {
      counts[item.entity_type] = (counts[item.entity_type] ?? 0) + 1;
    }
    return counts;
  }, [items, healthFilter, search, environment]);

  const healthCounts = useMemo(
    () => summarizeInfrastructure(applyFilters(items, entityTypeFilter, "all", search, environment)),
    [items, entityTypeFilter, search, environment],
  );

  const hierarchyGroups = useMemo(() => {
    const groups = new Map<
      string,
      {
        label: string;
        parentId: string | null;
        parentType: InfrastructureEntityType | null;
        children: InfrastructureEntitySummary[];
      }
    >();
    for (const item of filteredItems) {
      const label = item.parent_display_name ?? item.parent_id ?? "Top-level";
      const key = item.parent_id ?? label;
      const existing = groups.get(key);
      if (existing) {
        existing.children.push(item);
      } else {
        groups.set(key, {
          label,
          parentId: item.parent_id,
          parentType: item.parent_id ? inferParentEntityType(item.entity_type) : null,
          children: [item],
        });
      }
    }
    return Array.from(groups.values());
  }, [filteredItems]);

  const summary = useMemo(() => summarizeInfrastructure(filteredItems), [filteredItems]);

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Inventory</div>
          <h1>Infrastructure</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <DataFreshness dataUpdatedAt={dataUpdatedAt} viewMode="live" />
          <div className="flex items-center gap-1 rounded border border-[var(--border)] p-0.5">
            {(
              [
                { id: "list", label: "List" },
                { id: "hierarchy", label: "Hierarchy" },
                { id: "map", label: "Host Map" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={viewMode === opt.id}
                onClick={() => updateViewMode(opt.id)}
                className={`rounded px-2.5 py-1 text-xs font-bold ${
                  viewMode === opt.id
                    ? "bg-[var(--brand)] text-[var(--bg)]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {viewMode === "list" && (
            <div className="relative">
              <button
                type="button"
                aria-expanded={columnsOpen}
                onClick={() => setColumnsOpen((prev) => !prev)}
                className="rounded border border-[var(--border)] px-2.5 py-1 text-xs font-bold text-[var(--text)] hover:border-[var(--brand)]"
              >
                Columns
              </button>
              {columnsOpen && (
                <div className="absolute right-0 top-full z-20 mt-1 w-44 rounded border border-[var(--border)] bg-[var(--surface-raised)] p-2 shadow-lg">
                  {(Object.keys(OPTIONAL_COLUMN_LABELS) as OptionalInfraColumn[]).map((col) => (
                    <label key={col} className="flex items-center gap-2 py-1 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={visibleColumns[col]}
                        onChange={(e) => setVisibleColumns((prev) => ({ ...prev, [col]: e.target.checked }))}
                      />
                      <span>{OPTIONAL_COLUMN_LABELS[col]}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="toolbar-row">
        <QueryInput
          baseIr={effectiveBaseIr}
          placeholder='Filter infrastructure, e.g. "prod pods for checkout in breach"'
          onSubmit={(text) => {
            setUserQuery(text);
            void navigate({ to: "/infrastructure", search: {} });
          }}
        />
      </div>

      {nonFrameNotice && (
        <div
          role="status"
          className="rounded border border-[var(--warn)] bg-[var(--warn-bg,transparent)] px-3 py-2 text-xs text-[var(--text)]"
        >
          {nonFrameNotice}
        </div>
      )}

      <div className="toolbar-row flex-wrap gap-y-2">
        <PillFilter
          pills={(["all", ...ENTITY_TYPES] as InfrastructureTypeFilter[]).map((type) => ({
            key: type,
            label: type === "all" ? "All types" : type,
            count: typeCounts[type] ?? 0,
            icon: type !== "all" ? ENTITY_TYPE_ICONS[type] : undefined,
          }))}
          activeKey={entityTypeFilter}
          onSelect={(key) => setEntityTypeFilter(key as InfrastructureTypeFilter)}
          rounded
          ariaLabel="Filter by entity type"
        />

        <PillFilter
          pills={(["all", "healthy", "watch", "breach", "unknown"] as const).map((health) => {
            const count =
              health === "all"
                ? healthCounts.healthy + healthCounts.watch + healthCounts.breach + healthCounts.unknown
                : healthCounts[health];
            const activeColor =
              health === "breach"
                ? "var(--bad)"
                : health === "watch"
                  ? "var(--warn)"
                  : health === "healthy"
                    ? "var(--good)"
                    : health === "unknown"
                      ? "var(--muted)"
                      : "var(--brand)";
            return { key: health, label: health === "all" ? "All health" : health, count, activeColor };
          })}
          activeKey={healthFilter}
          onSelect={(key) => setHealthFilter(key)}
          rounded
          ariaLabel="Filter by health status"
        />

        <input
          type="search"
          aria-label="Search entities"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search entities…"
          className="ml-auto min-w-[180px] px-2.5 py-1 text-xs border border-[var(--border)] bg-transparent text-[var(--text)] placeholder:text-[var(--muted)] rounded focus:outline-none focus:border-[var(--brand)]"
        />
      </div>

      <section
        className="grid grid-cols-5 gap-3 max-[960px]:grid-cols-3 max-[560px]:grid-cols-1"
        aria-label="Infrastructure summary"
      >
        <MetricCard label="Entities" value={String(filteredItems.length)} tone="info" />
        <MetricCard label="Healthy" value={String(summary.healthy)} tone="good" />
        <MetricCard label="Watch" value={String(summary.watch)} tone="warn" />
        <MetricCard label="Breach" value={String(summary.breach)} tone="bad" />
        <MetricCard label="Unknown" value={String(summary.unknown)} tone="neutral" />
      </section>

      <TablePanel>
        {isLoading ? (
          <LoadingState>Loading infrastructure…</LoadingState>
        ) : isError ? (
          <ErrorState
            title="Failed to load infrastructure"
            description="Infrastructure inventory could not be loaded."
            error={error instanceof Error ? error.message : String(error)}
            onRetry={() => void refetch()}
          />
        ) : filteredItems.length === 0 ? (
          <EmptyState
            title="No infrastructure entities found"
            description="No entities matched the current filters."
          />
        ) : viewMode === "hierarchy" ? (
          <div data-testid="infra-hierarchy-view" className="grid gap-3 p-3">
            {hierarchyGroups.map((group) => (
              <div
                key={group.parentId ?? group.label}
                className="rounded border border-[var(--border)] bg-[var(--surface-1)] p-3"
              >
                <div className="mb-2 text-xs font-bold uppercase text-[var(--text-strong)]">
                  {group.parentId && group.parentType ? (
                    <Link
                      to="/infrastructure/$entityType/$entityId"
                      params={{ entityType: group.parentType, entityId: group.parentId }}
                      className="text-[var(--brand)] hover:underline"
                    >
                      {group.label}
                    </Link>
                  ) : (
                    group.label
                  )}{" "}
                  ({group.children.length})
                </div>
                <div className="grid gap-1.5">
                  {group.children.map((child) => (
                    <div
                      key={`${child.entity_type}:${child.entity_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-1 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        {ENTITY_TYPE_ICONS[child.entity_type]}
                        <Link
                          to="/infrastructure/$entityType/$entityId"
                          params={{ entityType: child.entity_type, entityId: child.entity_id }}
                          className="font-semibold text-[var(--brand)] hover:underline"
                        >
                          {child.display_name}
                        </Link>
                        <span className="text-[var(--muted)]">{child.entity_type}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <HealthStatus healthState={child.health_state} />
                        <span className="font-mono text-[var(--muted)]">
                          CPU {child.cpu_usage != null ? `${Math.round(child.cpu_usage * 100)}%` : "--"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : viewMode === "map" ? (
          <div className="grid gap-3 p-3">
            <div className="flex items-center justify-end gap-2">
              <label className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-[var(--muted)]">Color by</span>
                <Select
                  aria-label="Color by"
                  value={mapColorBy}
                  onChange={(e) => setMapColorBy(e.target.value as MapColorBy)}
                  className="w-36"
                >
                  <SelectOption value="health">Health</SelectOption>
                  <SelectOption value="cpu">CPU</SelectOption>
                  <SelectOption value="memory">Memory</SelectOption>
                  <SelectOption value="error_rate">Error rate</SelectOption>
                </Select>
              </label>
            </div>
            <div
              data-testid="infra-host-map"
              className="grid gap-2"
              style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}
            >
              {filteredItems.map((item) => {
                const borderToken =
                  mapColorBy === "cpu"
                    ? utilizationBorderClass(item.cpu_usage)
                    : mapColorBy === "memory"
                      ? utilizationBorderClass(item.memory_usage)
                      : mapColorBy === "error_rate"
                        ? utilizationBorderClass(item.error_rate, 0.01, 0.05)
                        : healthBorderClass(item.health_state);
                const metricLabel =
                  mapColorBy === "memory"
                    ? `Mem ${item.memory_usage != null ? `${Math.round(item.memory_usage * 100)}%` : "--"}`
                    : mapColorBy === "error_rate"
                      ? `Err ${item.error_rate != null ? `${(item.error_rate * 100).toFixed(1)}%` : "--"}`
                      : `CPU ${item.cpu_usage != null ? `${Math.round(item.cpu_usage * 100)}%` : "--"}`;
                return (
                  <Link
                    key={`${item.entity_type}:${item.entity_id}`}
                    to="/infrastructure/$entityType/$entityId"
                    params={{ entityType: item.entity_type, entityId: item.entity_id }}
                    className={`block rounded border-2 ${borderToken} bg-[var(--surface-1)] p-2.5 text-xs no-underline hover:bg-[var(--surface)]`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-bold text-[var(--text-strong)]">
                        {item.display_name}
                      </span>
                      {ENTITY_TYPE_ICONS[item.entity_type]}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--muted)]">
                      <span>{item.entity_type}</span>
                      <span className="font-mono">{metricLabel}</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        ) : (
          <table aria-label="Infrastructure inventory">
            <thead>
              <tr>
                <InfraSortHeader
                  column="display_name"
                  label="Entity"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
                <InfraSortHeader
                  column="entity_type"
                  label="Type"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
                <InfraSortHeader
                  column="health_state"
                  label="Health"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
                <InfraSortHeader
                  column="cpu_usage"
                  label="CPU"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
                <InfraSortHeader
                  column="memory_usage"
                  label="Memory"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
                {visibleColumns.disk && (
                  <InfraSortHeader
                    column="disk_usage"
                    label="Disk"
                    sortBy={sortBy}
                    sortOrder={sortOrder}
                    onSort={handleSort}
                  />
                )}
                {visibleColumns.restarts && (
                  <InfraSortHeader
                    column="restart_count"
                    label="Restarts"
                    sortBy={sortBy}
                    sortOrder={sortOrder}
                    onSort={handleSort}
                  />
                )}
                {visibleColumns.network && (
                  <InfraSortHeader
                    column="network_io"
                    label="Network I/O"
                    sortBy={sortBy}
                    sortOrder={sortOrder}
                    onSort={handleSort}
                  />
                )}
                <InfraSortHeader
                  column="error_rate"
                  label="Error rate"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
                {visibleColumns.log_rate && <th>Log rate</th>}
                <th>Related services</th>
                {visibleColumns.environment && <th>Environment</th>}
                <InfraSortHeader
                  column="last_seen_unix_nano"
                  label="Last seen"
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                />
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => (
                <InfrastructureRow
                  key={`${item.entity_type}:${item.entity_id}`}
                  item={item}
                  format={format}
                  visibleColumns={visibleColumns}
                />
              ))}
            </tbody>
          </table>
        )}
      </TablePanel>
    </section>
  );
}

function InfrastructureRow({
  item,
  format,
  visibleColumns,
}: {
  item: InfrastructureEntitySummary;
  format: import("../lib/timeDisplay").TimeFormat;
  visibleColumns: Record<OptionalInfraColumn, boolean>;
}) {
  const rowBorderClass =
    item.health_state === "breach"
      ? "border-l-2 border-l-[var(--status-danger-solid)]"
      : item.health_state === "watch"
        ? "border-l-2 border-l-[var(--status-warning-solid)]"
        : "";

  return (
    <tr className={rowBorderClass}>
      <td className="strong-cell">
        <Link
          to="/infrastructure/$entityType/$entityId"
          params={{ entityType: item.entity_type, entityId: item.entity_id }}
        >
          {item.display_name}
        </Link>
      </td>
      <td>
        <span className="flex items-center gap-1.5 text-[var(--muted)]">
          {ENTITY_TYPE_ICONS[item.entity_type]}
          <span>{item.entity_type}</span>
        </span>
      </td>
      <td>
        <HealthStatus healthState={item.health_state} />
      </td>
      <td>
        <UtilizationBar value={item.cpu_usage} />
      </td>
      <td>
        <UtilizationBar value={item.memory_usage} />
      </td>
      {visibleColumns.disk && (
        <td>
          <UtilizationBar value={item.disk_usage} />
        </td>
      )}
      {visibleColumns.restarts && (
        <td className="font-mono tabular-nums">
          {item.restart_count === null ? <span className="text-[var(--muted)]">--</span> : item.restart_count}
        </td>
      )}
      {visibleColumns.network && (
        <td className="font-mono tabular-nums">
          {item.network_io === null ? (
            <span className="text-[var(--muted)]">--</span>
          ) : (
            formatNetworkRate(item.network_io)
          )}
        </td>
      )}
      <td>
        {item.error_rate === null ? (
          <span className="text-[var(--muted)]">--</span>
        ) : (
          `${(item.error_rate * 100).toFixed(2)}%`
        )}
      </td>
      {visibleColumns.log_rate && (
        <td>
          {item.log_rate_per_minute === null ? (
            <span className="text-[var(--muted)]">--</span>
          ) : (
            `${item.log_rate_per_minute.toFixed(2)}/min`
          )}
        </td>
      )}
      <td>
        <RelatedServiceLinks services={item.related_services} />
      </td>
      {visibleColumns.environment && (
        <td>{item.environment ?? <span className="text-[var(--muted)]">--</span>}</td>
      )}
      <td>{formatTimestamp(item.last_seen_unix_nano, format)}</td>
    </tr>
  );
}

function RelatedServiceLinks({ services }: { services: string[] }) {
  if (services.length === 0) return <span className="text-[var(--muted)]">--</span>;
  return (
    <>
      {services.map((service, i) => (
        <span key={service}>
          {i > 0 && ", "}
          <Link to="/services/$serviceId" params={{ serviceId: service }}>
            {service}
          </Link>
        </span>
      ))}
    </>
  );
}

function HealthStatus({ healthState }: { healthState: InfrastructureEntitySummary["health_state"] }) {
  if (healthState === "breach") return <Badge tone="bad">Breach</Badge>;
  if (healthState === "watch") return <Badge tone="warn">Watch</Badge>;
  if (healthState === "healthy") return <Badge tone="good">Healthy</Badge>;
  return <Badge tone="neutral">Unknown</Badge>;
}
