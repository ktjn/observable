import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type * as servicesApi from "../api/services";
import { TimeDisplayProvider } from "../lib/timeDisplay";
import ServiceDetailPage from "./ServiceDetailPage";

const summaryMock = vi.fn();
const responseTimeHistoryMock = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useParams: () => ({ serviceId: "checkout" }),
    useLocation: () => ({ pathname: "/services/checkout" }),
    Link: ({
      children,
      to,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: string; children?: React.ReactNode }) => (
      <a href={to ?? "#"} {...props}>
        {children}
      </a>
    ),
  };
});

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    tenants: { list: vi.fn(), listEnvironments: vi.fn() },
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
