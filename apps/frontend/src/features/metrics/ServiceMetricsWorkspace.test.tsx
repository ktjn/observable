import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { MetricCatalogEntry } from "../../api/metrics";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { TenantContextProvider } from "../../hooks/useTenantContext";
import { ServiceMetricsWorkspace } from "./ServiceMetricsWorkspace";

const setPresetMock = vi.fn();
const setCustomRangeMock = vi.fn();
const clearCustomRangeMock = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({
      children,
      to,
      params,
      search,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
      search?: Record<string, unknown>;
      children?: React.ReactNode;
    }) => {
      const resolvedTo = Object.entries(params ?? {}).reduce(
        (href, [key, value]) => href.replace(`$${key}`, encodeURIComponent(value)),
        to ?? "",
      );
      const entries = Object.entries(search ?? {}).filter(([, v]) => v !== undefined && v !== null) as [
        string,
        string,
      ][];
      const qs = entries.length > 0 ? `?${new URLSearchParams(entries).toString()}` : "";
      return (
        <a href={resolvedTo ? `${resolvedTo}${qs}` : "#"} {...props}>
          {children}
        </a>
      );
    },
  };
});

vi.mock("../../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: vi.fn(() => ({
    preset: "1h",
    fromMs: 1_700_096_400_000,
    toMs: 1_700_100_000_000,
    setPreset: vi.fn(),
    setCustomRange: setCustomRangeMock,
    clearCustomRange: clearCustomRangeMock,
  })),
}));

// Deliberately ordered as the catalog would come back pre-fix: alphabetical,
// with the low-cardinality metric first. The workspace should still default
// to (auto-select) the entry with the most backing series.
const metrics: MetricCatalogEntry[] = [
  {
    tenant_id: "00000000-0000-0000-0000-000000000001",
    metric_name: "a.rarely_reported",
    description: "",
    unit: "1",
    metric_type: "sum",
    service_name: "checkout",
    environment: "prod",
    series_count: 1,
  },
  {
    tenant_id: "00000000-0000-0000-0000-000000000001",
    metric_name: "b.request_latency",
    description: "",
    unit: "ms",
    metric_type: "gauge",
    service_name: "checkout",
    environment: "prod",
    series_count: 42,
  },
];

const listMock = vi.fn(async () => ({ metrics }));
const savedViewsListMock = vi.fn(async () => ({ items: [] as unknown[] }));
const pointsMock = vi.fn(
  async (
    _tenantId: string,
    _metric: { metric_name: string },
    _range?: { fromMs?: number; toMs?: number },
  ) => ({
    points: [] as { time_unix_nano: string; value_double: number }[],
  }),
);

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    metrics: { list: listMock, points: pointsMock },
    dashboards: { create: vi.fn() },
    savedViews: {
      list: savedViewsListMock,
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      listGrants: vi.fn(async () => ({ grants: [] })),
      addGrant: vi.fn(),
      revokeGrant: vi.fn(),
    },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(useGlobalDateRange).mockReturnValue({
    preset: "1h",
    fromMs: 1_700_096_400_000,
    toMs: 1_700_100_000_000,
    compare: null,
    compareRange: null,
    setPreset: setPresetMock,
    setCustomRange: setCustomRangeMock,
    clearCustomRange: clearCustomRangeMock,
    setCompare: vi.fn(),
  });
  listMock.mockImplementation(async () => ({ metrics }));
  savedViewsListMock.mockImplementation(async () => ({ items: [] }));
  pointsMock.mockImplementation(async () => ({ points: [] }));
});

function renderWorkspace() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <TenantContextProvider>
      <QueryClientProvider client={client}>
        <ServiceMetricsWorkspace />
      </QueryClientProvider>
    </TenantContextProvider>,
  );
}

test("auto-selects the first (highest series_count) metric instead of showing an empty state", async () => {
  renderWorkspace();

  await waitFor(() => expect(screen.getByText("b.request_latency")).toBeInTheDocument());
  expect(screen.queryByText("No metric selected")).not.toBeInTheDocument();
});

test("shows an empty state for the chart when the selected metric has no data points", async () => {
  renderWorkspace();

  await waitFor(() => expect(screen.getByText("No data points")).toBeInTheDocument());
});

