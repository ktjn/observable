import { useEffect, useMemo, useRef, useState } from "react";
import { useGlobalServiceFilter } from "../hooks/useGlobalServiceFilter";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
  Span,
  TraceResponse,
  TraceHistogramBucket as ApiHistogramBucket,
  TraceHistogramResponse,
} from "../api/traces";
import type { NlqIrLike } from "../features/nlq/queryFilters";
import { useRuntime } from "../hooks/useRuntime";
import { FacetSidebar, filterAuthorizedFacets, findRestrictedFilterParam } from "../components/FacetSidebar";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { PillFilter } from "../components/ui/pill-filter";
import { TablePanel } from "../components/ui/table-panel";
import { Histogram, type HistogramBucket } from "../components/ui/histogram";
import { DlRow } from "../components/ui/dl-row";
import { useTimeDisplay } from "../lib/timeDisplay";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { useTenantContext } from "../hooks/useTenantContext";
import { DataFreshness } from "../components/ui/data-freshness";
import { useReadonlyViewSubscription } from "../hooks/useReadonlyViewSubscription";
import { deriveViewTimeRange, type ViewSubscriptionDefinition } from "../runtime/viewSubscriptionProtocol";
import { formatBucketLabel } from "../utils/formatBucketLabel";
import { infraLinks, parseInfraLinkParams } from "../utils/infraLinks";
import { downloadCsv } from "../utils/csv";
import { DEFAULT_TRACE_COLUMNS, getTraceFieldValue, traceContextEntries } from "../utils/traceContext";
import { useColumnPreferences } from "../hooks/useColumnPreferences";
import { SignalExplorer, type SaveStatus } from "../components/shared/SignalExplorer";
import { TraceResultsTable } from "../features/signals/components/TraceResultsTable";
import { ColumnPickerControl } from "../features/signals/components/ColumnPickerControl";
import { SavedViewsControl } from "../features/signals/components/SavedViewsControl";
import type { TraceViewConfig } from "../api/savedViews";
import { MetricCard } from "../components/ui/metric-card";

const TRACE_BASE_IR: NlqIrLike = {
  operation: "table",
  signals: ["traces"],
  filters: [],
  time_range: { from: "now-1h", to: "now" },
};
const ROW_LIMIT = 500;

type StatusFilter = "all" | "ok" | "error";
type TraceSortKey = "time_desc" | "duration_desc" | "duration_asc" | "service_asc";

function computePercentileMs(sortedMs: number[], p: number): number {
  if (sortedMs.length === 0) return 0;
  const idx = Math.min(sortedMs.length - 1, Math.max(0, Math.ceil(sortedMs.length * p) - 1));
  return sortedMs[idx];
}

const STATUS_PILLS: { key: StatusFilter; label: string; test: (status: string) => boolean }[] = [
  { key: "all", label: "All", test: () => true },
  { key: "error", label: "Error", test: (s) => s === "ERROR" },
  { key: "ok", label: "OK", test: (s) => s !== "ERROR" },
];

const STATUS_PILL_ACTIVE_COLOR: Record<StatusFilter, string> = {
  all: "var(--brand)",
  error: "var(--bad)",
  ok: "var(--good)",
};

/** Shape of a row returned by the NLQ trace execute query. */
interface NlqTraceRow {
  trace_id: string;
  root_service: string;
  root_operation: string;
  duration_ms: number;
  status_code: string;
  environment?: string;
  channel?: string;
  attributes?: Record<string, string>;
  resource_attributes?: Record<string, unknown> | string;
  start_time_unix_nano: number | string;
}

function parseRecordMap(raw: unknown): Record<string, string> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
        );
      }
    } catch {
      return {};
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
  }
  return {};
}

