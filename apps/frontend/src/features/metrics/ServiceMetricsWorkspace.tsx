import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MetricCatalogEntry } from "../../api/metrics";
import { useRuntime } from "../../hooks/useRuntime";
import { DataFreshness } from "../../components/ui/data-freshness";
import { useReadonlyViewSubscription } from "../../hooks/useReadonlyViewSubscription";
import { deriveViewTimeRange, type ViewSubscriptionDefinition } from "../../runtime/viewSubscriptionProtocol";
import { Button } from "../../components/ui/button";
import { CopyableText } from "../../components/ui/copy-button";
import { DlRow } from "../../components/ui/dl-row";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { LoadingState } from "../../components/ui/loading-state";
import { MetricCard } from "../../components/ui/metric-card";
import { PillFilter } from "../../components/ui/pill-filter";
import { TablePanel } from "../../components/ui/table-panel";
import {
  TimeSeriesGraph,
  type SeriesAggregation,
  type TimeSeriesSeries,
} from "../../components/ui/time-series-graph";
import { SignalExplorer, type SaveStatus } from "../../components/shared/SignalExplorer";
import { SavedViewsControl } from "../signals/components/SavedViewsControl";
import type { MetricViewConfig } from "../../api/savedViews";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { useTenantContext } from "../../hooks/useTenantContext";
import { QueryInput } from "../nlq/QueryInput";
import { deriveViewFiltersFromIr, type NlqIrLike } from "../nlq/queryFilters";

const METRICS_BASE_IR: NlqIrLike = {
  operation: "catalog",
  signals: ["metrics"],
  filters: [],
  time_range: { from: "now-1h", to: "now" },
};

type FilterState = {
  name: string;
  type: string;
  environment: string;
};

