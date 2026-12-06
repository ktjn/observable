/** biome-ignore-all lint/suspicious/noArrayIndexKey: these tables render query
 * result frames. The rows carry no domain identity, position is their identity
 * (one column literally renders the 1-based rank), the whole frame is replaced
 * on every query, and the rows hold no state that could be mismatched.
 */
/**
 * VisualizationPanel — auto-selects rendering based on VisualizationFrame.frame_type.
 *
 * Drives all rendering from the frame contract fields (x_field, y_field, field_roles, data)
 * as per ADR-021 §VisualizationFrame Contract. No chart library required.
 */
import { useState } from "react";
import type { VisualizationFrame } from "../../api/nlq";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatTimestamp } from "../../utils/formatTimestamp";
import { CopyableText } from "../../components/ui/copy-button";
import { TimeSeriesGraph, type TimeSeriesSeries } from "../../components/ui/time-series-graph";

interface Props {
  frame: VisualizationFrame;
}

const CHARTABLE_FRAME_TYPES = new Set(["timeseries", "histogram", "topk", "distribution"]);

const SERIES_COLORS = [
  "var(--ds-color-data-series-1)",
  "var(--ds-color-data-series-2)",
  "var(--ds-color-data-series-3)",
  "var(--ds-color-data-series-4)",
  "var(--ds-color-data-series-5)",
  "var(--ds-color-data-series-6)",
  "var(--ds-color-data-series-7)",
  "var(--ds-color-data-series-8)",
];

export function VisualizationPanel({ frame }: Props) {
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart");

  if (frame.data.length === 0) {
    return (
      <div className="py-8 text-center text-[var(--muted)]" data-testid="viz-empty">
        No data returned for this query.
      </div>
    );
  }

  const supportsChart = CHARTABLE_FRAME_TYPES.has(frame.frame_type);
  const effectiveMode = supportsChart ? viewMode : "table";

  return (
    <div data-testid="viz-panel" data-frame-type={frame.frame_type} className="space-y-2">
      {supportsChart && (
        <div className="flex justify-end gap-1">
          <button
            type="button"
            aria-pressed={effectiveMode === "chart"}
            onClick={() => setViewMode("chart")}
            className={`rounded border px-2 py-0.5 text-xs ${
              effectiveMode === "chart"
                ? "border-[var(--brand)] bg-[var(--brand-bg)] font-semibold text-[var(--text-strong)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]"
            }`}
          >
            Chart
          </button>
          <button
            type="button"
            aria-pressed={effectiveMode === "table"}
            onClick={() => setViewMode("table")}
            className={`rounded border px-2 py-0.5 text-xs ${
              effectiveMode === "table"
                ? "border-[var(--brand)] bg-[var(--brand-bg)] font-semibold text-[var(--text-strong)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]"
            }`}
          >
            Table
          </button>
        </div>
      )}
      {renderFrame(frame, effectiveMode)}
    </div>
  );
}

function renderFrame(frame: VisualizationFrame, mode: "chart" | "table") {
  switch (frame.frame_type) {
    case "timeseries":
      return mode === "chart" ? <TimeseriesChart frame={frame} /> : <TimeseriesTable frame={frame} />;
    case "histogram":
      return mode === "chart" ? <HistogramChart frame={frame} /> : <HistogramTable frame={frame} />;
    case "topk":
      return mode === "chart" ? <TopkChart frame={frame} /> : <TopkTable frame={frame} />;
    case "distribution":
      return mode === "chart" ? <DistributionCards frame={frame} /> : <DistributionTable frame={frame} />;
    case "table":
    default:
      return <GenericTable frame={frame} />;
  }
}

function parseBucketTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw > 1e15) return Math.floor(raw / 1_000_000);
    if (raw > 0 && raw < 1e11) return Math.round(raw * 1000);
    return raw;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hhmm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (hhmm) {
    const now = new Date();
    return Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      Number(hhmm[1]),
      Number(hhmm[2]),
      Number(hhmm[3] ?? 0),
    );
  }

  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}${/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed) ? "" : "Z"}`
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function TimeseriesChart({ frame }: Props) {
  const xField = frame.x_field ?? "bucket";
  const yField = frame.y_field ?? "value";
  const seriesField = frame.series_field ?? null;

  const grouped = new Map<string, Array<{ timestampMs: number; value: number | null }>>();
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;
  let hasNumericPoint = false;

  for (const row of frame.data) {
    const ts = parseBucketTimestampMs(row[xField]);
    if (ts === null) continue;
    const rawVal = row[yField];
    const numVal = rawVal === null || rawVal === undefined ? null : Number(rawVal);
    const value = numVal !== null && Number.isFinite(numVal) ? numVal : null;
    if (value !== null) hasNumericPoint = true;
    minTs = Math.min(minTs, ts);
    maxTs = Math.max(maxTs, ts);
    const key = seriesField ? String(row[seriesField] ?? "default") : yField;
    const list = grouped.get(key) ?? [];
    list.push({ timestampMs: ts, value });
    grouped.set(key, list);
  }

  if (!hasNumericPoint || !Number.isFinite(minTs)) {
    return <TimeseriesTable frame={frame} />;
  }

  const series: TimeSeriesSeries[] = Array.from(grouped.entries()).map(([key, points], idx) => ({
    key,
    label: key,
    color: SERIES_COLORS[idx % SERIES_COLORS.length],
    unit: frame.unit ?? undefined,
    formatY: (v) => formatValue(v),
    points: [...points].sort((a, b) => a.timestampMs - b.timestampMs),
  }));

  const rangeStartMs = minTs;
  const rangeEndMs = maxTs > minTs ? maxTs : minTs + 60_000;

  return (
    <div data-testid="timeseries-chart">
      <TimeSeriesGraph
        series={series}
        rangeStartMs={rangeStartMs}
        rangeEndMs={rangeEndMs}
        height={180}
        title={frame.nlq_ir.metric ?? undefined}
        ariaLabel="Query result time series chart"
      />
    </div>
  );
}

function HistogramChart({ frame }: Props) {
  const xField = frame.x_field ?? "bound";
  const yField = frame.y_field ?? "count";
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const items = frame.data.map((row) => ({
    label: formatValue(row[xField]),
    count: Math.max(0, Number(row[yField] ?? 0) || 0),
  }));
  const maxCount = Math.max(1, ...items.map((item) => item.count));
  const width = 400;
  const plotHeight = 96;
  const barWidth = width / Math.max(1, items.length);

  return (
    <div
      data-testid="histogram-chart"
      className="relative border border-[var(--border)] bg-[var(--surface)] p-3"
    >
      <div className="relative">
        <svg
          width="100%"
          height={plotHeight + 20}
          viewBox={`0 0 ${width} ${plotHeight + 20}`}
          aria-label="Query result histogram chart"
        >
          {[0.25, 0.5, 0.75].map((r) => (
            <line
              key={r}
              x1={0}
              y1={plotHeight * r}
              x2={width}
              y2={plotHeight * r}
              stroke="var(--border)"
              strokeWidth={0.5}
            />
          ))}
          {items.map((item, i) => {
            const barH = item.count > 0 ? Math.max(2, (item.count / maxCount) * plotHeight) : 0;
            const x = i * barWidth;
            const w = Math.max(2, barWidth - 4);
            return (
              <g key={i}>
                <rect x={x + 2} y={plotHeight - barH} width={w} height={barH} fill="var(--brand)" rx={1} />
                <text
                  x={x + barWidth / 2}
                  y={plotHeight + 13}
                  fontSize={9}
                  fill="var(--muted)"
                  textAnchor="middle"
                >
                  {item.label}
                </text>
              </g>
            );
          })}
          <text x={4} y={10} fontSize={10} fill="var(--muted)" textAnchor="start">
            {maxCount}
          </text>
        </svg>
        <div
          className="absolute inset-x-0 top-0 grid"
          style={{
            height: plotHeight,
            gridTemplateColumns: `repeat(${Math.max(1, items.length)}, minmax(0, 1fr))`,
          }}
        >
          {items.map((item, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Bucket <= ${item.label}: ${item.count}`}
              className="h-full w-full cursor-default border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)]"
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              onFocus={() => setHoveredIdx(i)}
              onBlur={() => setHoveredIdx(null)}
            />
          ))}
        </div>
      </div>
      {hoveredIdx !== null && items[hoveredIdx] && (
        <div className="pointer-events-none mt-1 font-mono text-xs text-[var(--text)]">
          Bucket ≤ {items[hoveredIdx].label}: {items[hoveredIdx].count}
        </div>
      )}
    </div>
  );
}