test("shows an error state for the chart when fetching data points fails", async () => {
  pointsMock.mockRejectedValue(new Error("upstream failure"));

  renderWorkspace();

  await waitFor(() => expect(screen.getByText("Failed to load metric data")).toBeInTheDocument());
});

test("renders saved views control in metrics explorer", async () => {
  renderWorkspace();

  expect(await screen.findByRole("button", { name: /saved views/i })).toBeInTheDocument();
});

test("does not show the previous metric's data points while a newly selected metric is loading", async () => {
  // metrics[0] ("a.rarely_reported") is auto-selected on mount (see the
  // auto-select effect, which picks the catalog's first entry).
  let resolveSecondMetric: (() => void) | undefined;
  pointsMock.mockImplementation(async (_tenantId: string, metric: { metric_name: string }) => {
    if (metric.metric_name === "a.rarely_reported") {
      return { points: [{ time_unix_nano: "1700096400000000000", value_double: 111 }] };
    }
    await new Promise<void>((resolve) => {
      resolveSecondMetric = resolve;
    });
    return { points: [{ time_unix_nano: "1700096400000000000", value_double: 7 }] };
  });

  renderWorkspace();

  await waitFor(() => expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("111"));

  fireEvent.click(screen.getByRole("row", { name: "Select b.request_latency" }));

  expect(screen.queryByTestId("time-series-accessible-table")).not.toBeInTheDocument();
  expect(screen.queryByText("111")).not.toBeInTheDocument();

  resolveSecondMetric?.();

  await waitFor(() => expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("7"));
});

test("respects global environment context filter", async () => {
  localStorage.setItem("observable.environment", "staging");
  listMock.mockResolvedValue({
    metrics: [
      ...metrics,
      {
        tenant_id: "00000000-0000-0000-0000-000000000001",
        metric_name: "c.staging_queue_depth",
        description: "Queue depth in staging",
        unit: "1",
        metric_type: "gauge",
        service_name: "worker",
        environment: "staging",
        series_count: 8,
      },
    ],
  });

  renderWorkspace();

  await waitFor(() => expect(screen.getByText("c.staging_queue_depth")).toBeInTheDocument());
  expect(screen.queryByRole("row", { name: "Select b.request_latency" })).not.toBeInTheDocument();
});

test("transforms counter values when switching between rate and raw aggregation", async () => {
  const counterMetric = {
    tenant_id: "00000000-0000-0000-0000-000000000001",
    metric_name: "http_requests_total",
    description: "Total requests",
    unit: "count",
    metric_type: "counter",
    is_monotonic: true,
    aggregation_temporality: "cumulative",
    service_name: "checkout",
    environment: "prod",
    series_count: 10,
  };
  listMock.mockResolvedValue({ metrics: [counterMetric] });
  pointsMock.mockResolvedValue({
    points: [
      { time_unix_nano: String(1_700_097_000_000 * 1_000_000), value_double: 100 },
      { time_unix_nano: String(1_700_097_010_000 * 1_000_000), value_double: 150 },
    ],
  });

  renderWorkspace();

  await waitFor(() => expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("5/s"));

  fireEvent.change(screen.getByLabelText("Metric aggregation"), { target: { value: "raw" } });
  await waitFor(() => expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("150"));
});

test("allows pinning a second metric for comparison and unpinning it", async () => {
  pointsMock.mockImplementation(async (_tenantId: string, metric: { metric_name: string }) => ({
    points: [
      {
        time_unix_nano: String(1_700_097_000_000 * 1_000_000),
        value_double: metric.metric_name === "a.rarely_reported" ? 10 : 25,
      },
    ],
  }));

  const { container } = renderWorkspace();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Compare b.request_latency" })).toBeInTheDocument(),
  );

  fireEvent.click(screen.getByRole("button", { name: "Compare b.request_latency" }));

  await waitFor(() => {
    expect(container.querySelectorAll("polyline[data-series-key]")).toHaveLength(2);
  });

  fireEvent.click(screen.getByRole("button", { name: "Remove b.request_latency from comparison" }));
  await waitFor(() => {
    expect(container.querySelectorAll("polyline[data-series-key]")).toHaveLength(1);
  });
});

test("keeps Details inspector closed when closed instead of re-opening", async () => {
  renderWorkspace();
  await waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toBeInTheDocument());

  expect(screen.queryByLabelText("Selected metric details")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByLabelText("Selected metric details")).toBeInTheDocument();

  fireEvent.click(
    within(screen.getByLabelText("Selected metric details")).getByRole("button", { name: "Close" }),
  );
  expect(screen.queryByLabelText("Selected metric details")).not.toBeInTheDocument();
});

