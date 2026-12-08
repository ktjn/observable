import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ServiceSummary, TopologyEdge } from "../api/services";
import { useRuntime } from "../hooks/useRuntime";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { CopyableText } from "../components/ui/copy-button";
import { DataFreshness } from "../components/ui/data-freshness";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { Input } from "../components/ui/input";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { ErrorRateCell, LatencyCell } from "../components/ui/metric-cells";
import { TablePanel } from "../components/ui/table-panel";
import { TopologyMap, type TopologyNodeMetrics } from "../components/topology/TopologyMap";
import { QueryInput } from "../features/nlq/QueryInput";
import { deriveViewFiltersFromIr, type NlqIrLike } from "../features/nlq/queryFilters";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { useReadonlyViewSubscription } from "../hooks/useReadonlyViewSubscription";
import { useTenantContext } from "../hooks/useTenantContext";
import {
  deriveViewTimeRange,
  type ViewChange,
  type ViewSubscriptionDefinition,
} from "../runtime/viewSubscriptionProtocol";
import { LogExplorer } from "./LogSearch";

const SERVICES_BASE_IR: NlqIrLike = {
  operation: "catalog",
  signals: ["metrics"],
  filters: [],
  time_range: { from: "now-1h", to: "now" },
};

type ViewMode = "list" | "topology";

interface ServiceStatusEntry {
  active_alert_count?: number;
  slo_breaching?: boolean;
  latest_deployment?: string | null;
}

type ServiceStatusMap = Record<string, ServiceStatusEntry>;

function isStatusRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeStatusIntoSummary(
  summary: { items: ServiceSummary[] } | undefined,
  statusMap: ServiceStatusMap,
): { items: ServiceSummary[] } | undefined {
  if (!summary || !Array.isArray(summary.items)) return undefined;
  return {
    ...summary,
    items: summary.items.map((item) => {
      const patch = statusMap[item.service_name];
      if (!patch) return item;
      return {
        ...item,
        ...(patch.active_alert_count !== undefined ? { active_alert_count: patch.active_alert_count } : {}),
        ...(patch.slo_breaching !== undefined ? { slo_breaching: patch.slo_breaching } : {}),
        ...(patch.latest_deployment !== undefined ? { latest_deployment: patch.latest_deployment } : {}),
      };
    }),
  };
}

// ── Services page ─────────────────────────────────────────────────────────────

function SortIndicator({
  column,
  sortBy,
  sortOrder,
}: {
  column: keyof ServiceSummary;
  sortBy: keyof ServiceSummary;
  sortOrder: "asc" | "desc";
}) {
  if (sortBy !== column) return null;
  return <span aria-hidden="true"> {sortOrder === "asc" ? "▲" : "▼"}</span>;
}

