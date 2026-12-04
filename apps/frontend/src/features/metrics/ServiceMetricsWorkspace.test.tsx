import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { TenantContextProvider } from "../../hooks/useTenantContext";
import { ServiceMetricsWorkspace } from "./ServiceMetricsWorkspace";

vi.mock("../../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: vi.fn(() => ({
    preset: "1h",
    fromMs: 1_700_096_400_000,
    toMs: 1_700_100_000_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  })),
}));

// Deliberately ordered as the catalog would come back pre-fix: alphabetical,
// with the low-cardinality metric first. The workspace should still default
// to (auto-select) the entry with the most backing series.
const metrics = [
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
const pointsMock = vi.fn(async (_tenantId: string, _metric: { metric_name: string }) => ({
  points: [] as { time_unix_nano: string; value_double: number }[],
}));

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    metrics: { list: listMock, points: pointsMock },
    dashboards: { create: vi.fn() },
    savedViews: {
      list: vi.fn(async () => ({ items: [] })),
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
  listMock.mockImplementation(async () => ({ metrics }));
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

  await waitFor(() =>
    expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("111"),
  );

  fireEvent.click(screen.getByRole("row", { name: "Select b.request_latency" }));

  expect(screen.queryByTestId("time-series-accessible-table")).not.toBeInTheDocument();
  expect(screen.queryByText("111")).not.toBeInTheDocument();

  resolveSecondMetric?.();

  await waitFor(() =>
    expect(screen.getByTestId("time-series-accessible-table")).toHaveTextContent("7"),
  );
});