/** Maps a flat NLQ trace row to the TraceResponse shape used by TraceResultsTable. */
function nlqRowToTraceResponse(row: NlqTraceRow): TraceResponse {
  const attributes: Record<string, string> = {
    ...(row.attributes ?? {}),
    ...(row.channel ? { channel: row.channel } : {}),
  };
  const resourceAttributes = parseRecordMap(row.resource_attributes);
  return {
    trace_id: row.trace_id,
    spans: [
      {
        tenant_id: "",
        trace_id: row.trace_id,
        span_id: "",
        service_name: row.root_service,
        service_namespace: "",
        service_version: "",
        operation_name: row.root_operation,
        // This synthetic root span has no real span kind; "INTERNAL" is an inert
        // default since the UI doesn't read span_kind for this synthetic span.
        span_kind: "INTERNAL",
        start_time_unix_nano: Number(row.start_time_unix_nano),
        end_time_unix_nano: Number(row.start_time_unix_nano) + row.duration_ms * 1_000_000,
        duration_ns: row.duration_ms * 1_000_000,
        // status_code comes from the same ClickHouse status_code enum column as
        // Span.status_code, so it's always one of the three variants.
        status_code: row.status_code as Span["status_code"],
        status_message: "",
        attributes,
        resource_attributes: resourceAttributes,
        environment: row.environment ?? "",
        host_id: "",
        workload: "",
        deployment_id: "",
      },
    ],
    events: [],
  };
}

export type TraceExplorerProps = {
  initialService?: string;
  lockedService?: boolean;
  showHeader?: boolean;
  showServiceColumn?: boolean;
  showPromote?: boolean;
  showFacets?: boolean;
  tableAriaLabel?: string;
  tableMode?: "select" | "link";
  /** When set, pre-filters traces to this service. */
  serviceName?: string;
};

export default function TraceSearch() {
  const { service } = useGlobalServiceFilter();
  return <TraceExplorer initialService={service ?? ""} showFacets />;
}

