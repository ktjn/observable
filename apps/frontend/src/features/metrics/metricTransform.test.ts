import { describe, expect, it } from "vitest";
import type { MetricPoint } from "../../api/metrics";
import {
  METRIC_SERIES_COLORS,
  computeSeriesStats,
  extractPointValue,
  formatMetricValue,
  resolveAggregation,
  transformMetricPoints,
} from "./metricTransform";

function makePoint(timeMs: number, overrides: Partial<MetricPoint> = {}): MetricPoint {
  return {
    tenant_id: "t1",
    metric_series_id: "s1",
    metric_name: "http_requests_total",
    service_name: "checkout",
    time_unix_nano: timeMs * 1_000_000,
    ...overrides,
  };
}

describe("METRIC_SERIES_COLORS", () => {
  it("exposes 8 series color tokens", () => {
    expect(METRIC_SERIES_COLORS).toHaveLength(8);
    expect(METRIC_SERIES_COLORS[0]).toBe("var(--ds-color-data-series-1)");
    expect(METRIC_SERIES_COLORS[7]).toBe("var(--ds-color-data-series-8)");
  });
});

describe("extractPointValue", () => {
  it("derives histogram mean from histogram_sum / histogram_count when value_double is absent or zero", () => {
    const pt = makePoint(1000, { value_double: 0, histogram_sum: 250, histogram_count: 5 });
    expect(extractPointValue(pt, "histogram")).toBe(50);

    const ptUndefined = makePoint(1000, { histogram_sum: 120, histogram_count: 4 });
    expect(extractPointValue(ptUndefined, "Histogram")).toBe(30);
  });

  it("falls back to value_double then value_int", () => {
    expect(extractPointValue(makePoint(1000, { value_double: 12.5, value_int: 9 }), "gauge")).toBe(12.5);
    expect(extractPointValue(makePoint(1000, { value_int: 42 }), "sum")).toBe(42);
    expect(extractPointValue(makePoint(1000, {}), "gauge")).toBeNull();
  });
});

describe("resolveAggregation", () => {
  it("returns explicit mode when not auto", () => {
    expect(resolveAggregation("sum", { metric_type: "gauge" }, 10)).toBe("sum");
    expect(resolveAggregation("min", { metric_type: "counter" }, 1)).toBe("min");
  });

  it("uses rate for counters and monotonic sums when >= 2 points are in window, else raw", () => {
    expect(resolveAggregation("auto", { metric_type: "counter" }, 5)).toBe("rate");
    expect(resolveAggregation("auto", { metric_type: "sum", is_monotonic: true }, 2)).toBe("rate");
    expect(resolveAggregation("auto", { metric_type: "sum", is_monotonic: undefined }, 3)).toBe("rate");
    expect(resolveAggregation("auto", { metric_type: "sum", is_monotonic: false }, 3)).toBe("raw");
    expect(resolveAggregation("auto", { metric_type: "counter" }, 1)).toBe("raw");
  });

  it("uses avg for histograms when >= 2 points are in window, else raw", () => {
    expect(resolveAggregation("auto", { metric_type: "histogram" }, 4)).toBe("avg");
    expect(resolveAggregation("auto", { metric_type: "histogram" }, 1)).toBe("raw");
    expect(resolveAggregation("auto", { metric_type: "gauge" }, 10)).toBe("raw");
  });
});

