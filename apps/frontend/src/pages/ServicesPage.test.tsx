import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type * as servicesApi from "../api/services";
import { TimeDisplayProvider } from "../lib/timeDisplay";
import ServicesPage from "./ServicesPage";

const listMock = vi.fn();
const topologyGetMock = vi.fn();
const catalogServicesMock = vi.fn();
const capturedSubscriptionViews: unknown[] = [];
const navigateMock = vi.fn();
let mockEnvironment: string | null = null;

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    services: { list: listMock, listNames: vi.fn(async () => ({ items: [] })) },
    topology: { get: topologyGetMock },
    catalog: { services: catalogServicesMock },
    logs: {
      histogram: vi.fn(async () => ({ buckets: [] })),
      search: vi.fn(async () => ({ items: [], total: 0 })),
      tail: vi.fn(async () => ({ items: [], total: 0 })),
    },
    nlq: { execute: vi.fn(async () => ({ type: "frame", frame: { data: [] } })) },
  }),
}));

vi.mock("../hooks/useReadonlyViewSubscription", () => ({
  useReadonlyViewSubscription: ({ views }: { views: unknown[] }) => {
    capturedSubscriptionViews.length = 0;
    capturedSubscriptionViews.push(...views);
    return { status: "connected", lastUpdatedAt: null };
  },
}));

let mockSearch: {
  focus?: string;
  view?: "list" | "topology";
  sort?: string;
  order?: "asc" | "desc";
  q?: string;
  focusService?: string;
} = {};

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useSearch: () => mockSearch,
    useNavigate: () => navigateMock,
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
  useTenantContext: () => ({ tenantId: "test-tenant", environment: mockEnvironment }),
}));

vi.mock("../hooks/useGlobalDateRange", () => ({
  DEFAULT_PRESET: "1h",
  PRESET_OPTIONS: [{ value: "1h", label: "Last 1 hour" }],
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
  active_alert_count: 2,
  latest_deployment: "v2.3.1",
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TimeDisplayProvider>
        <ServicesPage />
      </TimeDisplayProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  listMock.mockReset();
  topologyGetMock.mockReset();
  topologyGetMock.mockResolvedValue({ edges: [] });
  catalogServicesMock.mockReset();
  catalogServicesMock.mockResolvedValue({ items: [], total: 0 });
  capturedSubscriptionViews.length = 0;
  navigateMock.mockReset();
  mockEnvironment = null;
  mockSearch = {};
});

test("renders active alert count and latest deploy columns", async () => {
  listMock.mockResolvedValue({ items: [sampleSummary] });

  renderPage();

  await waitFor(() => expect(screen.getByText("checkout")).toBeInTheDocument());
  const row = screen.getByText("checkout").closest("tr");
  expect(row).not.toBeNull();
  expect(row).toHaveTextContent("2");
  expect(row).toHaveTextContent("v2.3.1");
  // Telemetry rows carry no health label (phase 1 C4.3); health lives in the service review.
  for (const label of ["Healthy", "Watch", "Breach"]) expect(row).not.toHaveTextContent(label);
  expect(screen.queryByRole("group", { name: "Filter by health" })).toBeNull();
});

test("propagates global environment and time window to runtime.services.list and surfaces errors", async () => {
  mockEnvironment = "staging";
  listMock.mockRejectedValueOnce(new Error("service query failed"));

  renderPage();

  await waitFor(() =>
    expect(listMock).toHaveBeenCalledWith("test-tenant", {
      environment: "staging",
      from: 0,
      to: 3_600_000,
    }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load services/i);
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

  listMock.mockResolvedValueOnce({
    items: [
      sampleSummary,
      { ...sampleSummary, service_name: "payments", p95_latency_ms: 45, active_alert_count: 0 },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText("payments")).toBeInTheDocument());
  expect(screen.getByRole("link", { name: /Service catalog/i })).toHaveAttribute("href", "/catalog");
});

test("renders customer experience focus banner when ?focus=experience is active", async () => {
  mockSearch = { focus: "experience" };
  listMock.mockResolvedValue({ items: [sampleSummary] });

  renderPage();

  expect(await screen.findByRole("region", { name: "Customer experience focus" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Customer Experience & Service Impact" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Show all services/i })).toHaveAttribute("href", "/services");
});

test("uses effectiveEnvironment in SSE subscription, shows SLO firing badge, and filters with quick search", async () => {
  mockEnvironment = "prod";
  listMock.mockResolvedValue({
    items: [
      { ...sampleSummary, slo_breaching: true, active_alert_count: 3, latest_deployment: "v2.3.1" },
      {
        ...sampleSummary,
        service_name: "billing",
        slo_breaching: false,
        active_alert_count: 1,
        latest_deployment: "v1.0.0",
      },
    ],
  });
  catalogServicesMock.mockResolvedValue({
    items: [
      {
        id: "cat-1",
        business_name: "Checkout",
        operational_name: "checkout",
        domain: "Commerce",
        criticality: "critical",
        lifecycle: "live",
      },
    ],
    total: 1,
  });

  renderPage();

  const row = (await screen.findByText("checkout")).closest("tr");
  expect(row).toHaveTextContent("SLO firing");
  expect(row).toHaveTextContent("Commerce");
  for (const label of ["Healthy", "Watch", "Breach"]) expect(row).not.toHaveTextContent(label);

  expect(capturedSubscriptionViews[0]).toMatchObject({
    query: { kind: "service-status", environment: "prod" },
  });

  const hubNav = screen.getByRole("navigation", { name: "Services hub" });
  expect(hubNav).toHaveTextContent("Health overview");
  expect(hubNav).toHaveTextContent("Governance review");

  const quickInput = screen.getByRole("searchbox", { name: "Quick filter services" });
  fireEvent.change(quickInput, { target: { value: "bill" } });
  expect(screen.getByText("billing")).toBeInTheDocument();
  expect(screen.queryByText("checkout")).not.toBeInTheDocument();

  const alertsHeader = screen.getByRole("button", { name: /Alerts/ });
  const deployHeader = screen.getByRole("button", { name: /Latest Deploy/ });
  fireEvent.click(alertsHeader);
  expect(deployHeader).toBeInTheDocument();
});

test("renders topology view from ?view=topology&focusService= with edge popover metrics and Escape close", async () => {
  mockSearch = { view: "topology", focusService: "checkout" };
  listMock.mockResolvedValue({ items: [sampleSummary] });
  topologyGetMock.mockResolvedValue({
    edges: [
      { caller: "gateway", callee: "checkout", request_count: 420, error_rate: 0.05, p95_latency_ms: 88 },
    ],
  });

  renderPage();

  expect(await screen.findByText("Viewing: checkout")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Service detail/i })).toHaveAttribute("href", "/services/checkout");
  const edge = await screen.findByRole("button", { name: /gateway to checkout/i });
  fireEvent.click(edge);
  const dialog = screen.getByRole("dialog", { name: "gateway to checkout edge details" });
  expect(within(dialog).getByText(/420 reqs/)).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "Callee Logs" })).toHaveAttribute(
    "href",
    "/logs?service=checkout",
  );

  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "gateway to checkout edge details" })).not.toBeInTheDocument();
});
