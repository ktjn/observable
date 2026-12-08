import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useGlobalServiceFilter } from "../hooks/useGlobalServiceFilter";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LogRecord, LogHistogramBucket as ApiHistogramBucket, LogHistogramResponse } from "../api/logs";
import type { NlqIrLike } from "../features/nlq/queryFilters";
import { useRuntime } from "../hooks/useRuntime";
import { downloadCsv } from "../utils/csv";
import { infraLinks, parseInfraLinkParams } from "../utils/infraLinks";
import { formatBucketLabel } from "../utils/formatBucketLabel";
import { type OTelLevel, otelSeverity, formatLogMessage } from "../utils/logFormatting";
import {
  DEFAULT_LOG_COLUMNS,
  getLogFieldValue,
  logContextEntries,
  normalizeLogColumnKeys,
} from "../utils/logContext";
import { FacetSidebar, filterAuthorizedFacets } from "../components/FacetSidebar";
import { LogContextView } from "../components/LogContextView";
import { useColumnPreferences } from "../hooks/useColumnPreferences";
import { useTimeDisplay } from "../lib/timeDisplay";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { useTenantContext } from "../hooks/useTenantContext";
import { DataFreshness } from "../components/ui/data-freshness";
import { useReadonlyViewSubscription } from "../hooks/useReadonlyViewSubscription";
import { deriveViewTimeRange, type ViewSubscriptionDefinition } from "../runtime/viewSubscriptionProtocol";
import { useLiveTail } from "../hooks/useLiveTail";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { PillFilter } from "../components/ui/pill-filter";
import { TablePanel } from "../components/ui/table-panel";
import { Histogram, type HistogramBucket } from "../components/ui/histogram";
import { CopyButton } from "../components/ui/copy-button";
import { DlRow } from "../components/ui/dl-row";
import { SignalExplorer, type SaveStatus } from "../components/shared/SignalExplorer";
import { LogResultsTable } from "../features/signals/components/LogResultsTable";
import { SavedViewsControl } from "../features/signals/components/SavedViewsControl";
import { ColumnPickerControl } from "../features/signals/components/ColumnPickerControl";
import type { LogViewConfig } from "../api/savedViews";
import { MetricCard } from "../components/ui/metric-card";

const LOG_BASE_IR: NlqIrLike = {
  operation: "table",
  signals: ["logs"],
  filters: [],
  time_range: { from: "now-1h", to: "now" },
};

const levelOrder: OTelLevel[] = ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"];
const levelBarClasses: Record<OTelLevel, string> = {
  TRACE: "fill-[var(--muted)]",
  DEBUG: "fill-[var(--brand)]",
  INFO: "fill-[var(--good)]",
  WARN: "fill-[var(--warn)]",
  ERROR: "fill-[var(--bad)]",
  FATAL: "fill-[var(--bad)]",
};
const ROW_LIMIT = 500;

type SeverityFilter = "all" | "error" | "warn" | "info" | "debug";
type LogSortOrder = "time_desc" | "time_asc";

const SEVERITY_PILLS: { key: SeverityFilter; label: string; test: (sev: number) => boolean }[] = [
  { key: "all", label: "All", test: () => true },
  { key: "error", label: "Error", test: (sev) => sev >= 17 },
  { key: "warn", label: "Warn", test: (sev) => sev >= 13 && sev < 17 },
  { key: "info", label: "Info", test: (sev) => sev >= 9 && sev < 13 },
  { key: "debug", label: "Debug", test: (sev) => sev < 9 },
];

const SEVERITY_PILL_ACTIVE_COLOR: Record<SeverityFilter, string> = {
  all: "var(--brand)",
  error: "var(--bad)",
  warn: "var(--warn)",
  info: "var(--good)",
  debug: "var(--muted)",
};

export type LogAttrFilter = {
  field: string;
  value: string;
  exclude: boolean;
};

export interface LogPatternCluster {
  key: string;
  pattern: string;
  count: number;
  percentage: number;
  severityNumber: number;
  fingerprint?: string | number | null;
}

export function normalizeBodyPattern(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b\d+\b/g, "<num>");
}