export function TraceExplorer({
  initialService = "",
  lockedService = false,
  showHeader = true,
  showServiceColumn = true,
  showPromote = true,
  showFacets = false,
  tableAriaLabel,
  tableMode = "select",
  serviceName,
}: TraceExplorerProps) {
  const { format } = useTimeDisplay();
  const { fromMs, toMs, preset, setPreset, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();

  const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const urlService = !initialService ? (urlParams?.get("service") ?? "") : "";
  const urlQuery = !serviceName ? urlParams?.get("q") : null;
  const initialQuery = serviceName
    ? JSON.stringify({
        ...TRACE_BASE_IR,
        filters: [{ field: "service_name", op: "=", value: serviceName }],
      })
    : urlQuery || null;

  const [userQuery, setUserQuery] = useState<string | null>(initialQuery);
  const [service, setService] = useState(initialService || urlService);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortBy, setSortBy] = useState<TraceSortKey>("time_desc");
  const [compareIds, setCompareIds] = useState<string[]>([]);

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
    setService(initialService || urlService);
  }, [initialService, urlService]);
  const {
    columnOrder,
    visibleColumns,
    toggleColumn: toggleTraceColumn,
    reorderColumns,
    applyColumns,
  } = useColumnPreferences(
    "observable.trace-columns",
    showServiceColumn ? DEFAULT_TRACE_COLUMNS : DEFAULT_TRACE_COLUMNS.filter((key) => key !== "service.name"),
  );
  const pickerColumns = useMemo(() => columnOrder.map((key) => ({ key, label: key })), [columnOrder]);

  const from = String(BigInt(Math.floor(fromMs)) * 1_000_000n);
  const to = String(BigInt(Math.floor(toMs)) * 1_000_000n);
  const [bucketCount, setBucketCount] = useState(60);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [savedDashboardId, setSavedDashboardId] = useState<string | undefined>(undefined);
  const [channelFilter, setChannelFilter] = useState<string>("");
  const queryClient = useQueryClient();
  const restrictedDim =
    typeof window !== "undefined" ? findRestrictedFilterParam(window.location.search) : null;

  const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: [
      "traces",
      "nlq",
      tenantId,
      environment ?? "all",
      service,
      statusFilter,
      userQuery,
      fromMs,
      toMs,
    ],
    queryFn: async () => {
      const filters: NlqIrLike["filters"] = [];
      if (service) filters.push({ field: "service_name", op: "=", value: service });
      if (environment) filters.push({ field: "environment", op: "=", value: environment });
      if (statusFilter === "error") filters.push({ field: "status_code", op: "=", value: "ERROR" });
      else if (statusFilter === "ok") filters.push({ field: "status_code", op: "!=", value: "ERROR" });
      const response = await runtime.nlq.execute(tenantId, {
        base_ir: { ...TRACE_BASE_IR, filters, time_range: { from, to } },
        question: userQuery ?? undefined,
        mode: "execute",
      });
      if (response.type !== "frame") return [];
      return (response.frame.data as unknown as NlqTraceRow[]).map(nlqRowToTraceResponse);
    },
    // fromMs/toMs advance every few seconds for a relative ("Last Xh") time
    // preset (see useGlobalDateRange), which changes this query's key and
    // would otherwise drop the whole table to empty/loading on every tick.
    placeholderData: keepPreviousData,
    retry: (failureCount, err) =>
      !/(?:401|403|unauthorized|forbidden)/i.test(String(err)) && failureCount < 3,
  });

  const { data: histogramData, isError: isHistogramError } = useQuery({
    queryKey: ["traces-histogram", tenantId, service, fromMs, toMs, bucketCount],
    queryFn: () =>
      runtime.traces.histogram(tenantId, {
        service: service || undefined,
        from,
        to,
        buckets: bucketCount,
      }),
    placeholderData: (prev: TraceHistogramResponse | undefined) => prev,
    retry: (failureCount, err) =>
      !/(?:401|403|unauthorized|forbidden)/i.test(String(err)) && failureCount < 3,
  });

  const viewTimeRange = useMemo(() => deriveViewTimeRange({ preset, fromMs, toMs }), [preset, fromMs, toMs]);
  const watermarkQueryKey = useMemo(
    () => ["telemetry-watermark", "spans", tenantId, service || "all"] as const,
    [tenantId, service],
  );
  const subscriptionViews = useMemo<readonly ViewSubscriptionDefinition[]>(
    () => [
      {
        viewId: "traces-watermark",
        query: {
          kind: "telemetry-watermark",
          signal: "spans",
          ...(service ? { service } : {}),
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
            void queryClient.invalidateQueries({ queryKey: ["traces", "nlq", tenantId] });
            void queryClient.invalidateQueries({ queryKey: ["traces-histogram", tenantId] });
          }
          return pushed;
        },
      },
    ],
    [service, viewTimeRange, watermarkQueryKey, queryClient, tenantId],
  );
  const subscription = useReadonlyViewSubscription({
    tenantId,
    views: subscriptionViews,
  });

  const rawTraces = data ?? [];
  const traces = rawTraces.slice(0, ROW_LIMIT);
  // The backend's row-returning query is itself capped at ROW_LIMIT, so
  // hitting that limit means rawTraces.length === ROW_LIMIT exactly -- that
  // is the real, direct signal that results were truncated. The histogram is
  // a separate count aggregate over a different filter set (it doesn't reset
  // when a free-text search narrows the list, and doesn't apply the list's
  // root-span-only filter), so it cannot be compared against the list's
  // count to detect capping -- it's shown only as an approximate total.
  const isCapped = rawTraces.length >= ROW_LIMIT;
  const histogramTotal = histogramData?.buckets?.reduce((sum, b) => sum + b.count, 0) ?? null;

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = { all: traces.length, ok: 0, error: 0 };
    for (const t of traces) {
      const root = t.spans[0];
      if (!root) continue;
      if (root.status_code === "ERROR") counts.error++;
      else counts.ok++;
    }
    return counts;
  }, [traces]);

  const displayedTraces = useMemo(() => {
    let list = traces;
    if (service) {
      list = list.filter((t) => t.spans.some((s) => s.service_name === service));
    }
    if (environment) {
      list = list.filter((t) =>
        t.spans.some((s) => !s.environment || s.environment.toLowerCase() === environment.toLowerCase()),
      );
    }
    if (channelFilter) {
      list = list.filter((t) =>
        t.spans.some(
          (s) =>
            String((s.attributes as Record<string, unknown> | undefined)?.channel ?? "") === channelFilter,
        ),
      );
    }
    if (statusFilter !== "all") {
      const pill = STATUS_PILLS.find((p) => p.key === statusFilter);
      if (pill) {
        list = list.filter((t) => {
          const root = t.spans[0];
          return root ? pill.test(root.status_code) : false;
        });
      }
    }
    const copy = [...list];
    copy.sort((a, b) => {
      const ra = a.spans[0];
      const rb = b.spans[0];
      if (!ra || !rb) return 0;
      switch (sortBy) {
        case "duration_desc":
          return rb.duration_ns - ra.duration_ns;
        case "duration_asc":
          return ra.duration_ns - rb.duration_ns;
        case "service_asc":
          return ra.service_name.localeCompare(rb.service_name);
        default:
          return Number(rb.start_time_unix_nano) - Number(ra.start_time_unix_nano);
      }
    });
    return copy;
  }, [traces, statusFilter, service, environment, channelFilter, sortBy]);

  const filteredCounts = useMemo(() => {
    let ok = 0;
    let err = 0;
    const durationsMs: number[] = [];
    for (const t of displayedTraces) {
      const root = t.spans[0];
      if (!root) continue;
      if (root.status_code === "ERROR") err++;
      else ok++;
      durationsMs.push(root.duration_ns / 1_000_000);
    }
    durationsMs.sort((a, b) => a - b);
    return {
      all: displayedTraces.length,
      ok,
      error: err,
      p50: computePercentileMs(durationsMs, 0.5),
      p95: computePercentileMs(durationsMs, 0.95),
      p99: computePercentileMs(durationsMs, 0.99),
    };
  }, [displayedTraces]);

  function handleToggleCompare(traceId: string) {
    setCompareIds((prev) => {
      if (prev.includes(traceId)) return prev.filter((id) => id !== traceId);
      if (prev.length >= 2) return [prev[1], traceId];
      return [...prev, traceId];
    });
  }

  function handleExportCsv() {
    const cols = [...visibleColumns];
    const rows = displayedTraces.map((trace) => cols.map((col) => getTraceFieldValue(trace, col, format)));
    downloadCsv("traces.csv", cols, rows);
  }

  const authorizedFacets = useMemo(() => {
    const serviceCounts = new Map<string, number>();
    const channelCounts = new Map<string, number>();
    for (const t of traces) {
      const root = t.spans[0];
      if (!root) continue;
      serviceCounts.set(root.service_name, (serviceCounts.get(root.service_name) ?? 0) + 1);
      const ch = (root.attributes as Record<string, unknown> | undefined)?.channel;
      if (typeof ch === "string" && ch) {
        channelCounts.set(ch, (channelCounts.get(ch) ?? 0) + 1);
      }
    }
    return filterAuthorizedFacets({
      service: [...serviceCounts.entries()].map(([value, count]) => ({ value, count })),
      status: [
        { value: "OK", count: statusCounts.ok },
        { value: "ERROR", count: statusCounts.error },
      ].filter((x) => x.count > 0),
      channel: [...channelCounts.entries()].map(([value, count]) => ({ value, count })),
    });
  }, [traces, statusCounts]);

  const isFilteredView =
    statusFilter !== "all" || Boolean(userQuery && !serviceName) || Boolean(channelFilter);
  const canRenderHistogram = isFilteredView
    ? displayedTraces.length > 0 || Boolean(histogramData)
    : Boolean(histogramData) || traces.length > 0;
  const histogram = useMemo(
    () =>
      !isFilteredView && histogramData?.buckets?.length
        ? histogramFromApi(histogramData.buckets)
        : buildTraceHistogram(displayedTraces, fromMs, toMs),
    [isFilteredView, histogramData, fromMs, toMs, displayedTraces],
  );

  const handlePromote = async () => {
    setSaveStatus("saving");
    try {
      const created = await runtime.dashboards.create(tenantId, {
        name: service ? `Traces for ${service}` : "Promoted trace query",
        panels: [
          {
            title: service ? `Traces for ${service}` : "Trace search",
            query_kind: "traces",
            service: service || undefined,
            preset: null,
            filters: {
              facets: ["service_name", "status_code", "span_kind"],
              ...(userQuery ? { query: userQuery } : {}),
              ...(statusFilter !== "all" ? { status_filter: statusFilter } : {}),
            },
          },
        ],
      });
      setSavedDashboardId(created.dashboard_id);
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    }
  };

  const currentViewConfig: TraceViewConfig = {
    query: userQuery,
    status_filter: statusFilter,
    service: service || null,
    channel_filter: channelFilter || null,
    sort_by: sortBy,
    time_range:
      preset != null ? { mode: "preset", preset } : { mode: "absolute", from_ms: fromMs, to_ms: toMs },
    visible_columns: visibleColumns,
  };

  const handleLoadView = (config: TraceViewConfig) => {
    setUserQuery(config.query);
    if (!lockedService) setService(config.service ?? "");
    setStatusFilter(config.status_filter);
    setChannelFilter(config.channel_filter ?? "");
    if (config.sort_by) setSortBy(config.sort_by as TraceSortKey);
    if (config.time_range.mode === "preset") {
      setPreset(config.time_range.preset as Parameters<typeof setPreset>[0]);
    } else {
      setCustomRange(config.time_range.from_ms, config.time_range.to_ms);
    }
    applyColumns(config.visible_columns);
  };

  const appendTraceFilterToken = (token: string) => {
    setUserQuery((prev) => {
      const base = prev && !prev.startsWith("{") ? prev : "";
      return base ? `${base} ${token}` : token;
    });
  };

  const hasActiveFilters = Boolean(
    (!lockedService && service) || (userQuery && !serviceName) || statusFilter !== "all" || channelFilter,
  );

  const handleClearFilters = () => {
    if (!lockedService) setService("");
    setUserQuery(serviceName ? initialQuery : null);
    setStatusFilter("all");
    setChannelFilter("");
    setCompareIds([]);
  };

  const activeFacets = useMemo<Record<string, string[]>>(() => {
    const out: Record<string, string[]> = {};
    if (service) out.service = [service];
    if (statusFilter !== "all") out.status = [statusFilter === "error" ? "ERROR" : "OK"];
    if (channelFilter) out.channel = [channelFilter];
    return out;
  }, [service, statusFilter, channelFilter]);

  return (
    <SignalExplorer
      title="Traces"
      service={service}
      onServiceChange={(s) => {
        setService(s);
      }}
      lockedService={lockedService}
      showHeader={showHeader}
      showPromote={showPromote}
      baseIr={TRACE_BASE_IR}
      queryValue={userQuery && !userQuery.startsWith("{") ? userQuery : ""}
      hasActiveFilters={hasActiveFilters}
      onClearFilters={handleClearFilters}
      onQuerySubmit={(text) => {
        setUserQuery(text || null);
        if (!lockedService && !text) setService("");
      }}
      saveStatus={saveStatus}
      savedDashboardId={savedDashboardId}
      onPromote={handlePromote}
      headerExtra={
        <DataFreshness
          dataUpdatedAt={Math.max(dataUpdatedAt, subscription.lastUpdatedAt ?? 0)}
          viewMode={subscription.status === "paused" ? "historical" : "live"}
          subscriptionStatus={subscription.status}
        />
      }
      savedViewsControl={
        <>
          <ColumnPickerControl
            columns={pickerColumns}
            visibleColumns={visibleColumns}
            onToggle={toggleTraceColumn}
            onReorder={reorderColumns}
          />
          <SavedViewsControl<TraceViewConfig>
            tenantId={tenantId}
            signalKind="traces"
            currentConfig={currentViewConfig}
            onLoad={handleLoadView}
          />
        </>
      }
      histogram={
        canRenderHistogram ? (
          <Histogram
            buckets={histogram}
            categoryOrder={isFilteredView ? ["OK", "Error"] : ["Traces"]}
            categoryColors={{
              OK: "fill-[var(--good)]",
              Error: "fill-[var(--bad)]",
              Traces: "fill-[var(--brand)]",
            }}
            format={(ms) => formatBucketLabel(ms, format)}
            onRangeSelect={setCustomRange}
            onResetZoom={clearCustomRange}
            selectedRange={preset === null ? { fromMs, toMs } : undefined}
            onBucketCountChange={setBucketCount}
            ariaLabel="Trace volume histogram"
            title="Traces over time"
            subtitle={`Count (traces) · ${formatBucketLabel(fromMs, format)}–${formatBucketLabel(toMs, format)}`}
          />
        ) : !isHistogramError ? (
          <LoadingState variant="skeleton" className="h-[168px]" />
        ) : (
          <p className="text-xs text-[var(--muted)]">Histogram unavailable</p>
        )
      }
      sidebar={
        showFacets ? (
          <FacetSidebar
            facets={authorizedFacets}
            activeFacets={activeFacets}
            onFacetClick={(field, value) => {
              if (field === "service") setService((prev) => (prev === value ? "" : value));
              else if (field === "status") {
                const target = value === "ERROR" ? "error" : "ok";
                setStatusFilter((prev) => (prev === target ? "all" : target));
              } else if (field === "channel") setChannelFilter((prev) => (prev === value ? "" : value));
            }}
            onFacetExclude={(field, value) => {
              if (field === "service" && service === value) setService("");
              else if (field === "channel" && channelFilter === value) setChannelFilter("");
              const irField =
                field === "service" ? "service_name" : field === "status" ? "status_code" : field;
              appendTraceFilterToken(`${irField}!=${value}`);
            }}
            ariaLabel="Trace facets"
          />
        ) : undefined
      }
      renderTable={(selectedId, onSelect) => (
        <div className="flex flex-col flex-1 min-h-0 gap-2 overflow-y-auto">
          {restrictedDim && (
            <div
              role="alert"
              data-testid="restricted-filter-notice"
              className="rounded border border-[var(--warn)] bg-[var(--warn-bg)] px-3 py-1.5 text-xs text-[var(--text)]"
            >
              Restricted filter dimension "{restrictedDim}" is not authorized and was ignored.
            </div>
          )}
          <div
            data-testid="trace-evidence-disclosure"
            className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]"
          >
            <span>
              Units: <strong className="text-[var(--text)]">count</strong> · Sampling:{" "}
              <strong className="text-[var(--text)]">
                {isCapped
                  ? `Capped at ${traces.length} traces${histogramTotal !== null ? ` (~${histogramTotal} in range)` : ""}`
                  : "100% of authorized traces in scope"}
              </strong>
              {channelFilter && (
                <>
                  {" · "}
                  Channel: <strong className="text-[var(--text)]">{channelFilter}</strong>{" "}
                  <button
                    type="button"
                    className="text-[var(--muted)] underline hover:text-[var(--text)]"
                    onClick={() => setChannelFilter("")}
                  >
                    Clear
                  </button>
                </>
              )}
            </span>
            <span data-testid="trace-latency-percentiles">
              P50 <strong className="text-[var(--text)]">{filteredCounts.p50.toFixed(1)}ms</strong> · P95{" "}
              <strong className="text-[var(--text)]">{filteredCounts.p95.toFixed(1)}ms</strong> · P99{" "}
              <strong className="text-[var(--text)]">{filteredCounts.p99.toFixed(1)}ms</strong>
            </span>
          </div>

          <section
            className="grid gap-3"
            style={{ gridTemplateColumns: "repeat(4, minmax(100px, 1fr))" }}
            aria-label="Trace summary"
          >
            <MetricCard
              label={isCapped ? "Traces (capped)" : "Total Traces"}
              value={
                isCapped
                  ? histogramTotal !== null
                    ? `${filteredCounts.all} of ~${histogramTotal}`
                    : `${filteredCounts.all}+`
                  : String(filteredCounts.all)
              }
              tone="info"
            />
            <MetricCard label="OK" value={String(filteredCounts.ok)} tone="good" />
            <MetricCard
              label="Errors"
              value={String(filteredCounts.error)}
              tone={filteredCounts.error > 0 ? "bad" : "good"}
            />
            <MetricCard
              label="Error Rate"
              value={
                filteredCounts.all > 0
                  ? `${((filteredCounts.error / filteredCounts.all) * 100).toFixed(1)}%`
                  : "—"
              }
              tone={
                filteredCounts.all > 0 && filteredCounts.error / filteredCounts.all >= 0.05
                  ? "bad"
                  : filteredCounts.all > 0 && filteredCounts.error / filteredCounts.all >= 0.01
                    ? "warn"
                    : "good"
              }
            />
          </section>
          {isCapped && (
            <p className="text-xs text-[var(--muted)]">
              OK, Errors, and Error Rate are computed over only the {traces.length} matching traces within
              this capped window, not the full range.
            </p>
          )}

          {/* Status pills */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PillFilter
              pills={STATUS_PILLS.map((pill) => ({
                key: pill.key,
                label: pill.label,
                count: statusCounts[pill.key],
                activeColor: STATUS_PILL_ACTIVE_COLOR[pill.key],
              }))}
              activeKey={statusFilter}
              onSelect={(key) => setStatusFilter(key as StatusFilter)}
              ariaLabel="Filter by status"
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {compareIds.length === 1 && (
                <span className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1">
                  <span>1/2 selected</span>
                  <button
                    type="button"
                    aria-label="Clear compare selection"
                    onClick={() => setCompareIds([])}
                    className="text-[var(--muted)] underline hover:text-[var(--text)]"
                  >
                    Clear
                  </button>
                </span>
              )}
              {compareIds.length === 2 && (
                <span className="inline-flex items-center gap-1.5">
                  <Link
                    to="/traces/compare"
                    search={{ left: compareIds[0], right: compareIds[1] }}
                    className="rounded border border-[var(--brand)] px-2.5 py-1 font-semibold text-[var(--brand)] no-underline hover:bg-[var(--surface-subtle)]"
                  >
                    Compare selected (2)
                  </Link>
                  <button
                    type="button"
                    aria-label="Clear compare selection"
                    onClick={() => setCompareIds([])}
                    className="text-[var(--muted)] underline hover:text-[var(--text)]"
                  >
                    Clear
                  </button>
                </span>
              )}
              <select
                aria-label="Sort traces"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as TraceSortKey)}
                className="context-pill themed-select"
              >
                <option value="time_desc">Newest first</option>
                <option value="duration_desc">Duration (slowest)</option>
                <option value="duration_asc">Duration (fastest)</option>
                <option value="service_asc">Service (A–Z)</option>
              </select>
              <Button variant="secondary" onClick={handleExportCsv} disabled={displayedTraces.length === 0}>
                Export CSV
              </Button>
            </div>
          </div>

          <TablePanel className="flex-1 min-h-[200px] flex flex-col">
            {isLoading ? (
              <LoadingState>Loading traces…</LoadingState>
            ) : error ? (
              /(?:401|403|unauthorized|forbidden)/i.test(String(error)) ? (
                <ErrorState
                  title="Contributing evidence withheld"
                  description="You are not authorized to inspect the underlying traces for this period."
                />
              ) : (
                <ErrorState
                  title="Failed to load traces"
                  description="Trace evidence could not be retrieved for this period."
                  error={String(error)}
                  onRetry={() => refetch()}
                />
              )
            ) : displayedTraces.length === 0 ? (
              <EmptyState
                title="No traces found"
                description={
                  statusFilter !== "all"
                    ? "No traces match the current status filter. Try selecting a different status."
                    : "No traces in the selected time range. Try widening the time window or checking your service filter."
                }
              />
            ) : (
              <>
                <TraceResultsTable
                  traces={displayedTraces}
                  selectedTraceId={selectedId ?? undefined}
                  onSelectTrace={(id) => onSelect(id)}
                  mode={tableMode}
                  showServiceColumn={showServiceColumn}
                  visibleColumns={visibleColumns}
                  timeFormat={format}
                  ariaLabel={tableAriaLabel}
                  compareIds={compareIds}
                  onToggleCompare={handleToggleCompare}
                />
                {isCapped && (
                  <p className="px-3 py-2 text-xs text-[var(--muted)] border-t border-[var(--border)]">
                    Showing {traces.length}
                    {histogramTotal !== null ? ` of ~${histogramTotal}` : ""} results — narrow the time range
                    or add filters to see fewer.
                  </p>
                )}
              </>
            )}
          </TablePanel>
        </div>
      )}
      renderPanel={(selectedId, onClose) => {
        const trace = traces.find((t) => t.trace_id === selectedId);
        return trace ? (
          <TraceContextSidebar
            trace={trace}
            onClose={onClose}
            visibleColumns={visibleColumns}
            onToggleColumn={toggleTraceColumn}
            onFilterField={(field, value, exclude) => {
              if (!exclude && field === "service.name") {
                setService(value);
              } else if (!exclude && field === "status") {
                setStatusFilter(value === "ERROR" ? "error" : "ok");
              } else {
                const mapped =
                  field === "service.name"
                    ? "service_name"
                    : field === "status"
                      ? "status_code"
                      : field === "operation"
                        ? "operation_name"
                        : field;
                appendTraceFilterToken(`${mapped}${exclude ? "!=" : ":"}${value}`);
              }
            }}
          />
        ) : null;
      }}
    />
  );
}

