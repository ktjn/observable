import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useGlobalServiceFilter } from "../hooks/useGlobalServiceFilter";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LogRecord, LogHistogramBucket as ApiHistogramBucket, LogHistogramResponse } from "../api/logs";
import type { NlqIrLike } from "../features/nlq/queryFilters";
import { useRuntime } from "../hooks/useRuntime";
import { infraLinks } from "../utils/infraLinks";
import { formatBucketLabel } from "../utils/formatBucketLabel";
import { type OTelLevel, otelSeverity } from "../utils/logFormatting";
import { DEFAULT_LOG_COLUMNS, logContextEntries, normalizeLogColumnKeys } from "../utils/logContext";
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

export type LogExplorerProps = {
  initialService?: string;
  lockedService?: boolean;
  showHeader?: boolean;
  showServiceColumn?: boolean;
  showPromote?: boolean;
  tableAriaLabel?: string;
  /** When set, pre-filters logs to this service. */
  serviceName?: string;
};

export default function LogSearch() {
  const { service } = useGlobalServiceFilter();
  return <LogExplorer initialService={service ?? ""} />;
}

export function LogExplorer({
  initialService = "",
  lockedService = false,
  showHeader = true,
  showServiceColumn = true,
  showPromote = true,
  tableAriaLabel,
  serviceName,
}: LogExplorerProps) {
  const { format } = useTimeDisplay();
  const { preset, fromMs, toMs, setPreset, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();

  // userQuery is the raw text (NLQ or raw IR JSON) submitted by the user.
  // When serviceName is provided, initialise with a pre-set service filter IR.
  const initialQuery = serviceName
    ? JSON.stringify({
        ...LOG_BASE_IR,
        filters: [{ field: "service_name", op: "=", value: serviceName }],
      })
    : null;

  const [userQuery, setUserQuery] = useState<string | null>(initialQuery);
  const [service, setService] = useState(initialService);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");

  useEffect(() => {
    setService(initialService);
  }, [initialService]);

  const from = String(BigInt(Math.floor(fromMs)) * 1_000_000n);
  const to = String(BigInt(Math.floor(toMs)) * 1_000_000n);
  const [bucketCount, setBucketCount] = useState(60);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [isLive, setIsLive] = useState(false);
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
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const queryClient = useQueryClient();
  const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["logs", "nlq", tenantId, service, userQuery, fromMs, toMs],
    queryFn: async () => {
      const response = await runtime.nlq.execute(tenantId, {
        base_ir: {
          ...LOG_BASE_IR,
          filters: service ? [{ field: "service_name", op: "=", value: service }] : [],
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
    severityMin: SEVERITY_MIN[severityFilter],
    enabled: isLive,
    pushActive: subscription.status === "live",
  });

  useEffect(() => {
    liveTailRefreshRef.current = liveTail.refresh;
  }, [liveTail.refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: logs.length is the trigger that autoscrolls when new rows land; the body only touches refs
  useEffect(() => {
    if (!isLive || userScrolledUp.current) return;
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [liveTail.logs.length, isLive]);

  const rawLogs = useMemo(() => {
    if (isLive) return liveTail.logs;
    const rows = data ?? [];
    if (!service) return rows;
    return rows.filter((log) => !log.service_name || log.service_name === service);
  }, [isLive, liveTail.logs, data, service]);
  const logs = isLive ? liveTail.logs : rawLogs.slice(0, ROW_LIMIT);
  const isCapped = !isLive && rawLogs.length >= ROW_LIMIT;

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
    if (severityFilter === "all") return logs;
    const pill = SEVERITY_PILLS.find((p) => p.key === severityFilter);
    return pill ? logs.filter((l) => pill.test(l.severity_number)) : logs;
  }, [logs, severityFilter]);

  const histogram = useMemo(
    () =>
      histogramData?.buckets?.length
        ? histogramFromApi(histogramData.buckets)
        : buildLogHistogram([], fromMs, toMs),
    [histogramData, fromMs, toMs],
  );

  const handlePromote = async () => {
    setSaveStatus("saving");
    try {
      await runtime.dashboards.create(tenantId, {
        name: service ? `Logs for ${service}` : "Promoted log query",
        panels: [
          {
            title: service ? `Logs for ${service}` : "Log search",
            query_kind: "logs",
            service: service || undefined,
            preset: null,
            filters: { facets: ["service_name", "severity_number", "environment", "host_id"] },
          },
        ],
      });
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    }
  };

  const currentViewConfig: LogViewConfig = {
    query: userQuery,
    severity_filter: severityFilter,
    time_range:
      preset != null ? { mode: "preset", preset } : { mode: "absolute", from_ms: fromMs, to_ms: toMs },
    visible_columns: visibleColumns,
  };

  const handleLoadView = (config: LogViewConfig) => {
    setUserQuery(config.query);
    setService("");
    setSeverityFilter(config.severity_filter as SeverityFilter);
    if (config.time_range.mode === "preset") {
      setPreset(config.time_range.preset as Parameters<typeof setPreset>[0]);
    } else {
      setCustomRange(config.time_range.from_ms, config.time_range.to_ms);
    }
    applyColumns(normalizeLogColumnKeys(config.visible_columns));
  };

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
      onQuerySubmit={(text) => {
        setUserQuery(text || null);
        setService("");
      }}
      saveStatus={saveStatus}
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
      renderTable={(selectedId, onSelect) => (
        <div className="flex flex-col flex-1 min-h-0 gap-2 overflow-y-auto">
          <section
            className="grid gap-3"
            style={{ gridTemplateColumns: "repeat(4, minmax(100px, 1fr))" }}
            aria-label="Log summary"
          >
            <MetricCard label="Total Logs" value={String(severityCounts.all)} tone="info" />
            <MetricCard
              label="Errors"
              value={String(severityCounts.error)}
              tone={severityCounts.error > 0 ? "bad" : "good"}
            />
            <MetricCard
              label="Warnings"
              value={String(severityCounts.warn)}
              tone={severityCounts.warn > 0 ? "warn" : "good"}
            />
            <MetricCard label="Info" value={String(severityCounts.info)} tone="info" />
          </section>

          {/* Severity pills */}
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
              onClick={() => setIsLive((v) => !v)}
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
          </div>

          {isLive && userQuery?.trim() && (
            <p className="text-[10px] text-[var(--warn)] px-1">
              NLQ query not applied in tail mode — service and severity filters are active.
            </p>
          )}
          <TablePanel className="flex-1 min-h-[200px] flex flex-col">
            <div ref={scrollContainerRef} className="flex-1 overflow-y-auto min-h-0">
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
              ) : (
                <>
                  <LogResultsTable
                    logs={displayedLogs}
                    selectedLogId={selectedId ?? undefined}
                    onSelectLog={(id) => onSelect(id)}
                    timeFormat={format}
                    visibleColumns={visibleColumns}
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
}: {
  log: LogRecord;
  format: import("../lib/timeDisplay").TimeFormat;
  onClose: () => void;
  visibleColumns: string[];
  onToggleColumn: (key: string) => void;
}) {
  const entries = logContextEntries(log, format);
  const badges = infraLinks(log.resource_attributes ?? {});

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
      <dl className="grid grid-cols-[minmax(88px,45%)_1fr] gap-x-3 gap-y-2 text-xs">
        {entries.map(([key, value]) => (
          <DlRow
            key={key}
            label={key}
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
                title="View parent trace"
                className="text-[var(--brand)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                {value}
              </Link>
            ) : (
              value
            )}
            <CopyButton value={value} label={`Copy ${key}`} />
          </DlRow>
        ))}
      </dl>
      {badges.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {badges.map((link) => {
            const parts = link.href.replace(/^\/infrastructure\//, "").split("/");
            const entityType = parts[0] ?? "";
            const entityId = decodeURIComponent(parts.slice(1).join("/"));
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
  const rangeMs = toMs - fromMs;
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