export function ServiceMetricsWorkspace({
  initialService = "",
  lockedService = false,
  showHeader = true,
}: {
  initialService?: string;
  lockedService?: boolean;
  showHeader?: boolean;
}) {
  const { fromMs, toMs, preset, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const [serviceName, setServiceName] = useState(initialService);
  const [filters, setFilters] = useState<FilterState>({
    name: "",
    type: "all",
    environment: "all",
  });
  const [selectedMetricId, setSelectedMetricId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const queryClient = useQueryClient();

  const { data, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ["service", tenantId, serviceName, "metrics"],
    queryFn: () => runtime.metrics.list(tenantId, { service: serviceName || undefined }),
    enabled: true, // We want to allow listing all metrics if serviceName is empty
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

  // Apply name and environment filters first, then compute type counts,
  // then apply type filter. This follows the design-guide §12.1 count
  // semantics: type pills show counts that respect all other active filters.
  const baseMetrics = useMemo(() => {
    const name = filters.name.trim().toLowerCase();
    return metrics.filter((item) => {
      const environment = item.environment || "default";
      const matchesName = !name || item.metric_name.toLowerCase().includes(name);
      const matchesEnvironment = filters.environment === "all" || environment === filters.environment;
      return matchesName && matchesEnvironment;
    });
  }, [metrics, filters.name, filters.environment]);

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

  const metricTypes = useMemo(() => uniqueValues(metrics.map((item) => item.metric_type)), [metrics]);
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

  // Default to the metric with the most backing series (the catalog is
  // already ordered that way) instead of showing an empty graph until the
  // user manually picks one.
  useEffect(() => {
    if (selectedMetricId === null && metrics.length > 0) {
      setSelectedMetricId(metricIdentity(metrics[0]));
    }
  }, [metrics, selectedMetricId]);

  const handlePromote = async () => {
    setSaveStatus("saving");
    try {
      await runtime.dashboards.create(tenantId, {
        name: serviceName ? `Metrics for ${serviceName}` : "Global Metrics",
        panels: [
          {
            title: serviceName ? `Metrics for ${serviceName}` : "Global Metrics",
            query_kind: "metrics",
            service: serviceName || undefined,
            preset: null,
            filters: { ...filters },
          },
        ],
      });
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    }
  };

  const currentViewConfig: MetricViewConfig = {
    service: serviceName,
    selected_metric: selectedMetricId,
    time_range:
      preset != null ? { mode: "preset", preset } : { mode: "absolute", from_ms: fromMs, to_ms: toMs },
  };

  const handleLoadView = (config: MetricViewConfig) => {
    if (!lockedService) {
      setServiceName(config.service || "");
    }
    setSelectedMetricId(config.selected_metric);
    if (config.time_range.mode === "preset") {
      clearCustomRange();
    } else {
      setCustomRange(config.time_range.from_ms, config.time_range.to_ms);
    }
  };

  if (isLoading) return <LoadingState>Loading service metrics…</LoadingState>;
  if (error) return <ErrorState title="Failed to load metrics" description={String(error)} />;

  return (
    <div className="flex flex-col h-full min-h-0 gap-4">
      {showHeader && (
        <div className="shrink-0 page-header">
          <div>
            <div className="text-xs font-bold uppercase text-[var(--muted)]">Explorer</div>
            <h1>Metrics</h1>
          </div>
          <DataFreshness
            dataUpdatedAt={Math.max(dataUpdatedAt, subscription.lastUpdatedAt ?? 0)}
            viewMode={subscription.status === "paused" ? "historical" : "live"}
            subscriptionStatus={subscription.status}
          />
        </div>
      )}
      {metrics.length > 0 && (
        <div
          className="shrink-0 grid grid-cols-[repeat(4,minmax(140px,1fr))] gap-3 max-[860px]:grid-cols-2 max-[560px]:grid-cols-1"
          aria-label="Service metrics summary"
        >
          <MetricCard
            label="Metrics"
            value={`${metrics.length} ${plural(metrics.length, "metric")}`}
            tone="info"
          />
          <MetricCard
            label="Backing Series"
            value={`${backingSeriesCount} ${plural(backingSeriesCount, "series", "series")}`}
            tone="info"
          />
          <MetricCard
            label="Metric Types"
            value={`${metricTypes.length} ${plural(metricTypes.length, "type")}`}
            tone="good"
          />
          <MetricCard
            label="Environments"
            value={`${environments.length} ${plural(environments.length, "env")}`}
            tone="info"
          />
        </div>
      )}

      <div className="flex-1 min-h-0">
        <SignalExplorer
          title="Metrics"
          service={serviceName}
          onServiceChange={setServiceName}
          lockedService={lockedService}
          showHeader={false}
          showPromote={true}
          querySurface="metrics"
          saveStatus={saveStatus}
          onPromote={handlePromote}
          savedViewsControl={
            <SavedViewsControl<MetricViewConfig>
              tenantId={tenantId}
              signalKind="metrics"
              currentConfig={currentViewConfig}
              onLoad={handleLoadView}
            />
          }
          selectedId={selectedMetricId}
          onSelect={setSelectedMetricId}
          histogram={
            <MetricGraphContainer
              selectedMetric={selectedMetric}
              fromMs={fromMs}
              toMs={toMs}
              onRangeSelect={setCustomRange}
              isZoomed={preset === null}
              onResetZoom={clearCustomRange}
            />
          }
          renderTable={(selectedId, onSelect) => (
            <div className="flex flex-col flex-1 min-h-0 gap-4 overflow-y-auto">
              <div>
                <QueryInput
                  baseIr={METRICS_BASE_IR}
                  serviceName={serviceName}
                  placeholder='Filter metric series, e.g. "histogram latency metrics in prod"'
                  onIr={(ir) => {
                    const next = deriveViewFiltersFromIr(ir, "metrics");
                    setFilters({
                      name: next.metricName ?? "",
                      type: next.metricType ?? "all",
                      environment: next.environment ?? "all",
                    });
                    if (next.service && !lockedService) {
                      setServiceName(next.service);
                    }
                    setSelectedMetricId(null);
                  }}
                />
              </div>

              {/* Type filter pills + name search */}
              <div className="flex flex-wrap items-center gap-2">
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
                <input
                  type="search"
                  value={filters.name}
                  onChange={(e) => setFilters((f) => ({ ...f, name: e.target.value }))}
                  placeholder="Search metric names…"
                  aria-label="Search metric names"
                  className="min-w-[180px] flex-1 border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--brand)] focus:outline-none"
                />
              </div>

              <MetricCatalogTable
                metrics={filteredMetrics}
                selectedSeriesId={selectedId}
                onSelect={onSelect}
                filters={filters}
                serviceName={serviceName}
              />
            </div>
          )}
          renderPanel={(_selectedId, onClose) =>
            selectedMetric ? <MetricDetailSidebar metric={selectedMetric} onClose={onClose} /> : null
          }
        />
      </div>
    </div>
  );
}

function MetricGraphContainer({
  selectedMetric,
  fromMs,
  toMs,
  onRangeSelect,
  isZoomed,
  onResetZoom,
}: {
  selectedMetric: MetricCatalogEntry | null;
  fromMs: number;
  toMs: number;
  onRangeSelect: (fromMs: number, toMs: number) => void;
  isZoomed: boolean;
  onResetZoom: () => void;
}) {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const [aggregation, setAggregation] = useState<SeriesAggregation>("raw");
  const metricKey = selectedMetric ? metricIdentity(selectedMetric) : null;
  const { data, isLoading, isError } = useQuery({
    queryKey: ["metric-group-points", tenantId, metricKey, fromMs, toMs],
    queryFn: () => runtime.metrics.points(tenantId, selectedMetric!),
    enabled: Boolean(selectedMetric),
    // Only keep the previous page while the time-range tick changes the key
    // (see useLiveRefresh.ts); a metric switch is a different series, so
    // falling back to the loading state avoids briefly pairing the new
    // metric's label/unit with the old metric's data points.
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === metricKey ? previousData : undefined,
  });

  const points = data?.points ?? [];

  const content = !selectedMetric ? (
    <EmptyState
      compact
      className="h-full"
      title="No metric selected"
      description="Select a metric below to visualize data."
    />
  ) : isLoading ? (
    <LoadingState variant="skeleton" className="h-full" />
  ) : isError ? (
    <ErrorState
      className="h-full min-h-0"
      title="Failed to load metric data"
      description="Something went wrong while loading data points for this metric."
    />
  ) : points.length === 0 ? (
    <EmptyState
      compact
      className="h-full"
      title="No data points"
      description="This metric has no data points in the selected time range."
    />
  ) : (
    (() => {
      const rawUnit = selectedMetric.unit || (selectedMetric.metric_type === "Sum" ? "count" : undefined);
      const effectiveUnit =
        aggregation === "rate" ? (rawUnit === "count" || !rawUnit ? "1/s" : `${rawUnit}/s`) : rawUnit;
      const seriesData: TimeSeriesSeries[] = [
        {
          key: metricIdentity(selectedMetric),
          label: selectedMetric.metric_name,
          color: "var(--brand)",
          aggregation,
          unit: effectiveUnit,
          points: points.map((p) => ({
            timestampMs: Number(p.time_unix_nano) / 1_000_000,
            value: p.value_double ?? p.value_int ?? 0,
          })),
          formatY: (v) => `${v}${effectiveUnit ? ` ${effectiveUnit}` : ""}`,
        },
      ];

      return (
        <div className="grid gap-1">
          <div className="flex items-center justify-end gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 text-[var(--muted)]">
              <span>Aggregation</span>
              <select
                aria-label="Metric aggregation"
                className="context-pill themed-select"
                value={aggregation}
                onChange={(e) => setAggregation(e.target.value as SeriesAggregation)}
              >
                <option value="raw">raw</option>
                <option value="avg">avg</option>
                <option value="sum">sum</option>
                <option value="rate">rate</option>
              </select>
            </label>
          </div>
          <TimeSeriesGraph
            series={seriesData}
            rangeStartMs={fromMs}
            rangeEndMs={toMs}
            height={120}
            onRangeSelect={onRangeSelect}
            isZoomed={isZoomed}
            onResetZoom={onResetZoom}
            ariaLabel={`Graph for ${selectedMetric.metric_name}`}
          />
        </div>
      );
    })()
  );

  return <div className="h-[208px]">{content}</div>;
}

function MetricCatalogTable({
  metrics,
  selectedSeriesId,
  onSelect,
  filters,
  serviceName,
}: {
  metrics: MetricCatalogEntry[];
  selectedSeriesId: string | null;
  onSelect: (seriesId: string | null) => void;
  filters: FilterState;
  serviceName: string;
}) {
  return (
    <TablePanel className="flex-1 min-h-[200px] flex flex-col">
      <div className="flex-1 overflow-y-auto min-h-0">
        {metrics.length > 0 ? (
          <table aria-label="Service metrics">
            <thead className="sticky top-0 z-10 bg-[var(--surface)]">
              <tr>
                <th>Metric</th>
                <th>Type</th>
                <th>Unit</th>
                <th>Environment</th>
                <th>Series</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map((item) => {
                const id = metricIdentity(item);
                return (
                  <tr
                    key={id}
                    role="row"
                    aria-label={`Select ${item.metric_name}`}
                    aria-selected={selectedSeriesId === id}
                    className={selectedSeriesId === id ? "selected" : "hoverable"}
                    onClick={() => onSelect(id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect(id)}
                    tabIndex={0}
                    style={{ cursor: "pointer" }}
                  >
                    <td>
                      <div className="font-semibold text-[var(--text-strong)]">
                        <CopyableText value={item.metric_name} label="Copy metric name" mono />
                      </div>
                      <div className="text-xs text-[var(--muted)]">
                        <CopyableText value={item.service_name} label="Copy service name" />
                      </div>
                    </td>
                    <td>{item.metric_type}</td>
                    <td>{item.unit || "none"}</td>
                    <td>{item.environment || "default"}</td>
                    <td>{`${item.series_count} ${plural(item.series_count, "series", "series")}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState
            title="No metrics found"
            description={
              filters.name || filters.type !== "all" || filters.environment !== "all"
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

function MetricDetailSidebar({ metric, onClose }: { metric: MetricCatalogEntry; onClose: () => void }) {
  return (
    <aside
      aria-label="Selected metric details"
      className="w-full border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Selected Metric</div>
          <h2
            className="m-0 truncate text-base font-bold text-[var(--text-strong)]"
            title={metric.metric_name}
          >
            <CopyableText value={metric.metric_name} label="Copy metric name" mono />
          </h2>
        </div>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={onClose}>
          Close
        </Button>
      </div>

      <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
        <DlRow label="series_count">{metric.series_count}</DlRow>
        <DlRow label="type">{metric.metric_type}</DlRow>
        <DlRow label="unit">{metric.unit || "none"}</DlRow>
        <DlRow label="service" copyValue={metric.service_name}>
          {metric.service_name}
        </DlRow>
        <DlRow label="environment">{metric.environment || "default"}</DlRow>
      </dl>
    </aside>
  );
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