export function TraceContextSidebar({
  trace,
  onClose,
  visibleColumns,
  onToggleColumn,
  onFilterField,
}: {
  trace: TraceResponse;
  onClose: () => void;
  visibleColumns: readonly string[];
  onToggleColumn: (key: string) => void;
  onFilterField?: (field: string, value: string, exclude: boolean) => void;
}) {
  // useTimeDisplay has to run before any early return, or the hook count
  // changes between renders once a trace with spans arrives.
  const { format } = useTimeDisplay();
  const root = trace.spans[0];
  if (!root) return null;

  const badges = infraLinks(root.resource_attributes ?? {});
  const entries = traceContextEntries(trace, format);

  return (
    <aside
      aria-label="Selected trace context"
      className="w-full h-full max-[900px]:max-h-[calc(100vh-200px)] overflow-y-auto border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Selected Trace</div>
          <h2 className="m-0 text-base font-bold text-[var(--text-strong)]">Root Span Details</h2>
        </div>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={onClose}>
          Close
        </Button>
      </div>

      <div className="mb-3 flex flex-wrap gap-3 text-xs">
        <Link
          to="/traces/$traceId"
          params={{ traceId: trace.trace_id }}
          className="text-sm font-bold text-[var(--brand)] hover:underline"
        >
          View Full Trace Explorer
        </Link>
        <Link
          to="/logs"
          search={{ service: root.service_name, q: `trace_id:${trace.trace_id}` }}
          className="font-semibold text-[var(--brand)] hover:underline"
        >
          Correlated logs
        </Link>
        <Link
          to="/metrics"
          search={{ service: root.service_name }}
          className="font-semibold text-[var(--brand)] hover:underline"
        >
          Service metrics
        </Link>
        {root.service_name && (
          <Link
            to="/services/$serviceId"
            params={{ serviceId: root.service_name }}
            className="font-semibold text-[var(--brand)] hover:underline"
          >
            Service detail
          </Link>
        )}
      </div>

      <dl className="grid grid-cols-[minmax(88px,45%)_1fr] gap-x-3 gap-y-2 text-xs">
        {entries.map(([key, value]) => (
          <DlRow
            key={key}
            label={key}
            copyValue={key === "start_time" || key === "duration" ? undefined : value}
            onFilter={
              onFilterField && key !== "start_time" && key !== "duration" && key !== "trace_id"
                ? (exclude) => onFilterField(key, value, exclude)
                : undefined
            }
            onToggleColumn={() => onToggleColumn(key)}
            columnVisible={visibleColumns.includes(key)}
          >
            {key === "status" ? (
              <Badge tone={root.status_code === "ERROR" ? "bad" : "good"}>{value}</Badge>
            ) : (
              value
            )}
          </DlRow>
        ))}
      </dl>

      {badges.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {badges.map((link) => {
            const { entityType, entityId } = parseInfraLinkParams(link.href);
            return (
              <Link
                key={link.href}
                to="/infrastructure/$entityType/$entityId"
                params={{ entityType, entityId }}
                className="text-[11px] px-1.5 py-0.5 bg-[var(--surface-subtle)] text-[var(--text)] border border-[var(--border)] no-underline whitespace-nowrap hover:border-[var(--brand)] hover:text-[var(--brand)]"
              >
                {link.label}
              </Link>
            );
          })}
        </div>
      )}
    </aside>
  );
}

