import type { MetricCatalogEntry, MetricPoint } from "../../api/metrics";
import type { SeriesAggregation, TimeSeriesPoint } from "../../components/ui/time-series-graph";

export type MetricAggregationMode = "auto" | "raw" | "rate" | "avg" | "sum" | "min" | "max";
export type ResolvedMetricAggregation = "raw" | "rate" | "avg" | "sum" | "min" | "max";

export const METRIC_SERIES_COLORS: readonly string[] = [
  "var(--ds-color-data-series-1)",
  "var(--ds-color-data-series-2)",
  "var(--ds-color-data-series-3)",
  "var(--ds-color-data-series-4)",
  "var(--ds-color-data-series-5)",
  "var(--ds-color-data-series-6)",
  "var(--ds-color-data-series-7)",
  "var(--ds-color-data-series-8)",
];

export interface TransformedMetricResult {
  resolvedAggregation: SeriesAggregation;
  effectiveUnit: string | undefined;
  seriesPoints: TimeSeriesPoint[];
  inWindowCount: number;
  totalPointCount: number;
  dataBoundsMs: { minMs: number; maxMs: number } | null;
}

export interface SeriesStats {
  latest: number | null;
  avg: number | null;
  min: number | null;
  max: number | null;
  deltaPct: number | null;
  count: number;
}

export function extractPointValue(point: MetricPoint, metricType: string): number | null {
  if (
    metricType.toLowerCase() === "histogram" &&
    (point.value_double == null || point.value_double === 0) &&
    point.histogram_count != null &&
    point.histogram_count > 0 &&
    point.histogram_sum != null &&
    Number.isFinite(point.histogram_sum)
  ) {
    return point.histogram_sum / point.histogram_count;
  }
  if (typeof point.value_double === "number" && Number.isFinite(point.value_double)) {
    return point.value_double;
  }
  if (typeof point.value_int === "number" && Number.isFinite(point.value_int)) {
    return point.value_int;
  }
  return null;
}

function isCounterLike(metric: Pick<MetricCatalogEntry, "metric_type" | "is_monotonic">): boolean {
  const t = metric.metric_type.toLowerCase();
  return t === "counter" || (t === "sum" && metric.is_monotonic !== false);
}

export function resolveAggregation(
  mode: MetricAggregationMode,
  metric: Pick<MetricCatalogEntry, "metric_type" | "is_monotonic">,
  inWindowPointCount: number,
): ResolvedMetricAggregation {
  if (mode !== "auto") return mode;
  if (isCounterLike(metric)) {
    return inWindowPointCount >= 2 ? "rate" : "raw";
  }
  if (metric.metric_type.toLowerCase() === "histogram") {
    return inWindowPointCount >= 2 ? "avg" : "raw";
  }
  return "raw";
}

interface NumericSample {
  timestampMs: number;
  value: number;
}

export function transformMetricPoints(
  points: MetricPoint[],
  metric: Pick<MetricCatalogEntry, "metric_type" | "is_monotonic" | "unit">,
  rangeStartMs: number,
  rangeEndMs: number,
  mode: MetricAggregationMode,
): TransformedMetricResult {
  const numericPoints: NumericSample[] = [];
  for (const p of points) {
    const timestampMs = Number(p.time_unix_nano) / 1_000_000;
    const value = extractPointValue(p, metric.metric_type);
    if (Number.isFinite(timestampMs) && value !== null && Number.isFinite(value)) {
      numericPoints.push({ timestampMs, value });
    }
  }
  numericPoints.sort((a, b) => a.timestampMs - b.timestampMs);

  const totalPointCount = numericPoints.length;
  const dataBoundsMs =
    totalPointCount > 0
      ? { minMs: numericPoints[0].timestampMs, maxMs: numericPoints[totalPointCount - 1].timestampMs }
      : null;

  const inWindow = numericPoints.filter((p) => p.timestampMs >= rangeStartMs && p.timestampMs <= rangeEndMs);
  const resolved = resolveAggregation(mode, metric, inWindow.length);
  const rawUnit = metric.unit || (metric.metric_type.toLowerCase() === "sum" ? "count" : undefined);
  const effectiveUnit =
    resolved === "rate"
      ? rawUnit === "count" || rawUnit === "1" || !rawUnit
        ? "1/s"
        : `${rawUnit}/s`
      : rawUnit;

  let seriesPoints: TimeSeriesPoint[];
  if (resolved === "rate") {
    seriesPoints = computeRateSeries(
      numericPoints,
      inWindow,
      rangeStartMs,
      rangeEndMs,
      isCounterLike(metric),
    );
  } else if (resolved === "avg" || resolved === "sum" || resolved === "min" || resolved === "max") {
    seriesPoints = bucketAggregateSeries(inWindow, rangeStartMs, rangeEndMs, resolved);
  } else {
    seriesPoints = inWindow;
  }

  return {
    resolvedAggregation: resolved as SeriesAggregation,
    effectiveUnit,
    seriesPoints,
    inWindowCount: inWindow.length,
    totalPointCount,
    dataBoundsMs,
  };
}

