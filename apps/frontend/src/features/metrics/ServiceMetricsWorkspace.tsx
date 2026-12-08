import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MetricCatalogEntry } from "../../api/metrics";
import type { MetricViewConfig } from "../../api/savedViews";
import type { SaveStatus } from "../../components/shared/SignalExplorer";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { CopyableText } from "../../components/ui/copy-button";
import { DataFreshness } from "../../components/ui/data-freshness";
import { DlRow } from "../../components/ui/dl-row";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { PillFilter } from "../../components/ui/pill-filter";
import { Select, SelectOption } from "../../components/ui/select";
import { TablePanel } from "../../components/ui/table-panel";
import { TimeSeriesGraph, type TimeSeriesSeries } from "../../components/ui/time-series-graph";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { LIVE_VIEW_REFRESH_INTERVAL_MS } from "../../hooks/useLiveRefresh";
import { useReadonlyViewSubscription } from "../../hooks/useReadonlyViewSubscription";
import { useRuntime } from "../../hooks/useRuntime";
import { useTenantContext } from "../../hooks/useTenantContext";
import { deriveViewTimeRange, type ViewSubscriptionDefinition } from "../../runtime/viewSubscriptionProtocol";
import { QueryInput } from "../nlq/QueryInput";
import { deriveViewFiltersFromIr, type NlqIrLike } from "../nlq/queryFilters";
import { downloadCsv } from "../../utils/csv";
import { SavedViewsControl } from "../signals/components/SavedViewsControl";
import { createStarterWorkbenchState, encodeWorkbenchState } from "../workbench/workbenchState";
import {
  METRIC_SERIES_COLORS,
  type MetricAggregationMode,
  type SeriesStats,
  computeSeriesStats,
  formatMetricValue,
  resolveAggregation,
  transformMetricPoints,
} from "./metricTransform";

const METRICS_BASE_IR: NlqIrLike = {
  operation: "catalog",
  signals: ["metrics"],
  filters: [],
  time_range: { from: "now-1h", to: "now" },
};

const MAX_COMPARED_METRICS = 6;

type FilterState = {
  name: string;
  type: string;
  environment: string;
  service: string;
};

type SortColumn = "default" | "name" | "service" | "type" | "unit" | "environment" | "series";
type SortDirection = "asc" | "desc";