export function clusterLogPatterns(logs: LogRecord[]): LogPatternCluster[] {
  const total = Math.max(1, logs.length);
  const clusters = new Map<string, LogPatternCluster>();
  for (const log of logs) {
    const msg = formatLogMessage(log.body);
    const hasFp = log.fingerprint !== null && log.fingerprint !== undefined;
    const key = hasFp ? `fp:${log.fingerprint}` : `pat:${normalizeBodyPattern(msg)}`;
    const existing = clusters.get(key);
    if (existing) {
      existing.count += 1;
      existing.percentage = (existing.count / total) * 100;
    } else {
      clusters.set(key, {
        key,
        pattern: normalizeBodyPattern(msg),
        count: 1,
        percentage: (1 / total) * 100,
        severityNumber: log.severity_number,
        fingerprint: log.fingerprint,
      });
    }
  }
  return [...clusters.values()].sort((a, b) => b.count - a.count);
}

function matchesLogAttrFilter(
  log: LogRecord,
  filter: LogAttrFilter,
  format: import("../lib/timeDisplay").TimeFormat,
) {
  let candidate = getLogFieldValue(log, filter.field, format);
  if (!candidate && !filter.field.startsWith("log.") && !filter.field.startsWith("resource.")) {
    const attrVal = log.attributes?.[filter.field] ?? log.resource_attributes?.[filter.field];
    if (attrVal !== undefined) candidate = String(attrVal);
  }
  const matched = candidate.toLowerCase() === filter.value.toLowerCase();
  return filter.exclude ? !matched : matched;
}

export type LogExplorerProps = {
  initialService?: string;
  lockedService?: boolean;
  showHeader?: boolean;
  showServiceColumn?: boolean;
  showPromote?: boolean;
  showFacets?: boolean;
  tableAriaLabel?: string;
  /** When set, pre-filters logs to this service. */
  serviceName?: string;
};

export default function LogSearch() {
  const { service } = useGlobalServiceFilter();
  return <LogExplorer initialService={service ?? ""} showFacets />;
}