export default function ServicesPage() {
  const urlSearch = useSearch({ strict: false }) as {
    focus?: "experience";
    view?: ViewMode;
    sort?: keyof ServiceSummary;
    order?: "asc" | "desc";
    q?: string;
    focusService?: string;
  };
  const navigate = useNavigate();
  const isExperienceFocus = urlSearch.focus === "experience";
  const [view, setView] = useState<ViewMode>(urlSearch.view ?? "list");
  const [environment, setEnvironment] = useState<string>("all");
  const [search, setSearch] = useState(urlSearch.q ?? "");
  const [sortBy, setSortBy] = useState<keyof ServiceSummary>(
    urlSearch.sort ?? (isExperienceFocus ? "error_rate" : "service_name"),
  );
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">(
    urlSearch.order ?? (isExperienceFocus ? "desc" : "asc"),
  );
  const { tenantId, environment: globalEnvironment } = useTenantContext();
  const dateRange = useGlobalDateRange();
  const runtime = useRuntime();
  const pushedStatusRef = useRef<ServiceStatusMap>({});
  const effectiveEnvironment = environment !== "all" ? environment : (globalEnvironment ?? "all");

  function syncUrl(patch: Record<string, unknown>) {
    void navigate({
      to: "/services",
      search: ((prev: Record<string, unknown>) => ({ ...prev, ...patch })) as never,
      replace: true,
    });
  }

  function updateView(nextView: ViewMode) {
    setView(nextView);
    syncUrl({ view: nextView === "list" ? undefined : nextView });
  }

  function updateSearchText(nextSearch: string) {
    setSearch(nextSearch);
    syncUrl({ q: nextSearch.trim() ? nextSearch : undefined });
  }

  const summaryQueryKey = useMemo(
    () => ["services-summary", tenantId, effectiveEnvironment, dateRange.fromMs, dateRange.toMs] as const,
    [tenantId, effectiveEnvironment, dateRange.fromMs, dateRange.toMs],
  );

  const {
    data: servicesData,
    isLoading,
    isError,
    error,
    refetch,
    dataUpdatedAt,
  } = useQuery({
    queryKey: summaryQueryKey,
    queryFn: () =>
      runtime.services.list(tenantId, {
        environment: effectiveEnvironment === "all" ? undefined : effectiveEnvironment,
        from: dateRange.fromMs,
        to: dateRange.toMs,
      }),
  });

  const { data: catalogServicesData } = useQuery({
    queryKey: ["services-catalog-bridge", tenantId],
    queryFn: () =>
      runtime.catalog?.services
        ? runtime.catalog.services(tenantId, 0, "")
        : Promise.resolve({ items: [], total: 0 }),
    enabled: Boolean(runtime.catalog?.services),
  });

  const catalogByOperationalName = useMemo(() => {
    const map = new Map<string, { id: string; domain?: string | null; criticality?: string | null }>();
    for (const svc of catalogServicesData?.items ?? []) {
      if (svc.operational_name) {
        map.set(svc.operational_name, {
          id: svc.id,
          domain: svc.domain,
          criticality: svc.criticality,
        });
      }
    }
    return map;
  }, [catalogServicesData]);

  const viewTimeRange = useMemo(
    () =>
      deriveViewTimeRange({
        preset: dateRange.preset,
        fromMs: dateRange.fromMs,
        toMs: dateRange.toMs,
      }),
    [dateRange.preset, dateRange.fromMs, dateRange.toMs],
  );

  const subscriptionViews = useMemo<readonly ViewSubscriptionDefinition[]>(
    () => [
      {
        viewId: "service-status",
        query:
          effectiveEnvironment === "all"
            ? { kind: "service-status" }
            : { kind: "service-status", environment: effectiveEnvironment },
        timeRange: viewTimeRange,
        queryKey: summaryQueryKey,
        applyData: (current, data) => {
          if (!isStatusRecord(data)) return current;
          const nextMap: ServiceStatusMap = {};
          for (const [service, entry] of Object.entries(data)) {
            if (isStatusRecord(entry)) {
              nextMap[service] = entry as ServiceStatusEntry;
            }
          }
          pushedStatusRef.current = nextMap;
          return mergeStatusIntoSummary(current as { items: ServiceSummary[] } | undefined, nextMap);
        },
        applyDelta: (current, changes: ViewChange[]) => {
          const nextMap: ServiceStatusMap = { ...pushedStatusRef.current };
          for (const change of changes) {
            if (change.op === "upsert" && isStatusRecord(change.value)) {
              nextMap[change.key] = {
                ...(nextMap[change.key] ?? {}),
                ...(change.value as ServiceStatusEntry),
              };
            } else if (change.op === "delete") {
              delete nextMap[change.key];
            }
          }
          pushedStatusRef.current = nextMap;
          return mergeStatusIntoSummary(current as { items: ServiceSummary[] } | undefined, nextMap);
        },
      },
    ],
    [effectiveEnvironment, viewTimeRange, summaryQueryKey],
  );

  const subscription = useReadonlyViewSubscription({
    tenantId,
    views: subscriptionViews,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: lastUpdatedAt is the trigger that recomputes when a push lands; the merge reads pushedStatusRef, which is a ref and cannot be a dependency
  const items = useMemo(
    () => mergeStatusIntoSummary(servicesData, pushedStatusRef.current)?.items ?? servicesData?.items ?? [],
    [servicesData, subscription.lastUpdatedAt],
  );

  const filteredAndSorted = useMemo(() => {
    let list = [...items];
    if (search) {
      const sv = search.trim().toLowerCase();
      list = list.filter((s) => {
        const catalogMeta = catalogByOperationalName.get(s.service_name);
        return (
          s.service_name.toLowerCase().includes(sv) ||
          (catalogMeta?.domain?.toLowerCase().includes(sv) ?? false)
        );
      });
    }
    list.sort((a, b) => {
      const valA = a[sortBy] ?? "";
      const valB = b[sortBy] ?? "";
      if (valA < valB) return sortOrder === "asc" ? -1 : 1;
      if (valA > valB) return sortOrder === "asc" ? 1 : -1;
      return 0;
    });
    return list;
  }, [items, search, sortBy, sortOrder, catalogByOperationalName]);

  const stats = useMemo(() => {
    if (filteredAndSorted.length === 0) return { count: 0, avgP95: 0, avgError: 0, alertCount: 0 };
    const count = filteredAndSorted.length;
    const avgP95 = filteredAndSorted.reduce((acc, s) => acc + s.p95_latency_ms, 0) / count;
    const avgError = filteredAndSorted.reduce((acc, s) => acc + s.error_rate, 0) / count;
    const alertCount = filteredAndSorted.reduce((acc, s) => acc + s.active_alert_count, 0);
    return { count, avgP95, avgError, alertCount };
  }, [filteredAndSorted]);

  const serviceMetricsMap = useMemo(() => {
    const map: Record<string, TopologyNodeMetrics> = {};
    for (const item of filteredAndSorted) {
      map[item.service_name] = {
        errorRate: item.error_rate,
        p95LatencyMs: item.p95_latency_ms,
        activeAlerts: item.active_alert_count,
        requestRate: item.request_rate,
      };
    }
    return map;
  }, [filteredAndSorted]);

  function handleSort(column: keyof ServiceSummary) {
    if (sortBy === column) {
      const nextOrder = sortOrder === "asc" ? "desc" : "asc";
      setSortOrder(nextOrder);
      syncUrl({ sort: column, order: nextOrder });
    } else {
      setSortBy(column);
      setSortOrder("asc");
      syncUrl({ sort: column, order: "asc" });
    }
  }

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">
            {isExperienceFocus ? "Customer Experience" : "Services"}
          </div>
          <h1>{isExperienceFocus ? "Customer Experience & Service Impact" : "Services"}</h1>
        </div>
        <div className="flex items-center gap-3">
          <Link to="/catalog" className="secondary-link">
            Service catalog →
          </Link>
          <DataFreshness
            dataUpdatedAt={Math.max(dataUpdatedAt, subscription.lastUpdatedAt ?? 0)}
            viewMode={subscription.status === "paused" ? "historical" : "live"}
            subscriptionStatus={subscription.status}
          />
          <div className="flex items-center gap-1 border border-[var(--border)] rounded p-0.5">
            <button
              type="button"
              onClick={() => updateView("list")}
              aria-pressed={view === "list"}
              className={[
                "px-3 py-1 text-xs font-bold rounded transition-colors",
                view === "list"
                  ? "bg-[var(--brand)] text-[var(--bg)]"
                  : "text-[var(--muted)] hover:text-[var(--text)]",
              ].join(" ")}
            >
              List
            </button>
            <button
              type="button"
              onClick={() => updateView("topology")}
              aria-pressed={view === "topology"}
              className={[
                "px-3 py-1 text-xs font-bold rounded transition-colors",
                view === "topology"
                  ? "bg-[var(--brand)] text-[var(--bg)]"
                  : "text-[var(--muted)] hover:text-[var(--text)]",
              ].join(" ")}
            >
              Topology
            </button>
          </div>
        </div>
      </div>

      <nav
        aria-label="Services hub"
        className="flex flex-wrap items-center gap-4 border-b border-[var(--border)] pb-2 text-xs"
      >
        <Link
          to="/services"
          aria-current="page"
          className="font-semibold text-[var(--brand)] underline underline-offset-4"
        >
          Telemetry
        </Link>
        <Link
          to="/catalog"
          search={{ view: "overview" }}
          className="text-[var(--muted)] hover:text-[var(--text)]"
        >
          Health overview
        </Link>
        <Link
          to="/catalog"
          search={{ view: "review" }}
          className="text-[var(--muted)] hover:text-[var(--text)]"
        >
          Governance review
        </Link>
        <Link
          to="/catalog"
          search={{ view: "gaps" }}
          className="text-[var(--muted)] hover:text-[var(--text)]"
        >
          Coverage &amp; gaps
        </Link>
        <Link
          to="/catalog"
          search={{ view: "providers" }}
          className="text-[var(--muted)] hover:text-[var(--text)]"
        >
          Providers
        </Link>
      </nav>

      <div className="toolbar-row flex-wrap gap-2">
        <div className="min-w-[260px] flex-1">
          <QueryInput
            baseIr={SERVICES_BASE_IR}
            placeholder='Filter services, e.g. "prod checkout services"'
            onIr={(ir) => {
              const filters = deriveViewFiltersFromIr(ir, "services");
              updateSearchText(filters.text ?? "");
              setEnvironment(filters.environment ?? "all");
            }}
          />
        </div>
        <Input
          type="search"
          aria-label="Quick filter services"
          placeholder="Quick filter by name or domain…"
          value={search}
          onChange={(e) => updateSearchText(e.target.value)}
          className="h-8 w-56 text-xs"
        />
      </div>

      {isExperienceFocus && (
        <section
          aria-label="Customer experience focus"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--muted)]"
        >
          <span>Prioritizing services by error rate and latency impact on customer journeys.</span>
          <div className="flex items-center gap-3">
            <Link to="/catalog" search={{ view: "overview" }} className="text-[var(--brand)] hover:underline">
              Service health overview →
            </Link>
            <Link to="/services" className="text-[var(--brand)] hover:underline">
              Show all services
            </Link>
          </div>
        </section>
      )}

      {view === "list" && (
        <>
          <p className="text-xs text-[var(--muted)]">
            Telemetry signals per service name. Health and agreed expectations are assessed per catalog
            service and environment class in the{" "}
            <Link to="/catalog" search={{ view: "review" }} className="text-[var(--brand)] underline">
              service review
            </Link>
            .
          </p>

          <section
            className="grid gap-3 max-[860px]:grid-cols-2 max-[560px]:grid-cols-1"
            style={{ gridTemplateColumns: "repeat(4, minmax(140px, 1fr))" }}
            aria-label="Service summary"
          >
            <MetricCard label="Services" value={String(stats.count)} tone="info" />
            <MetricCard
              label="Active Alerts"
              value={String(stats.alertCount)}
              tone={stats.alertCount > 0 ? "warn" : "good"}
            />
            <MetricCard
              label="Avg P95"
              value={`${Math.round(stats.avgP95)}ms`}
              tone={stats.avgP95 >= 500 ? "bad" : stats.avgP95 >= 100 ? "warn" : "good"}
            />
            <MetricCard
              label="Avg Error Rate"
              value={`${(stats.avgError * 100).toFixed(2)}%`}
              tone={stats.avgError > 0.05 ? "bad" : stats.avgError > 0.01 ? "warn" : "good"}
            />
          </section>

          <TablePanel>
            {isLoading ? (
              <LoadingState>Loading services…</LoadingState>
            ) : isError ? (
              <ErrorState
                title="Failed to load services"
                description={error instanceof Error ? error.message : "Could not load service summaries."}
                onRetry={() => void refetch()}
              />
            ) : filteredAndSorted.length === 0 ? (
              <EmptyState title="No services found" description="No services matched the current filters." />
            ) : (
              <table aria-label="Service catalog">
                <thead>
                  <tr>
                    <th
                      aria-sort={
                        sortBy === "service_name"
                          ? sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button type="button" className="sortable" onClick={() => handleSort("service_name")}>
                        Service
                        <SortIndicator column="service_name" sortBy={sortBy} sortOrder={sortOrder} />
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy === "request_rate"
                          ? sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button type="button" className="sortable" onClick={() => handleSort("request_rate")}>
                        RPS
                        <SortIndicator column="request_rate" sortBy={sortBy} sortOrder={sortOrder} />
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy === "error_rate" ? (sortOrder === "asc" ? "ascending" : "descending") : "none"
                      }
                    >
                      <button type="button" className="sortable" onClick={() => handleSort("error_rate")}>
                        Error Rate
                        <SortIndicator column="error_rate" sortBy={sortBy} sortOrder={sortOrder} />
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy === "p95_latency_ms"
                          ? sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button type="button" className="sortable" onClick={() => handleSort("p95_latency_ms")}>
                        P95
                        <SortIndicator column="p95_latency_ms" sortBy={sortBy} sortOrder={sortOrder} />
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy === "active_alert_count"
                          ? sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        className="sortable"
                        onClick={() => handleSort("active_alert_count")}
                      >
                        Alerts
                        <SortIndicator column="active_alert_count" sortBy={sortBy} sortOrder={sortOrder} />
                      </button>
                    </th>
                    <th
                      aria-sort={
                        sortBy === "latest_deployment"
                          ? sortOrder === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        className="sortable"
                        onClick={() => handleSort("latest_deployment")}
                      >
                        Latest Deploy
                        <SortIndicator column="latest_deployment" sortBy={sortBy} sortOrder={sortOrder} />
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAndSorted.map((row) => (
                    <ServiceRow
                      key={row.service_name}
                      row={row}
                      catalogMeta={catalogByOperationalName.get(row.service_name)}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </TablePanel>
        </>
      )}

      {view === "topology" && (
        <TopologyView
          tenantId={tenantId}
          environment={effectiveEnvironment}
          fromMs={dateRange.fromMs}
          toMs={dateRange.toMs}
          search={search}
          initialFocusedService={urlSearch.focusService}
          serviceMetrics={serviceMetricsMap}
        />
      )}
    </section>
  );
}

// ── Service list row ──────────────────────────────────────────────────────────

function ServiceRow({
  row,
  catalogMeta,
}: {
  row: ServiceSummary;
  catalogMeta?: { id: string; domain?: string | null; criticality?: string | null };
}) {
  return (
    <tr>
      <td className="strong-cell">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/services/$serviceId" params={{ serviceId: row.service_name }}>
            {row.service_name}
          </Link>
          {catalogMeta && (
            <Link
              to="/catalog/services/$serviceId"
              params={{ serviceId: catalogMeta.id }}
              className="text-[10px] font-normal text-[var(--muted)] underline"
            >
              Catalog
            </Link>
          )}
          {catalogMeta?.domain && (
            <span className="text-[10px] font-normal text-[var(--muted)]">{catalogMeta.domain}</span>
          )}
        </div>
      </td>
      <td>{row.request_rate.toFixed(2)}</td>
      <td>
        <ErrorRateCell value={row.error_rate} />
      </td>
      <td>
        <LatencyCell valueMs={row.p95_latency_ms} />
      </td>
      <td>
        <div className="flex items-center gap-1.5">
          {row.active_alert_count > 0 ? (
            <span style={{ color: "var(--warn)", fontWeight: 700 }}>{row.active_alert_count}</span>
          ) : (
            row.active_alert_count
          )}
          {row.slo_breaching && <Badge tone="bad">SLO firing</Badge>}
        </div>
      </td>
      <td>
        {row.latest_deployment ? (
          <CopyableText value={row.latest_deployment} label="Copy deployment version" mono />
        ) : (
          <span className="text-[var(--muted)]">--</span>
        )}
      </td>
    </tr>
  );
}

// ── Topology view ─────────────────────────────────────────────────────────────

function TopologyView({
  tenantId,
  environment,
  fromMs,
  toMs,
  search,
  initialFocusedService,
  serviceMetrics,
}: {
  tenantId: string;
  environment: string;
  fromMs: number;
  toMs: number;
  search: string;
  initialFocusedService?: string;
  serviceMetrics: Record<string, TopologyNodeMetrics>;
}) {
  const runtime = useRuntime();
  const [focusedService, setFocusedService] = useState<string | null>(initialFocusedService ?? null);
  const [edgePopover, setEdgePopover] = useState<{
    edge: TopologyEdge;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!edgePopover) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setEdgePopover(null);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [edgePopover]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["topology", tenantId, environment, fromMs, toMs],
    queryFn: () =>
      runtime.topology.get(tenantId, {
        environment: environment === "all" ? undefined : environment,
        from: fromMs,
        to: toMs,
      }),
  });

  const { data: servicesData } = useQuery({
    queryKey: ["services", tenantId],
    queryFn: () => runtime.services.listNames(tenantId),
  });

  const sv = search.trim().toLowerCase();
  const scopedNames = useMemo(() => {
    const set = new Set<string>(Object.keys(serviceMetrics));
    for (const edge of data?.edges ?? []) {
      if (edge.caller) set.add(edge.caller);
      if (edge.callee) set.add(edge.callee);
    }
    if (set.size === 0) {
      for (const name of servicesData?.items ?? []) {
        if (name) set.add(name);
      }
    }
    return Array.from(set).filter((s) => s !== "" && (!sv || s.toLowerCase().includes(sv)));
  }, [serviceMetrics, data, servicesData, sv]);

  return (
    <>
      {focusedService && (
        <div className="flex gap-4 items-center py-2">
          <Button variant="secondary" onClick={() => setFocusedService(null)}>
            ← All services
          </Button>
          <span>Viewing: {focusedService}</span>
          <Link to="/services/$serviceId" params={{ serviceId: focusedService }}>
            → Service detail
          </Link>
        </div>
      )}

      <div
        className={
          focusedService ? "grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_420px]" : "grid gap-3"
        }
      >
        <TablePanel className="overflow-hidden relative bg-[var(--surface-inset)] h-[calc(100vh-14rem)] min-h-[360px]">
          {isLoading ? (
            <LoadingState>Loading topology…</LoadingState>
          ) : error ? (
            <ErrorState title="Failed to load topology" description={String(error)} />
          ) : (
            <div className="relative h-full w-full flex flex-col">
              {edgePopover && (
                <div
                  role="dialog"
                  aria-label={`${edgePopover.edge.caller} to ${edgePopover.edge.callee} edge details`}
                  style={{
                    position: "absolute",
                    left: Math.max(8, Math.min(edgePopover.x, 420)),
                    top: Math.max(8, Math.min(edgePopover.y, 320)),
                    zIndex: 10,
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                    borderRadius: "4px",
                    padding: "0.625rem",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.35rem",
                    minWidth: "200px",
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span>
                      {edgePopover.edge.caller} → {edgePopover.edge.callee}
                    </span>
                    <button
                      type="button"
                      aria-label="Close edge details"
                      onClick={() => setEdgePopover(null)}
                      className="text-[var(--muted)] hover:text-[var(--text)] px-1"
                    >
                      ×
                    </button>
                  </div>
                  <div className="text-[11px] text-[var(--muted)] tabular-nums">
                    {edgePopover.edge.request_count} reqs · {(edgePopover.edge.error_rate * 100).toFixed(1)}%
                    err · {Math.round(edgePopover.edge.p95_latency_ms)}ms p95
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs pt-1 border-t border-[var(--border)]">
                    <Link
                      to="/traces"
                      search={{
                        caller: edgePopover.edge.caller,
                        callee: edgePopover.edge.callee,
                      }}
                      className="text-[var(--brand)] hover:underline"
                    >
                      View Traces
                    </Link>
                    <Link
                      to="/logs"
                      search={{ service: edgePopover.edge.caller }}
                      className="text-[var(--brand)] hover:underline"
                    >
                      View Logs
                    </Link>
                    <Link
                      to="/logs"
                      search={{ service: edgePopover.edge.callee }}
                      className="text-[var(--brand)] hover:underline"
                    >
                      Callee Logs
                    </Link>
                  </div>
                </div>
              )}
              {scopedNames.length === 0 ? (
                <EmptyState
                  title="No services found"
                  description="No services found in the selected time range."
                />
              ) : (
                <div className="flex flex-col flex-1 gap-2 min-h-0">
                  {(!data || data.edges.length === 0) && (
                    <p className="text-xs text-[var(--muted)] shrink-0">
                      No observed call relationships yet — services shown as standalone nodes.
                    </p>
                  )}
                  <div className="flex-1 min-h-0">
                    <TopologyMap
                      edges={data?.edges ?? []}
                      allServices={scopedNames}
                      focusedService={focusedService}
                      serviceMetrics={serviceMetrics}
                      onNodeClick={(svc) => {
                        setEdgePopover(null);
                        setFocusedService((prev) => (prev === svc ? null : svc));
                      }}
                      onEdgeClick={(edge, x, y) => setEdgePopover({ edge, x, y })}
                      onBackgroundClick={() => setEdgePopover(null)}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </TablePanel>

        {focusedService && (
          <section aria-label="Focused service logs" className="min-w-0">
            <LogExplorer
              key={focusedService}
              initialService={focusedService}
              lockedService
              showHeader={false}
              showServiceColumn={false}
              showPromote={false}
              tableAriaLabel="Focused service logs"
            />
          </section>
        )}
      </div>
    </>
  );
}