export function ServiceMetricsWorkspace({
  initialService = "",
  lockedService = false,
  showHeader = true,
}: {
  initialService?: string;
  lockedService?: boolean;
  showHeader?: boolean;
}) {
  const { fromMs, toMs, preset, setPreset, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { tenantId, environment: globalEnvironment } = useTenantContext();
  const runtime = useRuntime();
  const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const urlService = !initialService ? (urlParams?.get("service") ?? "") : "";
  const urlMetric = urlParams?.get("metric") ?? "";
  const [serviceName, setServiceName] = useState(initialService || urlService);
  const [nlqText, setNlqText] = useState("");
  const [filters, setFilters] = useState<FilterState>({
    name: urlMetric,
    type: "all",
    environment: "all",
    service: "all",
  });
  const [selectedMetricId, setSelectedMetricId] = useState<string | null>(null);
  const [pinnedMetricIds, setPinnedMetricIds] = useState<string[]>([]);
  const [aggregation, setAggregation] = useState<MetricAggregationMode>("auto");
  const [showOverlays, setShowOverlays] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [sortColumn, setSortColumn] = useState<SortColumn>("default");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [savedDashboardId, setSavedDashboardId] = useState<string | null>(null);
  const hasAutoSelectedRef = useRef(false);
  const queryClient = useQueryClient();

  const hasAppliedUrlRangeRef = useRef(false);

  useEffect(() => {
    if (hasAppliedUrlRangeRef.current || typeof window === "undefined") return;
    hasAppliedUrlRangeRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const fromParam = Number(params.get("from"));
    const toParam = Number(params.get("to"));
    if (Number.isFinite(fromParam) && Number.isFinite(toParam) && toParam > fromParam) {
      setCustomRange(fromParam, toParam);
    }
  }, [setCustomRange]);

  useEffect(() => {
    setServiceName(initialService || urlService);
  }, [initialService, urlService]);

  const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["service", tenantId, serviceName, "metrics"],
    queryFn: () => runtime.metrics.list(tenantId, { service: serviceName || undefined }),
    enabled: true,
  });

  const viewTimeRange = useMemo(() => deriveViewTimeRange({ preset, fromMs, toMs }), [preset, fromMs, toMs]);
  const watermarkQueryKey = useMemo(
    () => ["telemetry-watermark", "metrics", tenantId, serviceName || "all"] as const,
    [tenantId, serviceName],
  );
  const subscriptionViews = useMemo<readonly ViewSubscriptionDefinition[]>(
    () => [
      {
        viewId: "metrics-watermark",
        query: {
          kind: "telemetry-watermark",
          signal: "metrics",
          ...(serviceName ? { service: serviceName } : {}),
        },
        timeRange: viewTimeRange,
        queryKey: watermarkQueryKey,
        applyData: (current, pushed) => {
          const prevWm =
            typeof (current as { watermark_unix_nano?: unknown } | undefined)?.watermark_unix_nano ===
            "number"
              ? (current as { watermark_unix_nano: number }).watermark_unix_nano
              : 0;
          const nextWm =
            typeof (pushed as { watermark_unix_nano?: unknown } | undefined)?.watermark_unix_nano === "number"
              ? (pushed as { watermark_unix_nano: number }).watermark_unix_nano
              : 0;
          if (nextWm > prevWm) {
            void queryClient.invalidateQueries({
              queryKey: ["service", tenantId, serviceName, "metrics"],
            });
            void queryClient.invalidateQueries({
              queryKey: ["metric-group-points", tenantId],
            });
          }
          return pushed;
        },
      },
    ],
    [serviceName, viewTimeRange, watermarkQueryKey, queryClient, tenantId],
  );
  const subscription = useReadonlyViewSubscription({
    tenantId,
    views: subscriptionViews,
  });

  const metrics = data?.metrics ?? [];
  const effectiveEnvironment =
    filters.environment !== "all" ? filters.environment : (globalEnvironment ?? "all");

  const baseMetrics = useMemo(() => {
    const query = filters.name.trim().toLowerCase();
    return metrics.filter((item) => {
      const environment = item.environment || "default";
      const matchesText =
        !query ||
        item.metric_name.toLowerCase().includes(query) ||
        item.description.toLowerCase().includes(query) ||
        item.service_name.toLowerCase().includes(query);
      const matchesEnvironment = effectiveEnvironment === "all" || environment === effectiveEnvironment;
      const matchesService =
        lockedService || filters.service === "all" || item.service_name === filters.service;
      return matchesText && matchesEnvironment && matchesService;
    });
  }, [metrics, filters.name, filters.service, effectiveEnvironment, lockedService]);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = { all: baseMetrics.length };
    for (const m of baseMetrics) {
      counts[m.metric_type] = (counts[m.metric_type] || 0) + 1;
    }
    return counts;
  }, [baseMetrics]);

  const filteredMetrics = useMemo(
    () => (filters.type === "all" ? baseMetrics : baseMetrics.filter((m) => m.metric_type === filters.type)),
    [baseMetrics, filters.type],
  );

  const sortedMetrics = useMemo(() => {
    if (sortColumn === "default") return filteredMetrics;
    const copy = [...filteredMetrics];
    const factor = sortDirection === "asc" ? 1 : -1;
    copy.sort((a, b) => {
      switch (sortColumn) {
        case "name":
          return a.metric_name.localeCompare(b.metric_name) * factor;
        case "service":
          return a.service_name.localeCompare(b.service_name) * factor;
        case "type":
          return a.metric_type.localeCompare(b.metric_type) * factor;
        case "unit":
          return (a.unit || "").localeCompare(b.unit || "") * factor;
        case "environment":
          return (a.environment || "default").localeCompare(b.environment || "default") * factor;
        case "series":
          return (a.series_count - b.series_count) * factor;
        default:
          return 0;
      }
    });
    return copy;
  }, [filteredMetrics, sortColumn, sortDirection]);

  const metricTypes = useMemo(() => uniqueValues(metrics.map((item) => item.metric_type)), [metrics]);
  const services = useMemo(() => uniqueValues(metrics.map((item) => item.service_name)), [metrics]);
  const environments = useMemo(
    () => uniqueValues(metrics.map((item) => item.environment || "default")),
    [metrics],
  );
  const backingSeriesCount = useMemo(
    () => metrics.reduce((total, item) => total + item.series_count, 0),
    [metrics],
  );

  const selectedMetric = useMemo(
    () => metrics.find((metric) => metricIdentity(metric) === selectedMetricId) ?? null,
    [metrics, selectedMetricId],
  );

  useEffect(() => {
    const pool = filteredMetrics.length > 0 ? filteredMetrics : metrics;
    if (pool.length === 0) return;
    const currentVisible =
      selectedMetricId !== null && pool.some((m) => metricIdentity(m) === selectedMetricId);
    if (!currentVisible && (!hasAutoSelectedRef.current || selectedMetricId !== null)) {
      hasAutoSelectedRef.current = true;
      setSelectedMetricId(metricIdentity(pool[0]));
    }
  }, [filteredMetrics, metrics, selectedMetricId]);

  const activeMetrics = useMemo(() => {
    const list: MetricCatalogEntry[] = [];
    if (selectedMetric) list.push(selectedMetric);
    const primaryId = selectedMetric ? metricIdentity(selectedMetric) : null;
    for (const id of pinnedMetricIds) {
      if (id === primaryId) continue;
      const found = metrics.find((m) => metricIdentity(m) === id);
      if (found) list.push(found);
    }
    return list.slice(0, MAX_COMPARED_METRICS);
  }, [selectedMetric, pinnedMetricIds, metrics]);

  const pointQueries = useQueries({
    queries: activeMetrics.map((metric) => {
      const id = metricIdentity(metric);
      const windowKey = preset !== null ? `preset:${preset}` : `${fromMs}:${toMs}`;
      return {
        queryKey: ["metric-group-points", tenantId, id, windowKey] as const,
        queryFn: () => runtime.metrics.points(tenantId, metric, { fromMs, toMs }),
        refetchInterval:
          preset !== null && subscription.status !== "live" ? LIVE_VIEW_REFRESH_INTERVAL_MS : false,
        refetchIntervalInBackground: false,
      };
    }),
  });

  const overlayService = selectedMetric?.service_name || serviceName;
  const overlaysEnabled = showOverlays && Boolean(overlayService);
  const { data: deploymentData } = useQuery({
    queryKey: ["metric-overlays", "deployments", tenantId, overlayService, fromMs, toMs],
    queryFn: () =>
      runtime.deployments.list(tenantId, {
        service_name: overlayService,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 20,
      }),
    enabled: overlaysEnabled && typeof runtime.deployments?.list === "function",
    placeholderData: keepPreviousData,
  });
  const { data: changeEventData } = useQuery({
    queryKey: ["metric-overlays", "change-events", tenantId, overlayService, fromMs, toMs],
    queryFn: () =>
      runtime.changeEvents.list(tenantId, {
        service_name: overlayService,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 20,
      }),
    enabled: overlaysEnabled && typeof runtime.changeEvents?.list === "function",
    placeholderData: keepPreviousData,
  });

  const transformedEntries = useMemo(
    () =>
      activeMetrics.map((metric, idx) => {
        const q = pointQueries[idx];
        const rawPoints = q?.data?.points ?? [];
        const transformed = transformMetricPoints(rawPoints, metric, fromMs, toMs, aggregation);
        const stats = computeSeriesStats(transformed.seriesPoints);
        const color = METRIC_SERIES_COLORS[idx % METRIC_SERIES_COLORS.length];
        return {
          metric,
          id: metricIdentity(metric),
          color,
          isLoading: Boolean(q?.isLoading),
          isError: Boolean(q?.isError),
          transformed,
          stats,
        };
      }),
    [activeMetrics, pointQueries, fromMs, toMs, aggregation],
  );

  const primaryEntry = transformedEntries[0] ?? null;

  const hasActiveFilter = Boolean(
    (!lockedService && serviceName) ||
      nlqText ||
      filters.name ||
      filters.type !== "all" ||
      filters.environment !== "all" ||
      filters.service !== "all",
  );

  function handleClearFilters() {
    if (!lockedService) setServiceName("");
    setNlqText("");
    setFilters({ name: "", type: "all", environment: "all", service: "all" });
  }

  function handleSort(column: Exclude<SortColumn, "default">) {
    if (sortColumn === column) {
      setSortDirection((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortColumn(column);
      setSortDirection(column === "series" ? "desc" : "asc");
    }
  }

  function handleTogglePin(id: string) {
    if (id === selectedMetricId) return;
    setPinnedMetricIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length + (selectedMetricId ? 1 : 0) >= MAX_COMPARED_METRICS) {
        return prev;
      }
      return [...prev, id];
    });
  }

  function handleSelectMetric(id: string) {
    setSelectedMetricId(id);
    setPinnedMetricIds((prev) => prev.filter((item) => item !== id));
    setInspectorOpen(true);
  }

  function handleFitToData(bounds: { minMs: number; maxMs: number }) {
    const span = Math.max(60_000, bounds.maxMs - bounds.minMs);
    const pad = Math.round(span * 0.05);
    setCustomRange(Math.floor(bounds.minMs - pad), Math.ceil(bounds.maxMs + pad));
  }

  const handlePromote = async () => {
    setSaveStatus("saving");
    setSavedDashboardId(null);
    const title = selectedMetric
      ? `${selectedMetric.metric_name}${selectedMetric.service_name ? ` (${selectedMetric.service_name})` : ""}`
      : serviceName
        ? `Metrics for ${serviceName}`
        : "Global Metrics";
    try {
      const created = await runtime.dashboards.create(tenantId, {
        name: title,
        panels: [
          {
            title,
            query_kind: "metrics",
            service: selectedMetric?.service_name || serviceName || undefined,
            preset: preset ?? null,
            filters: {
              ...filters,
              ...(selectedMetric ? { metric_name: selectedMetric.metric_name } : {}),
              aggregation,
            },
          },
        ],
      });
      setSavedDashboardId(created?.dashboard_id ?? null);
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    }
  };

  const serializedFilters = useMemo(() => {
    const out: Array<{ field: string; op: string; value: string }> = [];
    if (filters.name) out.push({ field: "metric_name", op: "contains", value: filters.name });
    if (filters.type !== "all") out.push({ field: "metric_type", op: "=", value: filters.type });
    if (filters.environment !== "all")
      out.push({ field: "environment", op: "=", value: filters.environment });
    if (filters.service !== "all") out.push({ field: "service_name", op: "=", value: filters.service });
    return out;
  }, [filters]);

  const currentViewConfig: MetricViewConfig = {
    service: serviceName,
    selected_metric: selectedMetricId,
    pinned_metrics: pinnedMetricIds,
    aggregation,
    ...(serializedFilters.length > 0 ? { filters: serializedFilters } : {}),
    time_range:
      preset != null ? { mode: "preset", preset } : { mode: "absolute", from_ms: fromMs, to_ms: toMs },
  };

  const handleLoadView = (config: MetricViewConfig) => {
    if (!lockedService) {
      setServiceName(config.service || "");
    }
    setSelectedMetricId(config.selected_metric);
    setPinnedMetricIds(Array.isArray(config.pinned_metrics) ? config.pinned_metrics : []);
    if (Array.isArray(config.filters)) {
      const nextFilters: FilterState = { name: "", type: "all", environment: "all", service: "all" };
      for (const f of config.filters) {
        if (f.field === "metric_name") nextFilters.name = f.value;
        else if (f.field === "metric_type") nextFilters.type = f.value;
        else if (f.field === "environment") nextFilters.environment = f.value;
        else if (f.field === "service_name") nextFilters.service = f.value;
      }
      setFilters(nextFilters);
    } else {
      setFilters({ name: "", type: "all", environment: "all", service: "all" });
    }
    if (
      config.aggregation === "auto" ||
      config.aggregation === "raw" ||
      config.aggregation === "rate" ||
      config.aggregation === "avg" ||
      config.aggregation === "sum" ||
      config.aggregation === "min" ||
      config.aggregation === "max"
    ) {
      setAggregation(config.aggregation);
    }
    if (config.time_range.mode === "preset") {
      if (config.time_range.preset) {
        setPreset(config.time_range.preset as Parameters<typeof setPreset>[0]);
      } else {
        clearCustomRange();
      }
    } else {
      setCustomRange(config.time_range.from_ms, config.time_range.to_ms);
    }
  };

  if (isLoading) return <LoadingState>Loading service metrics…</LoadingState>;
  if (error) {
    return (
      <ErrorState title="Failed to load metrics" description={String(error)} onRetry={() => void refetch()} />
    );
  }

  const autoAggLabel = selectedMetric
    ? resolveAggregation("auto", selectedMetric, primaryEntry?.transformed.inWindowCount ?? 2)
    : "raw";

  return (
    <div className="flex flex-col h-full min-h-0 gap-3">
      {showHeader ? (
        <div className="shrink-0 page-header">
          <div className="flex flex-wrap items-baseline gap-3">
            <div>
              <div className="text-xs font-bold uppercase text-[var(--muted)]">Explorer</div>
              <h1>Metrics</h1>
            </div>
            {metrics.length > 0 && (
              <section
                aria-label="Service metrics summary"
                className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]"
              >
                <span className="font-semibold text-[var(--text)]">
                  {metrics.length} {plural(metrics.length, "metric")}
                </span>
                <span>·</span>
                <span>
                  {backingSeriesCount.toLocaleString()} {plural(backingSeriesCount, "series", "series")}
                </span>
                <span>·</span>
                <span>
                  {metricTypes.length} {plural(metricTypes.length, "type")}
                </span>
                <span>·</span>
                <span>
                  {environments.length} {plural(environments.length, "env")}
                </span>
              </section>
            )}
          </div>
          <DataFreshness
            dataUpdatedAt={Math.max(dataUpdatedAt, subscription.lastUpdatedAt ?? 0)}
            viewMode={subscription.status === "paused" ? "historical" : "live"}
            subscriptionStatus={subscription.status}
          />
        </div>
      ) : (
        metrics.length > 0 && (
          <section
            aria-label="Service metrics summary"
            className="shrink-0 flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]"
          >
            <span className="font-semibold text-[var(--text)]">
              {metrics.length} {plural(metrics.length, "metric")}
            </span>
            <span>·</span>
            <span>
              {backingSeriesCount.toLocaleString()} {plural(backingSeriesCount, "series", "series")}
            </span>
            <span>·</span>
            <span>
              {metricTypes.length} {plural(metricTypes.length, "type")}
            </span>
            <span>·</span>
            <span>
              {environments.length} {plural(environments.length, "env")}
            </span>
          </section>
        )
      )}

      <div className="toolbar-row shrink-0">
        <div className="min-w-[260px] flex-1">
          <QueryInput
            baseIr={METRICS_BASE_IR}
            serviceName={serviceName}
            value={nlqText}
            placeholder='Filter metric series, e.g. "histogram latency metrics in prod"'
            onSubmit={(rawText) => {
              setNlqText(rawText);
              if (!rawText) {
                setFilters({ name: "", type: "all", environment: "all", service: "all" });
                if (!lockedService) setServiceName("");
              }
            }}
            onIr={(ir) => {
              const next = deriveViewFiltersFromIr(ir, "metrics");
              setFilters((prev) => ({
                ...prev,
                name: next.metricName ?? "",
                type: next.metricType ?? "all",
                environment: next.environment ?? "all",
              }));
              if (next.service && !lockedService) {
                setServiceName(next.service);
              }
            }}
          />
        </div>
        {hasActiveFilter && (
          <Button variant="secondary" onClick={handleClearFilters}>
            Clear filters
          </Button>
        )}
        <SavedViewsControl<MetricViewConfig>
          tenantId={tenantId}
          signalKind="metrics"
          currentConfig={currentViewConfig}
          onLoad={handleLoadView}
        />
        <Button variant="secondary" onClick={handlePromote} disabled={saveStatus === "saving"}>
          Promote to dashboard
        </Button>
        {saveStatus === "saved" && (
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--good)]">
            Saved to dashboard
            {savedDashboardId && (
              <Link
                to="/dashboards/$dashboardId"
                params={{ dashboardId: savedDashboardId }}
                className="text-[var(--brand)] underline"
              >
                Open
              </Link>
            )}
          </span>
        )}
        {saveStatus === "error" && (
          <span className="text-xs font-semibold text-[var(--bad)]">Dashboard save failed</span>
        )}
      </div>

      <MetricChartSection
        selectedMetric={selectedMetric}
        entries={transformedEntries}
        primaryEntry={primaryEntry}
        aggregation={aggregation}
        autoAggLabel={autoAggLabel}
        onAggregationChange={setAggregation}
        showOverlays={showOverlays}
        onToggleOverlays={() => setShowOverlays((v) => !v)}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onUnpin={(id) => setPinnedMetricIds((prev) => prev.filter((item) => item !== id))}
        onClearPins={() => setPinnedMetricIds([])}
        deploymentMarkers={overlaysEnabled ? (deploymentData?.items ?? []) : []}
        changeEvents={overlaysEnabled ? (changeEventData?.items ?? []) : []}
        fromMs={fromMs}
        toMs={toMs}
        onRangeSelect={setCustomRange}
        isZoomed={preset === null}
        onResetZoom={clearCustomRange}
        onFitToData={handleFitToData}
      />

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <div className="min-w-[200px] flex-1">
          <Input
            type="search"
            value={filters.name}
            onChange={(e) => setFilters((f) => ({ ...f, name: e.target.value }))}
            placeholder="Search name, description, or service…"
            aria-label="Search metric names"
          />
        </div>
        <PillFilter
          pills={["all", ...metricTypes].map((type) => ({
            key: type,
            label: type === "all" ? "All types" : type,
            count: typeCounts[type] ?? 0,
          }))}
          activeKey={filters.type}
          onSelect={(key) => setFilters((f) => ({ ...f, type: key }))}
          ariaLabel="Filter by metric type"
        />
        {!lockedService && services.length > 0 && (
          <div className="w-[150px]">
            <Select
              aria-label="Filter by service"
              value={filters.service}
              onChange={(e) => setFilters((f) => ({ ...f, service: e.target.value }))}
            >
              <SelectOption value="all">All services</SelectOption>
              {services.map((svc) => (
                <SelectOption key={svc} value={svc}>
                  {svc}
                </SelectOption>
              ))}
            </Select>
          </div>
        )}
        {(environments.length > 1 || filters.environment !== "all") && (
          <div className="w-[140px]">
            <Select
              aria-label="Filter by environment"
              value={filters.environment}
              onChange={(e) => setFilters((f) => ({ ...f, environment: e.target.value }))}
            >
              <SelectOption value="all">All envs</SelectOption>
              {environments.map((env) => (
                <SelectOption key={env} value={env}>
                  {env}
                </SelectOption>
              ))}
            </Select>
          </div>
        )}
        <span className="text-xs text-[var(--muted)] tabular-nums">
          Showing {sortedMetrics.length} of {metrics.length}
        </span>
      </div>

      <div className="flex flex-1 min-h-0 gap-3 overflow-hidden max-[900px]:flex-col">
        <MetricCatalogTable
          metrics={sortedMetrics}
          selectedSeriesId={selectedMetricId}
          pinnedIds={pinnedMetricIds}
          onSelect={handleSelectMetric}
          onTogglePin={handleTogglePin}
          sortColumn={sortColumn}
          sortDirection={sortDirection}
          onSort={handleSort}
          lockedService={lockedService}
          filters={filters}
          serviceName={serviceName}
        />
        {inspectorOpen && selectedMetric && (
          <div className="w-[300px] shrink-0 min-h-0 overflow-y-auto max-[900px]:w-full">
            <MetricDetailSidebar
              metric={selectedMetric}
              stats={primaryEntry?.stats ?? null}
              effectiveUnit={primaryEntry?.transformed.effectiveUnit}
              onClose={() => setInspectorOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}

interface TransformedEntry {
  metric: MetricCatalogEntry;
  id: string;
  color: string;
  isLoading: boolean;
  isError: boolean;
  transformed: ReturnType<typeof transformMetricPoints>;
  stats: SeriesStats;
}

function MetricChartSection({
  selectedMetric,
  entries,
  primaryEntry,
  aggregation,
  autoAggLabel,
  onAggregationChange,
  showOverlays,
  onToggleOverlays,
  inspectorOpen,
  onToggleInspector,
  onUnpin,
  onClearPins,
  deploymentMarkers,
  changeEvents,
  fromMs,
  toMs,
  onRangeSelect,
  isZoomed,
  onResetZoom,
  onFitToData,
}: {
  selectedMetric: MetricCatalogEntry | null;
  entries: TransformedEntry[];
  primaryEntry: TransformedEntry | null;
  aggregation: MetricAggregationMode;
  autoAggLabel: string;
  onAggregationChange: (mode: MetricAggregationMode) => void;
  showOverlays: boolean;
  onToggleOverlays: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onUnpin: (id: string) => void;
  onClearPins: () => void;
  deploymentMarkers: NonNullable<React.ComponentProps<typeof TimeSeriesGraph>["deploymentMarkers"]>;
  changeEvents: NonNullable<React.ComponentProps<typeof TimeSeriesGraph>["changeEvents"]>;
  fromMs: number;
  toMs: number;
  onRangeSelect: (fromMs: number, toMs: number) => void;
  isZoomed: boolean;
  onResetZoom: () => void;
  onFitToData: (bounds: { minMs: number; maxMs: number }) => void;
}) {
  if (!selectedMetric) {
    return (
      <div className="shrink-0 h-[210px]">
        <EmptyState
          compact
          className="h-full"
          title="No metric selected"
          description="Select a metric below to visualize data."
        />
      </div>
    );
  }

  const primaryLoading = primaryEntry?.isLoading ?? false;
  const primaryError = primaryEntry?.isError ?? false;
  const anyPointsInWindow = entries.some((e) => e.transformed.seriesPoints.length > 0);
  const totalPointsAcrossActive = entries.reduce((sum, e) => sum + e.transformed.totalPointCount, 0);
  const pinnedEntries = entries.slice(1);

  const uniqueUnits = new Set(entries.map((e) => e.transformed.effectiveUnit ?? ""));
  const sharedYAxis = entries.length <= 1 || uniqueUnits.size === 1;

  const dataBounds = primaryEntry?.transformed.dataBoundsMs;

  const seriesData: TimeSeriesSeries[] = entries.map((entry) => ({
    key: entry.id,
    label:
      entries.length > 1
        ? `${entry.metric.metric_name} (${entry.metric.service_name})`
        : entry.metric.metric_name,
    color: entry.color,
    aggregation: entry.transformed.resolvedAggregation,
    unit: entry.transformed.effectiveUnit,
    points: entry.transformed.seriesPoints,
    formatY: (v) => formatMetricValue(v, entry.transformed.effectiveUnit),
  }));

  return (
    <section className="shrink-0 flex flex-col gap-2 border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span
            className="inline-block h-2.5 w-2.5 shrink-0"
            style={{ background: entries[0]?.color ?? "var(--brand)" }}
            aria-hidden="true"
          />
          <span className="font-mono text-xs font-bold text-[var(--text-strong)] truncate">
            {selectedMetric.service_name
              ? `${selectedMetric.metric_name} · ${selectedMetric.service_name}`
              : selectedMetric.metric_name}
          </span>
          {pinnedEntries.map((entry) => (
            <span
              key={entry.id}
              className="inline-flex items-center gap-1.5 border border-[var(--border)] bg-[var(--surface-inset)] px-2 py-0.5 text-xs"
            >
              <span
                className="inline-block h-2 w-2 shrink-0"
                style={{ background: entry.color }}
                aria-hidden="true"
              />
              <span className="font-mono text-[var(--text)]">{entry.metric.metric_name}</span>
              <button
                type="button"
                aria-label={`Remove ${entry.metric.metric_name} from comparison`}
                className="cursor-pointer text-[var(--muted)] hover:text-[var(--text)]"
                onClick={() => onUnpin(entry.id)}
              >
                ×
              </button>
            </span>
          ))}
          {pinnedEntries.length > 0 && (
            <button
              type="button"
              className="cursor-pointer text-xs text-[var(--muted)] underline hover:text-[var(--text)]"
              onClick={onClearPins}
            >
              Clear compare
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5 text-[var(--muted)]">
            <span>Aggregation</span>
            <select
              aria-label="Metric aggregation"
              className="context-pill themed-select"
              value={aggregation}
              onChange={(e) => onAggregationChange(e.target.value as MetricAggregationMode)}
            >
              <option value="auto">{`auto (${autoAggLabel})`}</option>
              <option value="raw">raw</option>
              <option value="rate">rate</option>
              <option value="avg">avg</option>
              <option value="sum">sum</option>
              <option value="min">min</option>
              <option value="max">max</option>
            </select>
          </label>
          <Button
            variant={showOverlays ? "primary" : "secondary"}
            className="min-h-7 px-2 text-xs"
            aria-pressed={showOverlays}
            onClick={onToggleOverlays}
          >
            Changes
          </Button>
          <Button
            variant="secondary"
            className="min-h-7 px-2 text-xs"
            onClick={() => {
              const rows: string[][] = [];
              for (const entry of entries) {
                for (const pt of entry.transformed.seriesPoints) {
                  rows.push([
                    entry.metric.metric_name,
                    entry.metric.service_name,
                    new Date(pt.timestampMs).toISOString(),
                    String(pt.value ?? ""),
                    entry.transformed.effectiveUnit ?? "",
                  ]);
                }
              }
              downloadCsv("metrics.csv", ["metric", "service", "timestamp", "value", "unit"], rows);
            }}
            disabled={!anyPointsInWindow}
          >
            Export CSV
          </Button>
          <Button
            variant={inspectorOpen ? "primary" : "secondary"}
            className="min-h-7 px-2 text-xs"
            aria-expanded={inspectorOpen}
            onClick={onToggleInspector}
          >
            Details
          </Button>
        </div>
      </div>

      {!primaryError && pinnedEntries.some((e) => e.isError) && (
        <div
          role="alert"
          className="rounded border border-[var(--bad)] bg-[var(--bad-bg,transparent)] px-3 py-1.5 text-xs text-[var(--bad)]"
        >
          Failed to load comparison metric(s):{" "}
          {pinnedEntries
            .filter((e) => e.isError)
            .map((e) => e.metric.metric_name)
            .join(", ")}
        </div>
      )}

      {primaryLoading ? (
        <LoadingState variant="skeleton" className="h-[244px]" />
      ) : primaryError ? (
        <ErrorState
          className="h-[244px] min-h-0"
          title="Failed to load metric data"
          description="Something went wrong while loading data points for this metric."
        />
      ) : totalPointsAcrossActive === 0 ? (
        <EmptyState
          compact
          className="h-[244px]"
          title="No data points"
          description="This metric has no data points in the selected time range."
        />
      ) : !anyPointsInWindow ? (
        <EmptyState
          compact
          className="h-[244px]"
          title="No data points in this time range"
          description={`${totalPointsAcrossActive} ${plural(totalPointsAcrossActive, "point")} exist outside the selected window.`}
          actions={
            dataBounds ? (
              <Button variant="secondary" onClick={() => onFitToData(dataBounds)}>
                Fit range to data
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <TimeSeriesGraph
            series={seriesData}
            sharedYAxis={sharedYAxis}
            deploymentMarkers={deploymentMarkers}
            changeEvents={changeEvents}
            rangeStartMs={fromMs}
            rangeEndMs={toMs}
            height={220}
            onRangeSelect={onRangeSelect}
            isZoomed={isZoomed}
            onResetZoom={onResetZoom}
            ariaLabel={`Graph for ${selectedMetric.metric_name}`}
          />
          {primaryEntry && entries.length === 1 && (
            <SeriesStatsBar stats={primaryEntry.stats} unit={primaryEntry.transformed.effectiveUnit} />
          )}
          {entries.length > 1 && <MultiSeriesStatsBar entries={entries} />}
        </>
      )}
    </section>
  );
}

function SeriesStatsBar({ stats, unit }: { stats: SeriesStats; unit?: string }) {
  const format = (v: number | null) => (v === null ? "—" : formatMetricValue(v, unit));
  return (
    <section
      className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-[var(--border)] pt-2 text-xs text-[var(--muted)]"
      aria-label="Series statistics"
    >
      <span>
        Latest <strong className="font-mono text-[var(--text-strong)]">{format(stats.latest)}</strong>
      </span>
      <span>
        Avg <strong className="font-mono text-[var(--text-strong)]">{format(stats.avg)}</strong>
      </span>
      <span>
        Min <strong className="font-mono text-[var(--text-strong)]">{format(stats.min)}</strong>
      </span>
      <span>
        Max <strong className="font-mono text-[var(--text-strong)]">{format(stats.max)}</strong>
      </span>
      {stats.deltaPct !== null && (
        <span>
          Trend{" "}
          <strong className="font-mono text-[var(--text-strong)]">
            {stats.deltaPct >= 0 ? "+" : ""}
            {stats.deltaPct.toFixed(1)}%
          </strong>
        </span>
      )}
      <span className="ml-auto tabular-nums">
        {stats.count} {plural(stats.count, "sample")}
      </span>
    </section>
  );
}

function MultiSeriesStatsBar({ entries }: { entries: TransformedEntry[] }) {
  return (
    <section
      className="grid gap-1 border-t border-[var(--border)] pt-2 text-xs text-[var(--muted)]"
      aria-label="Compared series statistics"
    >
      {entries.map((entry) => {
        const format = (v: number | null) =>
          v === null ? "—" : formatMetricValue(v, entry.transformed.effectiveUnit);
        return (
          <div key={entry.id} className="flex flex-wrap items-center gap-x-4 gap-y-0.5">
            <span className="inline-flex items-center gap-1.5 font-mono text-[var(--text-strong)]">
              <span className="inline-block h-2 w-2 shrink-0" style={{ background: entry.color }} />
              {entry.metric.metric_name}
            </span>
            <span>
              Latest <strong className="font-mono text-[var(--text)]">{format(entry.stats.latest)}</strong>
            </span>
            <span>
              Avg <strong className="font-mono text-[var(--text)]">{format(entry.stats.avg)}</strong>
            </span>
            <span>
              Min <strong className="font-mono text-[var(--text)]">{format(entry.stats.min)}</strong>
            </span>
            <span>
              Max <strong className="font-mono text-[var(--text)]">{format(entry.stats.max)}</strong>
            </span>
          </div>
        );
      })}
    </section>
  );
}

function MetricCatalogTable({
  metrics,
  selectedSeriesId,
  pinnedIds,
  onSelect,
  onTogglePin,
  sortColumn,
  sortDirection,
  onSort,
  lockedService,
  filters,
  serviceName,
}: {
  metrics: MetricCatalogEntry[];
  selectedSeriesId: string | null;
  pinnedIds: string[];
  onSelect: (seriesId: string) => void;
  onTogglePin: (seriesId: string) => void;
  sortColumn: SortColumn;
  sortDirection: SortDirection;
  onSort: (column: Exclude<SortColumn, "default">) => void;
  lockedService: boolean;
  filters: FilterState;
  serviceName: string;
}) {
  function ariaSort(col: Exclude<SortColumn, "default">): "ascending" | "descending" | "none" {
    if (sortColumn !== col) return "none";
    return sortDirection === "asc" ? "ascending" : "descending";
  }

  function sortIndicator(col: Exclude<SortColumn, "default">): string {
    if (sortColumn !== col) return "";
    return sortDirection === "asc" ? " ↑" : " ↓";
  }

  return (
    <TablePanel className="flex-1 min-h-[200px] min-w-0 flex flex-col">
      <div className="flex-1 overflow-y-auto min-h-0">
        {metrics.length > 0 ? (
          <table aria-label="Service metrics">
            <thead className="sticky top-0 z-10 bg-[var(--surface)]">
              <tr>
                <th className="w-10">Compare</th>
                <th aria-sort={ariaSort("name")}>
                  <button
                    type="button"
                    aria-label="Sort by Metric"
                    className="sortable text-left font-inherit text-inherit uppercase"
                    onClick={() => onSort("name")}
                  >
                    Metric{sortIndicator("name")}
                  </button>
                </th>
                {!lockedService && (
                  <th aria-sort={ariaSort("service")}>
                    <button
                      type="button"
                      aria-label="Sort by Service"
                      className="sortable text-left font-inherit text-inherit uppercase"
                      onClick={() => onSort("service")}
                    >
                      Service{sortIndicator("service")}
                    </button>
                  </th>
                )}
                <th aria-sort={ariaSort("type")}>
                  <button
                    type="button"
                    aria-label="Sort by Type"
                    className="sortable text-left font-inherit text-inherit uppercase"
                    onClick={() => onSort("type")}
                  >
                    Type{sortIndicator("type")}
                  </button>
                </th>
                <th aria-sort={ariaSort("unit")}>
                  <button
                    type="button"
                    aria-label="Sort by Unit"
                    className="sortable text-left font-inherit text-inherit uppercase"
                    onClick={() => onSort("unit")}
                  >
                    Unit{sortIndicator("unit")}
                  </button>
                </th>
                <th aria-sort={ariaSort("environment")}>
                  <button
                    type="button"
                    aria-label="Sort by Environment"
                    className="sortable text-left font-inherit text-inherit uppercase"
                    onClick={() => onSort("environment")}
                  >
                    Environment{sortIndicator("environment")}
                  </button>
                </th>
                <th aria-sort={ariaSort("series")}>
                  <button
                    type="button"
                    aria-label="Sort by Series"
                    className="sortable text-left font-inherit text-inherit uppercase"
                    onClick={() => onSort("series")}
                  >
                    Series{sortIndicator("series")}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {metrics.map((item) => {
                const id = metricIdentity(item);
                const isSelected = selectedSeriesId === id;
                const isPinned = pinnedIds.includes(id);
                return (
                  <tr
                    key={id}
                    aria-label={`Select ${item.metric_name}`}
                    aria-selected={isSelected}
                    className={isSelected ? "selected" : "hoverable"}
                    onClick={() => onSelect(id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect(id);
                      }
                    }}
                    tabIndex={0}
                    style={{ cursor: "pointer" }}
                  >
                    <td>
                      <button
                        type="button"
                        aria-label={isPinned ? `Unpin ${item.metric_name}` : `Compare ${item.metric_name}`}
                        aria-pressed={isPinned}
                        disabled={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          onTogglePin(id);
                        }}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center border border-[var(--border)] bg-[var(--surface)] text-xs font-bold text-[var(--text)] hover:border-[var(--brand)] disabled:cursor-default disabled:opacity-40"
                        title={
                          isSelected
                            ? "Active primary metric"
                            : isPinned
                              ? "Remove from comparison"
                              : "Overlay on chart"
                        }
                      >
                        {isSelected ? "•" : isPinned ? "✓" : "+"}
                      </button>
                    </td>
                    <td>
                      <div className="font-semibold text-[var(--text-strong)]">
                        <CopyableText value={item.metric_name} label="Copy metric name" mono />
                      </div>
                      {item.description && (
                        <div className="truncate max-w-[420px] text-xs text-[var(--muted)]">
                          {item.description}
                        </div>
                      )}
                    </td>
                    {!lockedService && (
                      <td>
                        <CopyableText value={item.service_name} label="Copy service name" />
                      </td>
                    )}
                    <td>
                      <Badge tone={metricTypeTone(item.metric_type)}>{item.metric_type}</Badge>
                    </td>
                    <td>{item.unit || "none"}</td>
                    <td>{item.environment || "default"}</td>
                    <td className="tabular-nums">
                      {`${item.series_count} ${plural(item.series_count, "series", "series")}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState
            title="No metrics found"
            description={
              filters.name ||
              filters.type !== "all" ||
              filters.environment !== "all" ||
              filters.service !== "all"
                ? "No metrics match the current filters. Try clearing the search or selecting a different type."
                : serviceName
                  ? `No metrics for service ${serviceName}.`
                  : "No metrics available."
            }
          />
        )}
      </div>
    </TablePanel>
  );
}

function MetricDetailSidebar({
  metric,
  stats,
  effectiveUnit,
  onClose,
}: {
  metric: MetricCatalogEntry;
  stats: SeriesStats | null;
  effectiveUnit?: string;
  onClose: () => void;
}) {
  const workbenchState = useMemo(() => {
    const starter = createStarterWorkbenchState();
    const blocks = starter.blocks.map((block) =>
      block.signal === "metrics"
        ? {
            ...block,
            draft: metric.service_name
              ? `metric_name = ${metric.metric_name} and service_name = ${metric.service_name}`
              : `metric_name = ${metric.metric_name}`,
          }
        : block,
    );
    return encodeWorkbenchState({ ...starter, activeBlockId: "metrics", blocks });
  }, [metric.metric_name, metric.service_name]);

  const formatStat = (v: number | null | undefined) =>
    v == null ? "—" : formatMetricValue(v, effectiveUnit);

  return (
    <aside
      aria-label="Selected metric details"
      className="w-full border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col gap-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Selected Metric</div>
          <h2 className="m-0 break-all text-sm font-bold text-[var(--text-strong)]">
            <CopyableText value={metric.metric_name} label="Copy metric name" mono />
          </h2>
        </div>
        <Button variant="secondary" className="min-h-8 px-2 text-xs shrink-0" onClick={onClose}>
          Close
        </Button>
      </div>

      {metric.description && <p className="m-0 text-xs text-[var(--muted)]">{metric.description}</p>}

      <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-1.5 text-xs">
        <DlRow label="series_count">{metric.series_count}</DlRow>
        <DlRow label="type">{metric.metric_type}</DlRow>
        <DlRow label="unit">{metric.unit || "none"}</DlRow>
        <DlRow label="service" copyValue={metric.service_name}>
          {metric.service_name}
        </DlRow>
        <DlRow label="environment">{metric.environment || "default"}</DlRow>
        {metric.is_monotonic !== undefined && (
          <DlRow label="semantics">{metric.is_monotonic ? "Monotonic" : "Non-monotonic"}</DlRow>
        )}
        {metric.aggregation_temporality && (
          <DlRow label="temporality">{metric.aggregation_temporality}</DlRow>
        )}
      </dl>

      {stats && stats.count > 0 && (
        <div className="border-t border-[var(--border)] pt-2">
          <div className="mb-1.5 text-xs font-bold uppercase text-[var(--muted)]">Window Stats</div>
          <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-1 text-xs">
            <DlRow label="latest">{formatStat(stats.latest)}</DlRow>
            <DlRow label="avg">{formatStat(stats.avg)}</DlRow>
            <DlRow label="min">{formatStat(stats.min)}</DlRow>
            <DlRow label="max">{formatStat(stats.max)}</DlRow>
            <DlRow label="samples">{stats.count}</DlRow>
          </dl>
        </div>
      )}

      <div className="border-t border-[var(--border)] pt-2">
        <div className="mb-1.5 text-xs font-bold uppercase text-[var(--muted)]">Pivot to Signal</div>
        <div className="flex flex-wrap gap-2 text-xs">
          {metric.service_name && (
            <>
              <Link
                to="/services/$serviceId"
                params={{ serviceId: metric.service_name }}
                className="text-[var(--brand)] hover:underline"
              >
                Service
              </Link>
              <Link
                to="/logs"
                search={{ service: metric.service_name }}
                className="text-[var(--brand)] hover:underline"
              >
                Logs
              </Link>
              <Link
                to="/traces"
                search={{ service: metric.service_name }}
                className="text-[var(--brand)] hover:underline"
              >
                Traces
              </Link>
            </>
          )}
          <Link
            to="/workbench"
            search={{ state: workbenchState }}
            className="text-[var(--brand)] hover:underline"
          >
            Workbench
          </Link>
          <Link
            to="/alerts"
            search={{ q: metric.metric_name }}
            className="text-[var(--brand)] hover:underline"
          >
            Alerts
          </Link>
        </div>
      </div>
    </aside>
  );
}

function metricTypeTone(metricType: string): "good" | "info" | "warn" | "neutral" {
  switch (metricType.toLowerCase()) {
    case "counter":
    case "sum":
      return "info";
    case "histogram":
      return "warn";
    case "gauge":
      return "good";
    default:
      return "neutral";
  }
}

function uniqueValues(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

function metricIdentity(metric: MetricCatalogEntry): string {
  return [
    metric.metric_name,
    metric.metric_type,
    metric.unit || "",
    metric.service_name,
    metric.environment || "default",
  ].join("|");
}

function plural(count: number, singular: string, pluralValue = `${singular}s`): string {
  return count === 1 ? singular : pluralValue;
}