function histogramFromApi(buckets: ApiHistogramBucket[]): HistogramBucket<"OK" | "Error" | "Traces">[] {
  return buckets.map((b) => ({
    startMs: b.start_ms,
    endMs: b.end_ms,
    total: b.count,
    categories: { Traces: b.count, OK: 0, Error: 0 },
  }));
}

export function buildTraceHistogram(
  traces: TraceResponse[],
  fromMs: number,
  toMs: number,
): HistogramBucket<"OK" | "Error" | "Traces">[] {
  const bucketCount = 30;
  const rangeMs = Math.max(1, toMs - fromMs);
  const bucketMs = rangeMs / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, i) => ({
    startMs: fromMs + i * bucketMs,
    endMs: fromMs + (i + 1) * bucketMs,
    total: 0,
    categories: { OK: 0, Error: 0, Traces: 0 },
  }));
  for (const trace of traces) {
    const root = trace.spans[0];
    if (!root) continue;
    const startMs = Number(root.start_time_unix_nano) / 1_000_000;
    if (!Number.isFinite(startMs)) continue;
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((startMs - fromMs) / bucketMs)));
    buckets[idx].total += 1;
    buckets[idx].categories.Traces += 1;
    if (root.status_code === "ERROR") buckets[idx].categories.Error += 1;
    else buckets[idx].categories.OK += 1;
  }
  return buckets;
}