test("sorts catalog table and filters by description, service, and environment", async () => {
  listMock.mockResolvedValue({
    metrics: [
      {
        ...metrics[0],
        description: "Legacy counter",
      },
      {
        ...metrics[1],
        description: "P99 gateway latency",
        service_name: "payments",
        environment: "staging",
      },
    ],
  });

  renderWorkspace();
  await waitFor(() => expect(screen.getByRole("table", { name: "Service metrics" })).toBeInTheDocument());

  const sortMetricBtn = screen.getByRole("button", { name: /Sort by Metric/i });
  fireEvent.click(sortMetricBtn);
  expect(sortMetricBtn.closest("th")).toHaveAttribute("aria-sort", "ascending");

  fireEvent.change(screen.getByLabelText("Search metric names"), { target: { value: "gateway" } });
  expect(screen.getByRole("row", { name: "Select b.request_latency" })).toBeInTheDocument();
  expect(screen.queryByRole("row", { name: "Select a.rarely_reported" })).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Search metric names"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Filter by service"), { target: { value: "payments" } });
  expect(screen.getByRole("row", { name: "Select b.request_latency" })).toBeInTheDocument();
  expect(screen.queryByRole("row", { name: "Select a.rarely_reported" })).not.toBeInTheDocument();
});

test("shows Fit range to data button when points exist outside the active time window", async () => {
  pointsMock.mockResolvedValue({
    points: [{ time_unix_nano: String(1_699_000_000_000 * 1_000_000), value_double: 12 }],
  });

  renderWorkspace();
  await waitFor(() => expect(screen.getByText("No data points in this time range")).toBeInTheDocument());

  fireEvent.click(screen.getByRole("button", { name: "Fit range to data" }));
  expect(setCustomRangeMock).toHaveBeenCalledTimes(1);
});

test("shows description, OTel semantics, stats, and cross-signal links in inspector", async () => {
  listMock.mockResolvedValue({
    metrics: [
      {
        ...metrics[0],
        description: "Requests served per endpoint",
        is_monotonic: true,
        aggregation_temporality: "cumulative",
      },
    ],
  });
  pointsMock.mockResolvedValue({
    points: [{ time_unix_nano: String(1_700_097_000_000 * 1_000_000), value_double: 42 }],
  });

  renderWorkspace();
  await waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toBeInTheDocument());

  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  const aside = screen.getByLabelText("Selected metric details");
  expect(aside).toHaveTextContent("Requests served per endpoint");
  expect(aside).toHaveTextContent("cumulative");
  expect(aside).toHaveTextContent("Monotonic");
  expect(within(aside).getByRole("link", { name: "Service" })).toBeInTheDocument();
  expect(within(aside).getByRole("link", { name: "Logs" })).toBeInTheDocument();
  expect(within(aside).getByRole("link", { name: "Traces" })).toBeInTheDocument();
  expect(within(aside).getByRole("link", { name: "Workbench" })).toBeInTheDocument();
  expect(within(aside).getByRole("link", { name: "Alerts" })).toBeInTheDocument();
});

test("does not flicker to loading skeleton when the rolling time range ticks", async () => {
  let calls = 0;
  pointsMock.mockImplementation(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        points: [{ time_unix_nano: String(1_700_097_000_000 * 1_000_000), value_double: 111 }],
      };
    }
    return new Promise(() => {});
  });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(
    <TenantContextProvider>
      <QueryClientProvider client={client}>
        <ServiceMetricsWorkspace />
      </QueryClientProvider>
    </TenantContextProvider>,
  );

  await waitFor(() => expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("111"));

  vi.mocked(useGlobalDateRange).mockReturnValue({
    preset: "1h",
    fromMs: 1_700_096_405_000,
    toMs: 1_700_100_005_000,
    compare: null,
    compareRange: null,
    setPreset: vi.fn(),
    setCustomRange: setCustomRangeMock,
    clearCustomRange: clearCustomRangeMock,
    setCompare: vi.fn(),
  });

  rerender(
    <TenantContextProvider>
      <QueryClientProvider client={client}>
        <ServiceMetricsWorkspace />
      </QueryClientProvider>
    </TenantContextProvider>,
  );

  expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("111");
  expect(screen.queryByRole("status", { name: /loading/i })).not.toBeInTheDocument();
});