export function LogExplorer({
  initialService = "",
  lockedService = false,
  showHeader = true,
  showServiceColumn = true,
  showPromote = true,
  showFacets = false,
  tableAriaLabel,
  serviceName,
}: LogExplorerProps) {
  const { format } = useTimeDisplay();
  const { preset, fromMs, toMs, setPreset, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();

  // userQuery is the raw text (NLQ or raw IR JSON) submitted by the user.
  // When serviceName is provided, initialise with a pre-set service filter IR.
  const urlParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const urlService = !initialService ? (urlParams?.get("service") ?? "") : "";
  const urlQuery = !serviceName ? urlParams?.get("q") : null;
  const initialQuery = serviceName
    ? JSON.stringify({
        ...LOG_BASE_IR,
        filters: [{ field: "service_name", op: "=", value: serviceName }],
      })
    : urlQuery || null;

  const [userQuery, setUserQuery] = useState<string | null>(initialQuery);
  const [service, setService] = useState(initialService || urlService);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");
  const [attrFilters, setAttrFilters] = useState<LogAttrFilter[]>([]);
  const [patternFilter, setPatternFilter] = useState<LogPatternCluster | null>(null);
  const [sortOrder, setSortOrder] = useState<LogSortOrder>("time_desc");
  const [wrapLines, setWrapLines] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "patterns">("list");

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

  const from = String(BigInt(Math.floor(fromMs)) * 1_000_000n);
  const to = String(BigInt(Math.floor(toMs)) * 1_000_000n);
  const [bucketCount, setBucketCount] = useState(60);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [savedDashboardId, setSavedDashboardId] = useState<string | undefined>(undefined);
  const [isLive, setIsLive] = useState(false);
  const [isTailPaused, setIsTailPaused] = useState(false);
  const [pausedTailLogs, setPausedTailLogs] = useState<LogRecord[] | null>(null);
  const [scrolledAway, setScrolledAway] = useState(false);
  const { columnOrder, visibleColumns, toggleColumn, reorderColumns, applyColumns } = useColumnPreferences(
    "observable.log-columns",
    showServiceColumn ? DEFAULT_LOG_COLUMNS : DEFAULT_LOG_COLUMNS.filter((key) => key !== "service.name"),
  );
  const SEVERITY_MIN: Partial<Record<SeverityFilter, number>> = {
    error: 17,
    warn: 13,
    info: 9,
  };

  // Breaks the hook-ordering cycle: subscriptionViews' applyDelta needs to call
  // liveTail.refresh() before liveTail exists (it's gated on subscription.status,
  // which only exists after useReadonlyViewSubscription runs). The ref is kept
  // pointed at the latest liveTail.refresh by the effect below.
  const liveTailRefreshRef = useRef<() => Promise<void>>(async () => {});

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const userScrolledUp = useRef(false);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
      userScrolledUp.current = !atBottom;
      setScrolledAway(!atBottom);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const queryClient = useQueryClient();
  const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: [
      "logs",
      "nlq",
      tenantId,
      environment ?? "all",
      service,
      severityFilter,
      userQuery,
      fromMs,
      toMs,
    ],
    queryFn: async () => {
      const filters: NlqIrLike["filters"] = [];
      if (service) filters.push({ field: "service_name", op: "=", value: service });
      if (environment) filters.push({ field: "environment", op: "=", value: environment });
      if (severityFilter === "error") filters.push({ field: "severity_number", op: ">=", value: "17" });
      else if (severityFilter === "warn") {
        filters.push({ field: "severity_number", op: ">=", value: "13" });
        filters.push({ field: "severity_number", op: "<", value: "17" });
      } else if (severityFilter === "info") {
        filters.push({ field: "severity_number", op: ">=", value: "9" });
        filters.push({ field: "severity_number", op: "<", value: "13" });
      } else if (severityFilter === "debug") {
        filters.push({ field: "severity_number", op: "<", value: "9" });
      }
      const response = await runtime.nlq.execute(tenantId, {
        base_ir: {
          ...LOG_BASE_IR,
          filters,
          time_range: { from, to },
        },
        question: userQuery ?? undefined,
        mode: "execute",
      });
      if (response.type !== "frame") return [];
      return response.frame.data as unknown as LogRecord[];
    },
    // fromMs/toMs advance every few seconds for a relative time preset (see
    // useGlobalDateRange), which changes this query's key and would
    // otherwise drop the whole table to empty/loading on every tick.
    placeholderData: keepPreviousData,
  });

  const { data: histogramData, isError: isHistogramError } = useQuery({
    queryKey: ["logs-histogram", tenantId, service, fromMs, toMs, bucketCount],
    queryFn: () =>
      runtime.logs.histogram(tenantId, {
        service: service || undefined,
        from,
        to,
        buckets: bucketCount,
      }),
    placeholderData: (prev: LogHistogramResponse | undefined) => prev,
  });

  const viewTimeRange = useMemo(() => deriveViewTimeRange({ preset, fromMs, toMs }), [preset, fromMs, toMs]);
  const watermarkQueryKey = useMemo(
    () => ["telemetry-watermark", "logs", tenantId, service || "all"] as const,
    [tenantId, service],
  );
  const tailQueryKey = useMemo(() => ["log-tail", tenantId, service || "all"] as const, [tenantId, service]);
  const subscriptionViews = useMemo<readonly ViewSubscriptionDefinition[]>(() => {
    const views: ViewSubscriptionDefinition[] = [
      {
        viewId: "logs-watermark",
        query: {
          kind: "telemetry-watermark",
          signal: "logs",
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
            void queryClient.invalidateQueries({ queryKey: ["logs", "nlq", tenantId] });
            void queryClient.invalidateQueries({ queryKey: ["logs-histogram", tenantId] });
          }
          return pushed;
        },
      },
    ];
    if (isLive) {
      views.push({
        viewId: "logs-tail",
        query: {
          kind: "log-tail",
          ...(service ? { service } : {}),
        },
        timeRange: { mode: "rolling", window: preset ?? "15m" },
        queryKey: tailQueryKey,
        applyDelta: (current, changes) => {
          if (changes.length > 0) {
            void liveTailRefreshRef.current();
          }
          return current ?? {};
        },
      });
    }
    return views;
  }, [service, viewTimeRange, watermarkQueryKey, tailQueryKey, queryClient, tenantId, isLive, preset]);
  const subscription = useReadonlyViewSubscription({
    tenantId,
    views: subscriptionViews,
  });

  const liveTail = useLiveTail({
    tenantId,
    service: service || undefined,
    environment: environment || undefined,
    severityMin: SEVERITY_MIN[severityFilter],
    enabled: isLive,
    pushActive: subscription.status === "live",
  });

  useEffect(() => {
    liveTailRefreshRef.current = liveTail.refresh;
  }, [liveTail.refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: logs.length is the trigger that autoscrolls when new rows land; the body only touches refs
  useEffect(() => {
    if (!isLive || isTailPaused || userScrolledUp.current) return;
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [liveTail.logs.length, isLive, isTailPaused]);

  const rawLogs = useMemo(() => {
    if (isLive) return isTailPaused && pausedTailLogs ? pausedTailLogs : liveTail.logs;
    let rows = data ?? [];
    if (service) {
      rows = rows.filter((log) => !log.service_name || log.service_name === service);
    }
    if (environment) {
      rows = rows.filter(
        (log) => !log.environment || log.environment.toLowerCase() === environment.toLowerCase(),
      );
    }
    return rows;
  }, [isLive, isTailPaused, pausedTailLogs, liveTail.logs, data, service, environment]);
  const logs = isLive ? rawLogs : rawLogs.slice(0, ROW_LIMIT);
  const isCapped = !isLive && rawLogs.length >= ROW_LIMIT;

  const authorizedFacets = useMemo(() => {
    const svcCounts = new Map<string, number>();
    const envCounts = new Map<string, number>();
    const lvlCounts = new Map<string, number>();
    for (const log of logs) {
      if (log.service_name) svcCounts.set(log.service_name, (svcCounts.get(log.service_name) ?? 0) + 1);
      if (log.environment) envCounts.set(log.environment, (envCounts.get(log.environment) ?? 0) + 1);
      const lvl = otelSeverity(log.severity_number).label;
      lvlCounts.set(lvl, (lvlCounts.get(lvl) ?? 0) + 1);
    }
    return filterAuthorizedFacets({
      service: [...svcCounts.entries()].map(([value, count]) => ({ value, count })),
      level: [...lvlCounts.entries()].map(([value, count]) => ({ value, count })),
      environment: [...envCounts.entries()].map(([value, count]) => ({ value, count })),
    });
  }, [logs]);

  const severityCounts = useMemo(() => {
    const counts: Record<SeverityFilter, number> = { all: logs.length, error: 0, warn: 0, info: 0, debug: 0 };
    for (const log of logs) {
      for (const pill of SEVERITY_PILLS) {
        if (pill.key !== "all" && pill.test(log.severity_number)) {
          counts[pill.key]++;
          break;
        }
      }
    }
    return counts;
  }, [logs]);

  const displayedLogs = useMemo(() => {
    let list = logs;
    if (severityFilter !== "all") {
      const pill = SEVERITY_PILLS.find((p) => p.key === severityFilter);
      if (pill) list = list.filter((l) => pill.test(l.severity_number));
    }
    if (attrFilters.length > 0) {
      list = list.filter((log) => attrFilters.every((f) => matchesLogAttrFilter(log, f, format)));
    }
    if (patternFilter) {
      list = list.filter((log) => {
        if (patternFilter.fingerprint !== null && patternFilter.fingerprint !== undefined) {
          return log.fingerprint === patternFilter.fingerprint;
        }
        return normalizeBodyPattern(formatLogMessage(log.body)) === patternFilter.pattern;
      });
    }
    if (sortOrder === "time_asc") {
      return [...list].sort((a, b) => Number(a.timestamp_unix_nano) - Number(b.timestamp_unix_nano));
    }
    return list;
  }, [logs, severityFilter, attrFilters, patternFilter, sortOrder, format]);

  const filteredSeverityCounts = useMemo(() => {
    const counts: Record<SeverityFilter, number> = {
      all: displayedLogs.length,
      error: 0,
      warn: 0,
      info: 0,
      debug: 0,
    };
    for (const log of displayedLogs) {
      for (const pill of SEVERITY_PILLS) {
        if (pill.key !== "all" && pill.test(log.severity_number)) {
          counts[pill.key]++;
          break;
        }
      }
    }
    return counts;
  }, [displayedLogs]);

  const patternClusters = useMemo(() => clusterLogPatterns(displayedLogs), [displayedLogs]);
  const bufferedTailCount =
    isLive && isTailPaused && pausedTailLogs ? Math.max(0, liveTail.logs.length - pausedTailLogs.length) : 0;

  function addAttrFilter(field: string, value: string, exclude: boolean) {
    setAttrFilters((prev) => {
      if (prev.some((f) => f.field === field && f.value === value && f.exclude === exclude)) {
        return prev;
      }
      return [...prev, { field, value, exclude }];
    });
  }

  function removeAttrFilter(idx: number) {
    setAttrFilters((prev) => prev.filter((_, i) => i !== idx));
  }

  function handleExportCsv() {
    const cols = [...visibleColumns];
    const rows = displayedLogs.map((log) => cols.map((col) => getLogFieldValue(log, col, format)));
    downloadCsv("logs.csv", cols, rows);
  }

  function handleExportJson() {
    const blob = new Blob([JSON.stringify(displayedLogs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "logs.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  function jumpToLatestTail() {
    setIsTailPaused(false);
    setPausedTailLogs(null);
    userScrolledUp.current = false;
    setScrolledAway(false);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  const isFilteredView =
    severityFilter !== "all" ||
    attrFilters.length > 0 ||
    Boolean(userQuery && !serviceName) ||
    Boolean(patternFilter);

  const histogram = useMemo(
    () =>
      !isFilteredView && histogramData?.buckets?.length
        ? histogramFromApi(histogramData.buckets)
        : buildLogHistogram(isFilteredView ? displayedLogs : [], fromMs, toMs),
    [isFilteredView, histogramData, displayedLogs, fromMs, toMs],
  );

  const handlePromote = async () => {
    setSaveStatus("saving");
    try {
      const created = await runtime.dashboards.create(tenantId, {
        name: service ? `Logs for ${service}` : "Promoted log query",
        panels: [
          {
            title: service ? `Logs for ${service}` : "Log search",
            query_kind: "logs",
            service: service || undefined,
            preset: null,
            filters: {
              facets: ["service_name", "severity_number", "environment", "host_id"],
              ...(userQuery ? { query: userQuery } : {}),
              ...(severityFilter !== "all" ? { severity_filter: severityFilter } : {}),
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

  const currentViewConfig: LogViewConfig = {
    query: userQuery,
    severity_filter: severityFilter,
    service: service || null,
    sort_by: sortOrder,
    view_mode: viewMode,
    time_range:
      preset != null ? { mode: "preset", preset } : { mode: "absolute", from_ms: fromMs, to_ms: toMs },
    visible_columns: visibleColumns,
  };

  const handleLoadView = (config: LogViewConfig) => {
    setUserQuery(config.query);
    if (!lockedService) setService(config.service ?? "");
    setSeverityFilter(config.severity_filter as SeverityFilter);
    if (config.sort_by === "time_asc" || config.sort_by === "time_desc") setSortOrder(config.sort_by);
    if (config.view_mode === "list" || config.view_mode === "patterns") setViewMode(config.view_mode);
    if (config.time_range.mode === "preset") {
      setPreset(config.time_range.preset as Parameters<typeof setPreset>[0]);
    } else {
      setCustomRange(config.time_range.from_ms, config.time_range.to_ms);
    }
    applyColumns(normalizeLogColumnKeys(config.visible_columns));
  };

  const hasActiveFilters = Boolean(
    (!lockedService && service) ||
      (userQuery && !serviceName) ||
      severityFilter !== "all" ||
      attrFilters.length > 0 ||
      patternFilter,
  );

  const handleClearFilters = () => {
    if (!lockedService) setService("");
    setUserQuery(serviceName ? initialQuery : null);
    setSeverityFilter("all");
    setAttrFilters([]);
    setPatternFilter(null);
  };

  const activeFacets = useMemo<Record<string, string[]>>(() => {
    const out: Record<string, string[]> = {};
    if (service) out.service = [service];
    if (severityFilter !== "all") out.level = [severityFilter.toUpperCase()];
    for (const f of attrFilters) {
      if (!f.exclude) {
        out[f.field] = [...(out[f.field] ?? []), f.value];
      }
    }
    return out;
  }, [service, severityFilter, attrFilters]);

  return (
    <SignalExplorer
      title="Logs"
      service={service}
      onServiceChange={(s) => {
        setService(s);
      }}
      lockedService={lockedService}
      showHeader={showHeader}
      showPromote={showPromote}
      baseIr={LOG_BASE_IR}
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
            columns={columnOrder.map((key) => ({ key, label: key }))}
            visibleColumns={visibleColumns}
            onToggle={toggleColumn}
            onReorder={reorderColumns}
          />
          <SavedViewsControl tenantId={tenantId} currentConfig={currentViewConfig} onLoad={handleLoadView} />
        </>
      }
      histogram={
        histogramData ? (
          <Histogram
            buckets={histogram}
            categoryOrder={levelOrder}
            categoryColors={levelBarClasses}
            format={(ms) => formatBucketLabel(ms, format)}
            onRangeSelect={setCustomRange}
            onResetZoom={clearCustomRange}
            selectedRange={preset === null ? { fromMs, toMs } : undefined}
            onBucketCountChange={setBucketCount}
            ariaLabel="Log volume histogram"
            title="Logs over time"
            subtitle="Volume"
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
              if (field === "service") {
                setService((prev) => (prev === value ? "" : value));
              } else if (field === "level") {
                const lower = value.toLowerCase();
                const target: SeverityFilter =
                  lower === "error" || lower === "fatal"
                    ? "error"
                    : lower === "warn"
                      ? "warn"
                      : lower === "info"
                        ? "info"
                        : "debug";
                setSeverityFilter((prev) => (prev === target ? "all" : target));
              } else {
                addAttrFilter(field, value, false);
              }
            }}
            onFacetExclude={(field, value) => {
              if (field === "service" && service === value) setService("");
              const mapped =
                field === "service" ? "service.name" : field === "level" ? "severity_number" : field;
              addAttrFilter(mapped, value, true);
            }}
            onCustomAttributeFilter={(field, value) => addAttrFilter(field, value, false)}
            ariaLabel="Log facets"
          />
        ) : undefined
      }
      renderTable={(selectedId, onSelect) => (
        <div className="flex flex-col flex-1 min-h-0 gap-2 overflow-y-auto">
          <section
            className="grid gap-3"
            style={{ gridTemplateColumns: "repeat(4, minmax(100px, 1fr))" }}
            aria-label="Log summary"
          >
            <MetricCard label="Total Logs" value={String(filteredSeverityCounts.all)} tone="info" />
            <MetricCard
              label="Errors"
              value={String(filteredSeverityCounts.error)}
              tone={filteredSeverityCounts.error > 0 ? "bad" : "good"}
            />
            <MetricCard
              label="Warnings"
              value={String(filteredSeverityCounts.warn)}
              tone={filteredSeverityCounts.warn > 0 ? "warn" : "good"}
            />
            <MetricCard label="Info" value={String(filteredSeverityCounts.info)} tone="info" />
          </section>

          {(attrFilters.length > 0 || patternFilter) && (
            <div data-testid="log-attr-filter-chips" className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[var(--muted)]">Attribute filters:</span>
              {patternFilter && (
                <span className="inline-flex items-center gap-1 rounded border border-[var(--brand)] bg-[var(--surface-1)] px-2 py-0.5">
                  <span>pattern={patternFilter.pattern}</span>
                  <button
                    type="button"
                    aria-label="Remove pattern filter"
                    onClick={() => setPatternFilter(null)}
                    className="text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    ×
                  </button>
                </span>
              )}
              {attrFilters.map((f, idx) => (
                <span
                  key={`${f.exclude ? "not" : "eq"}-${f.field}-${f.value}`}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface-1)] px-2 py-0.5"
                >
                  <span>{f.exclude ? `NOT ${f.field}=${f.value}` : `${f.field}=${f.value}`}</span>
                  <button
                    type="button"
                    aria-label={`Remove filter ${f.field}=${f.value}`}
                    onClick={() => removeAttrFilter(idx)}
                    className="text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Severity pills */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <PillFilter
                pills={SEVERITY_PILLS.map((pill) => ({
                  key: pill.key,
                  label: pill.label,
                  count: severityCounts[pill.key],
                  activeColor: SEVERITY_PILL_ACTIVE_COLOR[pill.key],
                }))}
                activeKey={severityFilter}
                onSelect={(key) => setSeverityFilter(key as SeverityFilter)}
                ariaLabel="Filter by severity"
              />
              <button
                type="button"
                onClick={() => {
                  setIsLive((v) => !v);
                  setIsTailPaused(false);
                  setPausedTailLogs(null);
                }}
                className={[
                  "flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold border transition-colors",
                  isLive
                    ? "border-[var(--bad)] text-[var(--bad)]"
                    : "border-[var(--border)] text-[var(--muted)] hover:border-[var(--brand)] hover:text-[var(--text)]",
                ].join(" ")}
                aria-pressed={isLive}
                aria-label={isLive ? "Stop tail mode" : "Start tail mode"}
              >
                {isLive && (
                  <span
                    className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--bad)] motion-safe:animate-pulse"
                    aria-hidden="true"
                  />
                )}
                {isLive ? "Stop" : "Tail"}
              </button>
              {isLive && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (isTailPaused) {
                      setIsTailPaused(false);
                      setPausedTailLogs(null);
                    } else {
                      setPausedTailLogs([...liveTail.logs]);
                      setIsTailPaused(true);
                    }
                  }}
                >
                  {isTailPaused
                    ? bufferedTailCount > 0
                      ? `Resume tail (+${bufferedTailCount} new)`
                      : "Resume tail"
                    : "Pause tail"}
                </Button>
              )}
              {isLive && (isTailPaused || scrolledAway) && (
                <Button variant="secondary" onClick={jumpToLatestTail}>
                  Jump to latest
                </Button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <select
                aria-label="Sort logs"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as LogSortOrder)}
                className="context-pill themed-select"
              >
                <option value="time_desc">Newest first</option>
                <option value="time_asc">Oldest first</option>
              </select>
              <Button
                variant={wrapLines ? "primary" : "secondary"}
                aria-pressed={wrapLines}
                onClick={() => setWrapLines((v) => !v)}
              >
                Wrap lines
              </Button>
              <Button
                variant={viewMode === "list" ? "primary" : "secondary"}
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
              >
                Logs list
              </Button>
              <Button
                variant={viewMode === "patterns" ? "primary" : "secondary"}
                aria-pressed={viewMode === "patterns"}
                onClick={() => setViewMode("patterns")}
              >
                Patterns
              </Button>
              <Button variant="secondary" onClick={handleExportCsv} disabled={displayedLogs.length === 0}>
                Export CSV
              </Button>
              <Button variant="secondary" onClick={handleExportJson} disabled={displayedLogs.length === 0}>
                Export JSON
              </Button>
            </div>
          </div>

          {isLive && userQuery?.trim() && (
            <p className="text-[10px] text-[var(--warn)] px-1">
              NLQ query not applied in tail mode — service and severity filters are active.
            </p>
          )}
          <TablePanel className="flex-1 min-h-[200px] flex flex-col">
            <div ref={scrollContainerRef} className="flex-1 overflow-y-auto min-h-0 flex flex-col">
              {!isLive && isLoading ? (
                <LoadingState>Loading logs…</LoadingState>
              ) : isLive && liveTail.error ? (
                <ErrorState title="Live tail error" description={String(liveTail.error)} />
              ) : !isLive && error ? (
                <ErrorState
                  title="Failed to load logs"
                  description={String(error)}
                  onRetry={() => refetch()}
                />
              ) : displayedLogs.length === 0 ? (
                <EmptyState
                  title={isLive ? "Waiting for logs…" : "No logs found"}
                  description={
                    isLive
                      ? "No log entries since live tail started. New logs will appear automatically."
                      : severityFilter !== "all"
                        ? "No logs match the current filters. Try clearing the search or selecting a different severity."
                        : "No logs in the selected time range. Try widening the time window or checking your service filter."
                  }
                />
              ) : viewMode === "patterns" ? (
                <div data-testid="log-patterns-view" className="p-2">
                  <table className="data-table" aria-label="Log patterns">
                    <thead>
                      <tr>
                        <th>Count</th>
                        <th>Share</th>
                        <th>Severity</th>
                        <th>Pattern</th>
                      </tr>
                    </thead>
                    <tbody>
                      {patternClusters.map((cluster) => (
                        <tr key={cluster.key} className="modern-table-row">
                          <td className="tabular-nums font-mono">{cluster.count}</td>
                          <td className="tabular-nums font-mono">{cluster.percentage.toFixed(1)}%</td>
                          <td>{otelSeverity(cluster.severityNumber).label}</td>
                          <td className="font-mono text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setPatternFilter(cluster);
                                setViewMode("list");
                              }}
                              className="text-left text-[var(--brand)] hover:underline"
                            >
                              {cluster.pattern}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  <LogResultsTable
                    logs={displayedLogs}
                    selectedLogId={selectedId ?? undefined}
                    onSelectLog={(id) => onSelect(id)}
                    timeFormat={format}
                    visibleColumns={visibleColumns}
                    wrapLines={wrapLines}
                    ariaLabel={tableAriaLabel}
                  />
                  {isCapped && (
                    <p className="px-3 py-2 text-xs text-[var(--muted)] border-t border-[var(--border)]">
                      Showing {ROW_LIMIT} results — narrow the time range or add filters to see fewer.
                    </p>
                  )}
                  {isLive && liveTail.logs.length >= 500 && (
                    <p className="px-3 py-2 text-xs text-[var(--muted)] border-t border-[var(--border)]">
                      Showing last 500 live log rows.
                    </p>
                  )}
                </>
              )}
            </div>
          </TablePanel>
        </div>
      )}
      renderPanel={(selectedId, onClose) => {
        const log = logs.find((l) => l.log_id === selectedId);
        return log ? (
          <LogContextSidebar
            log={log}
            format={format}
            onClose={onClose}
            visibleColumns={visibleColumns}
            onToggleColumn={toggleColumn}
            onAddFilter={addAttrFilter}
          />
        ) : null;
      }}
    />
  );
}

function LogContextSidebar({
  log,
  format,
  onClose,
  visibleColumns,
  onToggleColumn,
  onAddFilter,
}: {
  log: LogRecord;
  format: import("../lib/timeDisplay").TimeFormat;
  onClose: () => void;
  visibleColumns: string[];
  onToggleColumn: (key: string) => void;
  onAddFilter: (field: string, value: string, exclude: boolean) => void;
}) {
  const [showSurrounding, setShowSurrounding] = useState(false);
  const entries = logContextEntries(log, format);
  const badges = infraLinks(log.resource_attributes ?? {});
  const structuredJson = JSON.stringify(
    {
      body: log.body,
      attributes: log.attributes ?? {},
      resource_attributes: log.resource_attributes ?? {},
    },
    null,
    2,
  );

  return (
    <aside
      aria-label="Selected log context"
      className="w-full max-h-[calc(100vh-120px)] overflow-y-auto border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Selected Log</div>
          <h2 className="m-0 text-base font-bold text-[var(--text-strong)]">Context Properties</h2>
        </div>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="mb-3">
        <Button
          variant="secondary"
          aria-expanded={showSurrounding}
          onClick={() => setShowSurrounding((v) => !v)}
        >
          View surrounding logs
        </Button>
      </div>
      {showSurrounding && (
        <div className="mb-3">
          <LogContextView logId={log.log_id} onClose={() => setShowSurrounding(false)} />
        </div>
      )}
      <dl className="grid grid-cols-[minmax(88px,45%)_1fr] gap-x-3 gap-y-2 text-xs">
        {entries.map(([key, value]) => (
          <DlRow
            key={key}
            label={key}
            copyValue={value}
            onFilter={(exclude) => onAddFilter(key, value, exclude)}
            onToggleColumn={() => onToggleColumn(key)}
            columnVisible={visibleColumns.includes(key)}
          >
            {key === "trace_id" && log.trace_id ? (
              <Link
                to="/traces/$traceId"
                params={{ traceId: log.trace_id }}
                className="text-[var(--brand)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {value}
              </Link>
            ) : key === "span_id" && log.trace_id ? (
              <Link
                to="/traces/$traceId"
                params={{ traceId: log.trace_id }}
                search={log.span_id ? { spanId: log.span_id } : undefined}
                title="View parent trace"
                className="text-[var(--brand)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {value}
              </Link>
            ) : (
              value
            )}
          </DlRow>
        ))}
      </dl>
      <details className="mt-4 text-xs">
        <summary className="cursor-pointer font-semibold text-[var(--text)]">JSON / Structured</summary>
        <div className="relative mt-2">
          <pre className="max-h-60 overflow-auto border border-[var(--border)] bg-[var(--surface-inset)] p-2 pr-6 font-mono text-[11px]">
            {structuredJson}
          </pre>
          <CopyButton
            value={structuredJson}
            label="Copy structured JSON"
            className="absolute right-1 top-1"
          />
        </div>
      </details>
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

function histogramFromApi(buckets: ApiHistogramBucket[]): HistogramBucket<OTelLevel>[] {
  return buckets.map((b) => {
    const categories = emptyLevels();
    let total = 0;
    for (const [sev, count] of Object.entries(b.counts)) {
      const level = otelSeverity(Number(sev)).label;
      categories[level] += count;
      total += count;
    }
    return { startMs: b.start_ms, endMs: b.end_ms, total, categories };
  });
}

export function buildLogHistogram(
  logs: LogRecord[],
  fromMs: number,
  toMs: number,
): HistogramBucket<OTelLevel>[] {
  const bucketCount = 30;
  const rangeMs = Math.max(1, toMs - fromMs);
  const bucketMs = rangeMs / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, i) => ({
    startMs: fromMs + i * bucketMs,
    endMs: fromMs + (i + 1) * bucketMs,
    total: 0,
    categories: emptyLevels(),
  }));
  for (const log of logs) {
    const ms = Number(log.timestamp_unix_nano) / 1_000_000;
    if (!Number.isFinite(ms)) continue;
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ms - fromMs) / bucketMs)));
    const level = otelSeverity(log.severity_number).label;
    buckets[idx].total += 1;
    buckets[idx].categories[level] += 1;
  }
  return buckets;
}

function emptyLevels(): Record<OTelLevel, number> {
  return { TRACE: 0, DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0, FATAL: 0 };
}

export { otelSeverity, formatLogMessage } from "../utils/logFormatting";
