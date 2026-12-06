import { describe, expect, it } from "vitest";
import {
  buildPolylinePoints,
  buildSeriesSegments,
  toX,
  toY,
  pixelToMs,
  TimeSeriesGraph,
} from "./time-series-graph";
import { render } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";

describe("toX", () => {
  it("maps range start to 0", () => {
    expect(toX(1000, 1000, 2000, 400)).toBe(0);
  });
  it("maps range end to width", () => {
    expect(toX(2000, 1000, 2000, 400)).toBe(400);
  });
  it("maps midpoint to half width", () => {
    expect(toX(1500, 1000, 2000, 400)).toBe(200);
  });
  it("returns 0 when range is zero", () => {
    expect(toX(1000, 1000, 1000, 400)).toBe(0);
  });
});

describe("toY", () => {
  it("maps max value to plotTop", () => {
    expect(toY(100, 0, 100, 10, 70)).toBe(10);
  });
  it("maps min value to plotBottom", () => {
    expect(toY(0, 0, 100, 10, 70)).toBe(70);
  });
  it("maps mid value to vertical midpoint", () => {
    expect(toY(50, 0, 100, 10, 70)).toBe(40);
  });
  it("returns midpoint when value range is zero", () => {
    expect(toY(5, 5, 5, 10, 70)).toBe(40);
  });
});

describe("buildPolylinePoints", () => {
  it("returns empty string for no points", () => {
    const series = { key: "s", label: "S", color: "#fff", points: [] };
    expect(buildPolylinePoints(series, 0, 100, 400, 10, 70)).toBe("");
  });
  it("maps a single point correctly", () => {
    const series = {
      key: "s",
      label: "S",
      color: "#fff",
      points: [{ timestampMs: 50, value: 50 }],
    };
    // toX(50, 0, 100, 400) = 200; toY(50, 50, 50, 10, 70) = 40 (zero-range midpoint)
    expect(buildPolylinePoints(series, 0, 100, 400, 10, 70)).toBe("200,40");
  });
  it("maps two points spanning the full range", () => {
    const series = {
      key: "s",
      label: "S",
      color: "#fff",
      points: [
        { timestampMs: 0, value: 0 },
        { timestampMs: 100, value: 100 },
      ],
    };
    // Point 1: toX(0,0,100,400)=0, toY(0,0,100,10,70)=70 → "0,70"
    // Point 2: toX(100,0,100,400)=400, toY(100,0,100,10,70)=10 → "400,10"
    expect(buildPolylinePoints(series, 0, 100, 400, 10, 70)).toBe("0,70 400,10");
  });
});

describe("pixelToMs", () => {
  it("maps x=0 to rangeStartMs", () => {
    expect(pixelToMs(0, 1000, 2000, 400)).toBe(1000);
  });
  it("maps x=width to rangeEndMs", () => {
    expect(pixelToMs(400, 1000, 2000, 400)).toBe(2000);
  });
  it("maps x=200 to midpoint", () => {
    expect(pixelToMs(200, 1000, 2000, 400)).toBe(1500);
  });
});

describe("TimeSeriesGraph brush", () => {
  it("does not fire onRangeSelect when prop is not provided", () => {
    const onRangeSelect = vi.fn();
    render(<TimeSeriesGraph series={[]} rangeStartMs={1000} rangeEndMs={2000} ariaLabel="test graph" />);
    const svg = document.querySelector("svg")!;
    fireEvent.pointerDown(svg, { clientX: 10 });
    fireEvent.pointerUp(svg, { clientX: 50 });
    expect(onRangeSelect).not.toHaveBeenCalled();
  });

  it("fires onRangeSelect with from/to ms when brush drag completes", () => {
    const onRangeSelect = vi.fn();
    const rangeStartMs = 0;
    const rangeEndMs = 1000;
    render(
      <TimeSeriesGraph
        series={[]}
        rangeStartMs={rangeStartMs}
        rangeEndMs={rangeEndMs}
        onRangeSelect={onRangeSelect}
        ariaLabel="test graph"
      />,
    );
    const svg = document.querySelector("svg")!;
    Object.defineProperty(svg, "getBoundingClientRect", {
      value: () => ({ left: 0, width: 400, top: 0, height: 80 }) as DOMRect,
    });
    fireEvent.pointerDown(svg, { clientX: 0, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 200, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 200, pointerId: 1 });
    expect(onRangeSelect).toHaveBeenCalledOnce();
    const [from, to] = onRangeSelect.mock.calls[0];
    expect(from).toBe(0);
    expect(to).toBe(500);
  });
});