test("keeps primary metric chart visible while loading a newly pinned comparison metric", async () => {
  pointsMock.mockImplementation(async (_tenantId: string, metric: { metric_name: string }) => {
    if (metric.metric_name === "a.rarely_reported") {
      return {
        points: [{ time_unix_nano: String(1_700_097_000_000 * 1_000_000), value_double: 111 }],
      };
    }
    return new Promise(() => {});
  });

  renderWorkspace();
  await waitFor(() => expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("111"));

  fireEvent.click(screen.getByRole("button", { name: "Compare b.request_latency" }));

  expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("111");
  expect(screen.getByLabelText("Graph for a.rarely_reported")).toBeInTheDocument();
});

test("forwards time range to metrics.points, preserves preset on Saved View load, surfaces secondary compare errors, and renders Export CSV", async () => {
  savedViewsListMock.mockResolvedValue({
    items: [
      {
        saved_view_id: "mv-1",
        name: "Six Hour View",
        signal_kind: "metrics",
        visibility: "private",
        config: {
          service: "checkout",
          selected_metric: null,
          pinned_metrics: [],
          aggregation: "auto",
          time_range: { mode: "preset", preset: "6h" },
        },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
  });
  pointsMock.mockImplementation(async (_tenantId: string, metric: { metric_name: string }) => {
    if (metric.metric_name === "b.request_latency") {
      throw new Error("secondary series timeout");
    }
    return {
      points: [{ time_unix_nano: String(1_700_097_000_000 * 1_000_000), value_double: 42 }],
    };
  });

  renderWorkspace();
  await waitFor(() => expect(pointsMock).toHaveBeenCalled());
  expect(pointsMock).toHaveBeenCalledWith(
    expect.any(String),
    expect.anything(),
    expect.objectContaining({ fromMs: 1_700_096_400_000, toMs: 1_700_100_000_000 }),
  );
  expect(screen.getByRole("button", { name: /Export CSV/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Compare b.request_latency" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/b\.request_latency/);

  fireEvent.click(screen.getByRole("button", { name: /Saved Views/i }));
  fireEvent.click(await screen.findByText("Six Hour View"));
  expect(setPresetMock).toHaveBeenCalledWith("6h");
  expect(clearCustomRangeMock).not.toHaveBeenCalled();
});

test("fixes double-encoded service link, links Alerts with q param, adds Retry on ErrorState, restores saved view filters, and resets QueryInput filters", async () => {
  listMock.mockRejectedValueOnce(new Error("metrics catalog down"));
  renderWorkspace();
  expect(await screen.findByRole("alert")).toHaveTextContent(/Failed to load metrics/i);
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

  listMock.mockResolvedValue({
    metrics: [
      {
        ...metrics[0],
        service_name: "checkout/api",
      },
      {
        ...metrics[1],
        service_name: "checkout/api",
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toBeInTheDocument());

  fireEvent.click(screen.getByRole("button", { name: "Details" }));
  const aside = screen.getByLabelText("Selected metric details");
  expect(within(aside).getByRole("link", { name: "Service" })).toHaveAttribute(
    "href",
    "/services/checkout%2Fapi",
  );
  expect(within(aside).getByRole("link", { name: "Alerts" })).toHaveAttribute(
    "href",
    "/alerts?q=a.rarely_reported",
  );

  // Saved view with filters restores type filter
  savedViewsListMock.mockResolvedValue({
    items: [
      {
        saved_view_id: "mv-filtered",
        name: "Gauge Only",
        signal_kind: "metrics",
        visibility: "private",
        config: {
          service: "checkout",
          selected_metric: null,
          pinned_metrics: [],
          aggregation: "auto",
          filters: [{ field: "metric_type", op: "=", value: "gauge" }],
          time_range: { mode: "preset", preset: "1h" },
        },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: /Saved Views/i }));
  fireEvent.click(await screen.findByText("Gauge Only"));
  await waitFor(() => {
    expect(screen.queryByRole("row", { name: "Select a.rarely_reported" })).not.toBeInTheDocument();
  });
  expect(screen.getByRole("row", { name: "Select b.request_latency" })).toBeInTheDocument();
});