function TopkChart({ frame }: Props) {
  const labelField = frame.x_field ?? "service_name";
  const valueField = frame.y_field ?? "avg_value";
  const unit = frame.unit ? ` ${frame.unit}` : "";
  const values = frame.data.map((row) => Math.max(0, Number(row[valueField] ?? 0) || 0));
  const maxValue = Math.max(1, ...values);

  return (
    <div
      data-testid="topk-chart"
      className="grid gap-2 border border-[var(--border)] bg-[var(--surface)] p-3"
    >
      {frame.data.map((row, i) => {
        const val = values[i];
        const pct = val > 0 ? Math.max(2, Math.round((val / maxValue) * 100)) : 0;
        return (
          <div key={i} className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-2 text-xs">
            <span className="font-mono text-[var(--muted)]">#{i + 1}</span>
            <div className="grid gap-1">
              <div className="truncate font-medium text-[var(--text)]">{String(row[labelField] ?? "—")}</div>
              <div className="h-2 w-full rounded bg-[var(--surface-inset)]">
                <div className="h-2 rounded bg-[var(--brand)]" style={{ width: `${pct}%` }} />
              </div>
            </div>
            <span className="font-mono font-semibold text-[var(--text-strong)]">
              {formatValue(row[valueField])}
              {unit}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function DistributionCards({ frame }: Props) {
  const stats = frame.data.length > 0 ? Object.keys(frame.data[0]) : [];
  const unit = frame.unit ? ` ${frame.unit}` : "";

  return (
    <div
      data-testid="distribution-cards"
      className="grid gap-2"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}
    >
      {frame.data.flatMap((row, i) =>
        stats.map((stat) => (
          <div
            key={`${i}-${stat}`}
            className="rounded border border-[var(--border)] bg-[var(--surface)] p-2.5"
          >
            <div className="text-[11px] uppercase tracking-wide text-[var(--muted)]">
              {formatPercentileLabel(stat)}
            </div>
            <div className="mt-1 font-mono text-base font-bold text-[var(--text-strong)]">
              {formatValue(row[stat])}
              {row[stat] !== null && row[stat] !== undefined && !Number.isNaN(Number(row[stat])) ? unit : ""}
            </div>
          </div>
        )),
      )}
    </div>
  );
}

function TimeseriesTable({ frame }: Props) {
  const xField = frame.x_field ?? "bucket";
  const yField = frame.y_field ?? "value";
  const seriesField = frame.series_field ?? null;
  const unit = frame.unit ? ` [${frame.unit}]` : "";

  return (
    <table className="w-full text-sm border-collapse" data-testid="timeseries-table">
      <thead>
        <tr className="border-b border-[var(--border)]">
          <th className="py-1 pr-4 text-left font-medium">Time bucket</th>
          {seriesField && <th className="py-1 pr-4 text-left font-medium">{seriesField}</th>}
          <th className="py-1 text-right font-medium">
            {yField}
            {unit}
          </th>
        </tr>
      </thead>
      <tbody>
        {frame.data.map((row, i) => (
          <tr key={i} className="border-b border-[var(--border)]">
            <td className="py-1 pr-4 text-[var(--muted)]">{String(row[xField] ?? "—")}</td>
            {seriesField && <td className="py-1 pr-4">{String(row[seriesField] ?? "—")}</td>}
            <td className="py-1 text-right font-mono">{formatValue(row[yField])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function HistogramTable({ frame }: Props) {
  const xField = frame.x_field ?? "bound";
  const yField = frame.y_field ?? "count";
  const maxCount = Math.max(...frame.data.map((r) => Number(r[yField] ?? 0)), 1);

  return (
    <table className="w-full text-sm border-collapse" data-testid="histogram-table">
      <thead>
        <tr className="border-b border-[var(--border)]">
          <th className="py-1 pr-4 text-left font-medium">Bucket (≤)</th>
          <th className="py-1 text-right font-medium">Count</th>
          <th className="py-1 pl-4 text-left font-medium">Distribution</th>
        </tr>
      </thead>
      <tbody>
        {frame.data.map((row, i) => {
          const count = Number(row[yField] ?? 0);
          const barWidth = Math.round((count / maxCount) * 100);
          return (
            <tr key={i} className="border-b border-[var(--border)]">
              <td className="py-1 pr-4 font-mono">{formatValue(row[xField])}</td>
              <td className="py-1 text-right font-mono">{count}</td>
              <td className="py-1 pl-4">
                <div
                  className="h-3 rounded-sm bg-[var(--brand)]"
                  style={{ width: `${barWidth}%`, minWidth: count > 0 ? "2px" : "0" }}
                  aria-hidden="true"
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function TopkTable({ frame }: Props) {
  const labelField = frame.x_field ?? "service_name";
  const valueField = frame.y_field ?? "avg_value";
  const unit = frame.unit ? ` [${frame.unit}]` : "";

  return (
    <table className="w-full text-sm border-collapse" data-testid="topk-table">
      <thead>
        <tr className="border-b border-[var(--border)]">
          <th className="py-1 pr-4 text-left font-medium">Rank</th>
          <th className="py-1 pr-4 text-left font-medium">{labelField}</th>
          <th className="py-1 text-right font-medium">Avg{unit}</th>
        </tr>
      </thead>
      <tbody>
        {frame.data.map((row, i) => (
          <tr key={i} className="border-b border-[var(--border)]">
            <td className="py-1 pr-4 text-[var(--muted)]">#{i + 1}</td>
            <td className="py-1 pr-4">{String(row[labelField] ?? "—")}</td>
            <td className="py-1 text-right font-mono">{formatValue(row[valueField])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DistributionTable({ frame }: Props) {
  const unit = frame.unit ? ` [${frame.unit}]` : "";
  const stats = frame.data.length > 0 ? Object.keys(frame.data[0]) : [];

  return (
    <table className="w-full text-sm border-collapse" data-testid="distribution-table">
      <thead>
        <tr className="border-b border-[var(--border)]">
          <th className="py-1 pr-8 text-left font-medium">Stat</th>
          <th className="py-1 text-right font-medium">Value{unit}</th>
        </tr>
      </thead>
      <tbody>
        {frame.data.flatMap((row, i) =>
          stats.map((stat) => (
            <tr key={`${i}-${stat}`} className="border-b border-[var(--border)]">
              <td className="py-1 pr-8 font-medium">{formatPercentileLabel(stat)}</td>
              <td className="py-1 text-right font-mono">{formatValue(row[stat])}</td>
            </tr>
          )),
        )}
      </tbody>
    </table>
  );
}

// ── Generic table ─────────────────────────────────────────────────────────────

/** Human-readable labels for well-known signal field names. */
const COLUMN_LABEL: Record<string, string> = {
  // Timestamps — always pinned first; see TIMESTAMP_COLS
  timestamp_unix_nano: "Occurred Time",
  observed_timestamp_unix_nano: "Observed Time",
  start_time_unix_nano: "Start Time",
  end_time_unix_nano: "End Time",
  last_seen_unix_nano: "Last Seen",
  event_time_unix_nano: "Occurred Time",
  // Logs
  body: "Message",
  severity_text: "Severity",
  severity_number: "Sev#",
  service_name: "Service",
  log_id: "Log ID",
  trace_id: "Trace ID",
  span_id: "Span ID",
  resource_attributes: "Resources",
  tenant_id: "Tenant",
  // Traces
  operation_name: "Operation",
  duration_ns: "Duration (ns)",
  duration_ms: "Duration (ms)",
  status_code: "Status",
  root_service: "Service",
  root_operation: "Operation",
  span_count: "Spans",
  // Infrastructure
  entity_type: "Type",
  entity_id: "Entity ID",
  display_name: "Entity",
  environment: "Environment",
  health_state: "Health",
  parent_display_name: "Parent",
  related_services: "Services",
  error_rate: "Error Rate",
  restart_count: "Restarts",
  cpu_usage: "CPU",
  memory_usage: "Memory",
  // Metrics / general
  metric_name: "Metric",
  bucket: "Time bucket",
  value: "Value",
  avg_value: "Avg value",
};

/**
 * Parse a ClickHouse DateTime64 string ("YYYY-MM-DD HH:MM:SS[.frac]", UTC) into a
 * synthetic nanosecond string compatible with formatTimestamp().
 */
function parseCHDatetime(val: string): string {
  const [datePart = "", timePart = ""] = val.split(" ");
  const [hmsPart = "00:00:00", fracStr = ""] = timePart.split(".");
  const [yyyy = "1970", mo = "1", dd = "1"] = datePart.split("-");
  const [hh = "0", min = "0", sec = "0"] = hmsPart.split(":");
  const fracPadded = fracStr.padEnd(9, "0").slice(0, 9);
  const fracMs = +fracPadded.slice(0, 3);
  const epochMs = Date.UTC(+yyyy, +mo - 1, +dd, +hh, +min, +sec) + fracMs;
  // Concat epochMs + sub-ms digits → formatTimestamp reads ms via /1e6, subMs via slice(-6)
  return `${epochMs}${fracPadded.slice(3)}`;
}

/** Columns that contain nanosecond timestamps and should be formatted via formatTimestamp. */
const TIMESTAMP_COLS = new Set([
  "timestamp_unix_nano",
  "observed_timestamp_unix_nano",
  "start_time_unix_nano",
  "end_time_unix_nano",
  "last_seen_unix_nano",
  "event_time_unix_nano",
]);

/** Columns holding opaque identifiers users typically paste elsewhere — get a copy affordance. */
const ID_COLS = new Set(["log_id", "trace_id", "span_id", "entity_id", "tenant_id"]);

/** Sort columns so that timestamp fields come first, then the rest in backend order. */
function sortColumns(cols: string[]): string[] {
  const ts = cols.filter((c) => TIMESTAMP_COLS.has(c));
  const rest = cols.filter((c) => !TIMESTAMP_COLS.has(c));
  return [...ts, ...rest];
}

function GenericTable({ frame }: Props) {
  const { format } = useTimeDisplay();
  if (frame.data.length === 0) return null;
  const cols = sortColumns(Object.keys(frame.data[0]));

  return (
    <div className="overflow-x-auto" data-testid="generic-table">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="border-b border-[var(--border)]">
            {cols.map((c) => (
              <th key={c} className="py-1 pr-4 text-left font-medium whitespace-nowrap">
                {COLUMN_LABEL[c] ?? c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {frame.data.map((row, i) => (
            <tr key={i} className="border-b border-[var(--border)]">
              {cols.map((c) => (
                <td key={c} className="py-1 pr-4 font-mono whitespace-nowrap">
                  {TIMESTAMP_COLS.has(c) && row[c] != null ? (
                    formatTimestamp(
                      typeof row[c] === "string" && (row[c] as string).includes(" ")
                        ? parseCHDatetime(row[c] as string)
                        : (row[c] as string | number),
                      format,
                    )
                  ) : ID_COLS.has(c) && row[c] != null ? (
                    <CopyableText value={formatValue(row[c])} label={`Copy ${COLUMN_LABEL[c] ?? c}`} />
                  ) : (
                    formatValue(row[c])
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") {
    if (isNaN(v)) return "—";
    return v % 1 === 0 ? v.toString() : v.toFixed(3);
  }
  return String(v);
}

function formatPercentileLabel(key: string): string {
  // Named aliases.
  const named: Record<string, string> = {
    median: "median",
    average: "average",
    mean: "mean",
    min: "min",
    max: "max",
    // Legacy aliases from old SQL templates.
    min_val: "min",
    max_val: "max",
    p50: "p50 (median)",
  };
  if (named[key]) return named[key];
  // p{N} — display as-is.
  if (/^p\d+$/.test(key)) return key;
  return key;
}