function computeRateSeries(
  allSorted: NumericSample[],
  inWindow: NumericSample[],
  rangeStartMs: number,
  rangeEndMs: number,
  monotonic: boolean,
): TimeSeriesPoint[] {
  if (inWindow.length === 0) return [];
  let seed: NumericSample | undefined;
  for (let i = allSorted.length - 1; i >= 0; i--) {
    if (allSorted[i].timestampMs < rangeStartMs) {
      seed = allSorted[i];
      break;
    }
  }
  const source = seed ? [seed, ...inWindow] : inWindow;
  const result: TimeSeriesPoint[] = [];
  for (let i = 1; i < source.length; i++) {
    const prev = source[i - 1];
    const curr = source[i];
    const dtSec = (curr.timestampMs - prev.timestampMs) / 1000;
    if (dtSec <= 0) continue;
    if (curr.timestampMs < rangeStartMs || curr.timestampMs > rangeEndMs) continue;
    const diff = curr.value - prev.value;
    const rate = monotonic && diff < 0 ? Math.max(0, curr.value / dtSec) : diff / dtSec;
    result.push({ timestampMs: curr.timestampMs, value: rate });
  }
  return result;
}

function bucketAggregateSeries(
  inWindow: NumericSample[],
  rangeStartMs: number,
  rangeEndMs: number,
  op: "avg" | "sum" | "min" | "max",
): TimeSeriesPoint[] {
  if (inWindow.length <= 1) return inWindow;
  const targetBuckets = Math.min(30, Math.max(1, Math.ceil(inWindow.length / 2)));
  const span = Math.max(1, rangeEndMs - rangeStartMs);
  const buckets = new Map<number, NumericSample[]>();

  for (const sample of inWindow) {
    const rawIdx = Math.floor(((sample.timestampMs - rangeStartMs) / span) * targetBuckets);
    const idx = Math.min(targetBuckets - 1, Math.max(0, rawIdx));
    const list = buckets.get(idx);
    if (list) {
      list.push(sample);
    } else {
      buckets.set(idx, [sample]);
    }
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a - b)
    .map(([, samples]) => {
      const avgTs = samples.reduce((acc, s) => acc + s.timestampMs, 0) / samples.length;
      let value: number;
      if (op === "sum") {
        value = samples.reduce((acc, s) => acc + s.value, 0);
      } else if (op === "min") {
        value = Math.min(...samples.map((s) => s.value));
      } else if (op === "max") {
        value = Math.max(...samples.map((s) => s.value));
      } else {
        value = samples.reduce((acc, s) => acc + s.value, 0) / samples.length;
      }
      return { timestampMs: Math.round(avgTs), value };
    });
}

export function computeSeriesStats(points: TimeSeriesPoint[]): SeriesStats {
  const numeric = points.map((p) => p.value).filter((v): v is number => v !== null && Number.isFinite(v));
  if (numeric.length === 0) {
    return { latest: null, avg: null, min: null, max: null, deltaPct: null, count: 0 };
  }
  const latest = numeric[numeric.length - 1];
  const sum = numeric.reduce((acc, v) => acc + v, 0);
  const avg = sum / numeric.length;
  const min = Math.min(...numeric);
  const max = Math.max(...numeric);

  let deltaPct: number | null = null;
  if (numeric.length >= 4) {
    const half = Math.floor(numeric.length / 2);
    const firstAvg = numeric.slice(0, half).reduce((acc, v) => acc + v, 0) / half;
    const secondAvg = numeric.slice(half).reduce((acc, v) => acc + v, 0) / (numeric.length - half);
    if (firstAvg !== 0) {
      deltaPct = ((secondAvg - firstAvg) / Math.abs(firstAvg)) * 100;
    }
  }

  return { latest, avg, min, max, deltaPct, count: numeric.length };
}

function formatTrimmed(value: number, maxDecimals: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Object.is(value, -0) || value === 0) return "0";
  const rounded = Number(value.toFixed(maxDecimals));
  return String(rounded);
}

function formatSignificant(value: number, sigDigits = 3): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs < 0.01) return formatTrimmed(value, 4);
  if (abs < 1) return formatTrimmed(value, 3);
  if (Number.isInteger(value) && abs < 1000) return String(value);
  return String(Number(value.toPrecision(sigDigits)));
}

function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${formatSignificant(value / 1_000_000_000)}G`;
  if (abs >= 1_000_000) return `${formatSignificant(value / 1_000_000)}M`;
  if (abs >= 1_000) return `${formatSignificant(value / 1_000)}k`;
  return formatSignificant(value);
}

function formatBytes(value: number): string {
  const abs = Math.abs(value);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let scaled = value;
  while (Math.abs(scaled) >= 1024 && idx < units.length - 1) {
    scaled /= 1024;
    idx++;
  }
  if (abs < 1024) return `${formatTrimmed(value, 1)} B`;
  return `${formatSignificant(scaled)} ${units[idx]}`;
}

export function formatMetricValue(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return "—";
  if (!unit || unit === "1" || unit === "none") {
    return formatCompact(value);
  }
  if (unit === "%" || unit === "percent") {
    return `${formatTrimmed(value, 1)}%`;
  }
  if (unit === "ms") {
    if (Math.abs(value) >= 1000) return `${formatSignificant(value / 1000)} s`;
    return `${formatSignificant(value)} ms`;
  }
  if (unit === "s") {
    if (Math.abs(value) > 0 && Math.abs(value) < 1) return `${formatSignificant(value * 1000)} ms`;
    return `${formatSignificant(value)} s`;
  }
  if (unit === "By" || unit === "bytes" || unit === "B") {
    return formatBytes(value);
  }
  if (unit === "1/s" || unit === "count/s") {
    return `${formatCompact(value)}/s`;
  }
  if (unit === "count") {
    return formatCompact(value);
  }
  if (unit.endsWith("/s")) {
    return `${formatCompact(value)} ${unit}`;
  }
  return `${formatCompact(value)} ${unit}`;
}