describe("transformMetricPoints", () => {
  it("filters points to the active time window and reports out-of-window bounds", () => {
    const points = [
      makePoint(500, { value_double: 10 }),
      makePoint(1500, { value_double: 20 }),
      makePoint(2500, { value_double: 30 }),
      makePoint(3500, { value_double: 40 }),
    ];

    const res = transformMetricPoints(points, { metric_type: "gauge", unit: "ms" }, 1000, 3000, "raw");
    expect(res.inWindowCount).toBe(2);
    expect(res.totalPointCount).toBe(4);
    expect(res.dataBoundsMs).toEqual({ minMs: 500, maxMs: 3500 });
    expect(res.seriesPoints).toEqual([
      { timestampMs: 1500, value: 20 },
      { timestampMs: 2500, value: 30 },
    ]);
  });

  it("computes per-second rate with pre-window seed and monotonic counter reset handling", () => {
    const points = [
      makePoint(900, { value_double: 100 }),
      makePoint(1900, { value_double: 120 }),
      makePoint(2900, { value_double: 150 }),
      makePoint(3900, { value_double: 30 }),
    ];

    const res = transformMetricPoints(
      points,
      { metric_type: "counter", is_monotonic: true, unit: "count" },
      1000,
      4000,
      "rate",
    );

    expect(res.resolvedAggregation).toBe("rate");
    expect(res.effectiveUnit).toBe("1/s");
    expect(res.seriesPoints).toEqual([
      { timestampMs: 1900, value: 20 },
      { timestampMs: 2900, value: 30 },
      { timestampMs: 3900, value: 30 },
    ]);
  });

  it("aggregates dense series into buckets for avg, sum, min, and max", () => {
    const points = [
      makePoint(1100, { value_double: 10 }),
      makePoint(1200, { value_double: 30 }),
      makePoint(2100, { value_double: 20 }),
      makePoint(2200, { value_double: 40 }),
    ];

    const avgRes = transformMetricPoints(points, { metric_type: "gauge", unit: "ms" }, 1000, 3000, "avg");
    const sumRes = transformMetricPoints(points, { metric_type: "gauge", unit: "ms" }, 1000, 3000, "sum");
    const minRes = transformMetricPoints(points, { metric_type: "gauge", unit: "ms" }, 1000, 3000, "min");
    const maxRes = transformMetricPoints(points, { metric_type: "gauge", unit: "ms" }, 1000, 3000, "max");

    expect(avgRes.seriesPoints.map((p) => p.value)).toEqual([20, 30]);
    expect(sumRes.seriesPoints.map((p) => p.value)).toEqual([40, 60]);
    expect(minRes.seriesPoints.map((p) => p.value)).toEqual([10, 20]);
    expect(maxRes.seriesPoints.map((p) => p.value)).toEqual([30, 40]);
  });
});

describe("computeSeriesStats", () => {
  it("computes latest, avg, min, max, count, and half-over-half deltaPct", () => {
    const stats = computeSeriesStats([
      { timestampMs: 100, value: 10 },
      { timestampMs: 200, value: 10 },
      { timestampMs: 300, value: 20 },
      { timestampMs: 400, value: 20 },
    ]);
    expect(stats).toEqual({
      latest: 20,
      avg: 15,
      min: 10,
      max: 20,
      deltaPct: 100,
      count: 4,
    });
  });

  it("handles empty series safely", () => {
    expect(computeSeriesStats([])).toEqual({
      latest: null,
      avg: null,
      min: null,
      max: null,
      deltaPct: null,
      count: 0,
    });
  });
});

describe("formatMetricValue", () => {
  it("keeps small unitless and '1' integers clean", () => {
    expect(formatMetricValue(111, "1")).toBe("111");
    expect(formatMetricValue(7)).toBe("7");
  });

  it("formats durations, bytes, percentages, and rates cleanly", () => {
    expect(formatMetricValue(1234.567, "ms")).toBe("1.23 s");
    expect(formatMetricValue(45.678, "ms")).toBe("45.7 ms");
    expect(formatMetricValue(0.042, "s")).toBe("42 ms");
    expect(formatMetricValue(1572864, "By")).toBe("1.5 MB");
    expect(formatMetricValue(42.34, "%")).toBe("42.3%");
    expect(formatMetricValue(42.5, "1/s")).toBe("42.5/s");
    expect(formatMetricValue(1200, "1/s")).toBe("1.2k/s");
  });
});
