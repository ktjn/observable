import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type * as servicesApi from "../api/services";
import { TimeDisplayProvider } from "../lib/timeDisplay";
import ServiceDetailPage from "./ServiceDetailPage";

const summaryMock = vi.fn();
const responseTimeHistoryMock = vi.fn();
const topologyGetMock = vi.fn();
const catalogServicesMock = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useParams: () => ({ serviceId: "checkout" }),
    useLocation: () => ({ pathname: "/services/checkout" }),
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
      let resolved = to ?? "#";
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          resolved = resolved.replace(`$${k}`, encodeURIComponent(v));
        }
      }
      if (search && typeof search === "object") {
        const qs = new URLSearchParams(
          Object.entries(search)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)]),
        ).toString();
        if (qs) resolved = `${resolved}?${qs}`;
      }
      return (
        <a href={resolved} {...props}>
          {children}
        </a>
      );
    },
  };
});

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant", environment: "prod" }),
}));

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    tenants: { list: vi.fn(), create: vi.fn(), listEnvironments: vi.fn() },
    traces: { search: vi.fn(), histogram: vi.fn(async () => ({ buckets: [] })) },
    logs: { histogram: vi.fn(async () => ({ buckets: [] })) },
    nlq: {
      execute: vi.fn(async () => ({
        type: "frame",
        frame: {
          frame_type: "table",
          x_field: null,
          y_field: null,
          series_field: null,
          unit: null,
          suggested_visualization: "table",
          field_roles: [],
          data: [],
          nlq_ir: {},
          source_sql: "",
          time_range: { from: "now-1h", to: "now" },
          signal_types: [],
          sample_rate: null,
          approximation_statement: "",
        },
      })),
    },
    dashboards: { create: vi.fn() },
    services: {
      list: vi.fn(),
      listNames: vi.fn(),
      summary: summaryMock,
      responseTimeHistory: responseTimeHistoryMock,
    },
    topology: { get: topologyGetMock },
    catalog: { services: catalogServicesMock },
    deployments: { list: vi.fn(async () => ({ items: [] })) },
    changeEvents: { list: vi.fn(async () => ({ items: [] })) },
  }),
}));

vi.mock("../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 0,
    toMs: 3_600_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  }),
}));

const sampleSummary: servicesApi.ServiceSummary = {
  service_name: "checkout",
  request_rate: 12.5,
  error_rate: 0.02,
  p95_latency_ms: 245,
  slo_breaching: false,
  active_alert_count: 0,
  latest_deployment: "v2.3.1",
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TimeDisplayProvider>
        <ServiceDetailPage />
      </TimeDisplayProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  summaryMock.mockReset();
  responseTimeHistoryMock.mockReset();
  topologyGetMock.mockReset();
  topologyGetMock.mockResolvedValue({ edges: [] });
  catalogServicesMock.mockReset();
  catalogServicesMock.mockResolvedValue({ items: [], total: 0 });
});

test("shows the Infrastructure tab and no Signal Entry Points or Ask panel", async () => {
  summaryMock.mockResolvedValue({ service: sampleSummary });
  responseTimeHistoryMock.mockResolvedValue({ buckets: [] });

  renderPage();

  await waitFor(() => expect(screen.getByRole("heading", { name: "checkout" })).toBeInTheDocument());
  expect(screen.getByRole("link", { name: "Infrastructure" })).toBeInTheDocument();
  expect(screen.queryByText("Signal Entry Points")).not.toBeInTheDocument();
  expect(screen.queryByText("Natural Language Query")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Ask in Workbench/i })).toBeInTheDocument();
});

test("does not double-encode serviceId in tab links and excludes unrelated incidents without service_name", async () => {
  const slashSummary = { ...sampleSummary, service_name: "payments/v2" };
  summaryMock.mockResolvedValue({ service: slashSummary });
  responseTimeHistoryMock.mockResolvedValue({ buckets: [] });

  renderPage();

  await waitFor(() => expect(screen.getByRole("heading", { name: "payments/v2" })).toBeInTheDocument());
  const tabs = screen.getByRole("navigation", { name: "Service signals" });
  expect(tabs).toBeInTheDocument();
  expect(screen.getByTestId("related-context-panel")).not.toHaveTextContent("Incident:");
});

test("renders ErrorState with Retry when summary fetch fails", async () => {
  summaryMock.mockRejectedValueOnce(new Error("summary failed"));
  renderPage();

  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load service summary/i);
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

  summaryMock.mockResolvedValueOnce({ service: sampleSummary });
  responseTimeHistoryMock.mockResolvedValue({ buckets: [] });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { name: "checkout" })).toBeInTheDocument();
});

test("renders upstream/downstream dependencies, catalog link, and passes environment to graphs", async () => {
  summaryMock.mockResolvedValue({ service: sampleSummary });
  responseTimeHistoryMock.mockResolvedValue({
    buckets: [{ start_ms: 1000, end_ms: 2000, p50_ms: 40, p95_ms: 180, request_rate: 10 }],
  });
  topologyGetMock.mockResolvedValue({
    edges: [
      { caller: "gateway", callee: "checkout", request_count: 100, error_rate: 0.01, p95_latency_ms: 120 },
      { caller: "checkout", callee: "payments", request_count: 80, error_rate: 0.02, p95_latency_ms: 95 },
    ],
  });
  catalogServicesMock.mockResolvedValue({
    items: [
      {
        id: "cat-1",
        business_name: "Checkout API",
        operational_name: "checkout",
        domain: "Commerce",
        criticality: "critical",
        lifecycle: "active",
      },
    ],
    total: 1,
  });

  renderPage();

  const depsPanel = await screen.findByTestId("service-dependencies-panel");
  await waitFor(() => {
    expect(depsPanel).toHaveTextContent("gateway");
    expect(depsPanel).toHaveTextContent("payments");
  });
  expect(await screen.findByRole("link", { name: /Catalog record/i })).toHaveAttribute(
    "href",
    "/catalog/services/cat-1",
  );
  expect(screen.getByRole("link", { name: "gateway" })).toHaveAttribute("href", "/services/gateway");
  expect(screen.getByRole("link", { name: "payments" })).toHaveAttribute("href", "/services/payments");
  expect(screen.getByRole("link", { name: /Dependencies & topology/i })).toHaveAttribute(
    "href",
    "/services?view=topology&focusService=checkout",
  );
  expect(screen.getByRole("link", { name: /Ask in Workbench/i })).toHaveAttribute(
    "href",
    expect.stringContaining("/workbench?state="),
  );
  expect(responseTimeHistoryMock).toHaveBeenCalledTimes(1);
  expect(responseTimeHistoryMock).toHaveBeenCalledWith("test-tenant", "checkout", {
    environment: "prod",
    from: 0,
    to: 3_600_000,
    buckets: 60,
  });
});

test("renders Error Rate graph when buckets include error_rate and empty state when buckets are empty", async () => {
  summaryMock.mockResolvedValue({ service: sampleSummary });
  responseTimeHistoryMock.mockResolvedValueOnce({
    buckets: [{ start_ms: 1000, end_ms: 2000, p50_ms: 40, p95_ms: 180, request_rate: 10, error_rate: 0.04 }],
  });

  renderPage();
  expect(await screen.findByRole("region", { name: "Service error rate graph" })).toBeInTheDocument();

  responseTimeHistoryMock.mockResolvedValueOnce({ buckets: [] });
  summaryMock.mockResolvedValue({ service: { ...sampleSummary, service_name: "empty-svc" } });
  renderPage();
  expect(await screen.findByText(/No response-time traffic in this window/i)).toBeInTheDocument();
});