describe("TimeSeriesGraph change events", () => {
  it("renders a marker for each change event", () => {
    const { container } = render(
      <TimeSeriesGraph
        series={[]}
        rangeStartMs={1000}
        rangeEndMs={2000}
        ariaLabel="test graph"
        changeEvents={[
          {
            change_event_id: "ce-1",
            tenant_id: "t1",
            project_id: null,
            event_type: "feature_flag",
            service_name: "checkout",
            environment: "production",
            title: "Enabled new flow",
            description: null,
            occurred_at: new Date(1500).toISOString(),
            source: "launchdarkly",
            created_by: null,
            metadata: null,
          },
        ]}
      />,
    );
    expect(container.querySelector('[aria-label="feature_flag: Enabled new flow"]')).not.toBeNull();
  });
});

describe("buildSeriesSegments", () => {
  it("splits polylines at null value gaps instead of plotting zero", () => {
    const series = {
      key: "rate",
      label: "Req/s",
      color: "#fff",
      points: [
        { timestampMs: 0, value: 10 },
        { timestampMs: 25, value: 20 },
        { timestampMs: 50, value: null },
        { timestampMs: 75, value: 10 },
        { timestampMs: 100, value: 20 },
      ],
    };
    const segments = buildSeriesSegments(series, 0, 100, 400, 10, 70);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toBe("0,70 100,10");
    expect(segments[1]).toBe("300,70 400,10");
  });

  it("uses explicit shared yBounds when provided", () => {
    const series = {
      key: "a",
      label: "A",
      color: "#fff",
      points: [
        { timestampMs: 0, value: 0 },
        { timestampMs: 100, value: 50 },
      ],
    };
    const segments = buildSeriesSegments(series, 0, 100, 400, 10, 70, { min: 0, max: 100 });
    expect(segments[0]).toBe("0,70 400,40");
  });
});

describe("TimeSeriesGraph sharedYAxis, Y-axis ticks, and hover tooltip", () => {
  it("renders shared Y-axis scale and min/mid/max labels", () => {
    const { container } = render(
      <TimeSeriesGraph
        sharedYAxis
        rangeStartMs={0}
        rangeEndMs={100}
        height={120}
        series={[
          {
            key: "low",
            label: "Low",
            color: "#111",
            formatY: (v) => `${v} ms`,
            points: [
              { timestampMs: 0, value: 0 },
              { timestampMs: 100, value: 50 },
            ],
          },
          {
            key: "high",
            label: "High",
            color: "#222",
            formatY: (v) => `${v} ms`,
            points: [
              { timestampMs: 0, value: 0 },
              { timestampMs: 100, value: 100 },
            ],
          },
        ]}
      />,
    );

    const tickTexts = Array.from(container.querySelectorAll("svg[viewBox] text")).map((el) => el.textContent);
    expect(tickTexts).toContain("100 ms");
    expect(tickTexts).toContain("50 ms");
    expect(tickTexts).toContain("0 ms");

    const lowLine = container.querySelector('polyline[data-series-key="low"]');
    const highLine = container.querySelector('polyline[data-series-key="high"]');
    expect(lowLine?.getAttribute("points")).not.toBe(highLine?.getAttribute("points"));
  });

  it("flips hover tooltip near the right edge and renders nearest-point marker with timestamp", () => {
    const { container, getByTestId } = render(
      <TimeSeriesGraph
        rangeStartMs={0}
        rangeEndMs={60_000}
        height={120}
        series={[
          {
            key: "s1",
            label: "Req/s",
            color: "#4f46e5",
            points: [
              { timestampMs: 0, value: 10 },
              { timestampMs: 60_000, value: 20 },
            ],
          },
        ]}
      />,
    );

    const svg = container.querySelector("svg[viewBox]");
    if (!svg) throw new Error("expected chart svg");
    Object.defineProperty(svg, "getBoundingClientRect", {
      value: () => ({ left: 0, width: 400, top: 0, height: 120 }) as DOMRect,
    });
    fireEvent.pointerMove(svg, { clientX: 350 });

    const tooltip = getByTestId("chart-hover-tooltip");
    expect(tooltip).toHaveStyle({ right: "60px" });
    expect(getByTestId("chart-hover-time")).toBeInTheDocument();
    expect(container.querySelector('circle[data-series-hover="s1"]')).not.toBeNull();
  });
});
