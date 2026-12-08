import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { TimeDisplayProvider } from "../lib/timeDisplay";
import { TenantContextProvider } from "../hooks/useTenantContext";
import { TraceDetail } from "./TraceDetail";
import TraceDetailPage from "./TraceDetailPage";
import type { Span } from "../api/traces";
import type { RuntimeApi } from "../runtime/types";

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: vi.fn(),
}));

import { useRuntime } from "../hooks/useRuntime";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useParams: () => ({ traceId: "abc" }),
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
    Link: ({
      children,
      to,
      params,
      search,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
      search?: Record<string, string>;
      children?: React.ReactNode;
    }) => {
      const resolvedTo = Object.entries(params ?? {}).reduce(
        (href, [key, value]) => href.replace(`$${key}`, value),
        to ?? "",
      );
      const query = search
        ? `?${new URLSearchParams(
            Object.entries(search).reduce<Record<string, string>>((acc, [key, value]) => {
              acc[key] = value;
              return acc;
            }, {}),
          ).toString()}`
        : "";
      return (
        <a href={`${resolvedTo}${query}`} {...props}>
          {children}
        </a>
      );
    },
  };
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <TenantContextProvider>
        <TimeDisplayProvider>{children}</TimeDisplayProvider>
      </TenantContextProvider>
    </QueryClientProvider>
  );
}

const baseSpan: Span = {
  trace_id: "abc",
  tenant_id: "t1",
  span_id: "111",
  service_name: "checkout",
  service_namespace: "production",
  service_version: "1.0.0",
  operation_name: "POST /order",
  span_kind: "INTERNAL",
  start_time_unix_nano: 0,
  end_time_unix_nano: 5000000,
  duration_ns: 5_000_000,
  status_code: "OK",
  status_message: "",
  attributes: {},
  resource_attributes: {},
  environment: "prod",
  host_id: "host-1",
  workload: "checkout-service",
  deployment_id: "deploy-123",
};

beforeEach(() => {
  vi.mocked(useRuntime).mockReturnValue({
    logs: {
      search: vi.fn(async () => ({ logs: [], total: 0, facets: {} })),
      context: vi.fn(async () => ({ logs: [], total: 0, facets: {} })),
    },
  } as unknown as RuntimeApi);
});

test("renders waterfall with spans", () => {
  render(
    <QueryClientProvider client={queryClient}>
      <TenantContextProvider>
        <TimeDisplayProvider>
          <TraceDetail traceId="abc" spans={[baseSpan]} />
        </TimeDisplayProvider>
      </TenantContextProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText(/POST \/order/)).toBeInTheDocument();
  expect(screen.getAllByText("5.00ms").length).toBeGreaterThanOrEqual(1);
});

test("renders infra pill links when spans have resource_attributes", () => {
  const spans = [
    {
      ...baseSpan,
      resource_attributes: {
        "k8s.pod.name": "checkout-pod-1",
        "host.name": "node-3",
      },
    },
    {
      ...baseSpan,
      span_id: "222",
      resource_attributes: {
        "k8s.pod.name": "checkout-pod-1", // duplicate — should deduplicate
      },
    },
  ];

  render(<TraceDetail traceId="abc" spans={spans} />, { wrapper });

  const podLink = screen.getByRole("link", { name: "pod: checkout-pod-1" });
  expect(podLink).toBeInTheDocument();
  expect(podLink).toHaveAttribute("href", "/infrastructure/pod/checkout-pod-1");

  const hostLink = screen.getByRole("link", { name: "host: node-3" });
  expect(hostLink).toBeInTheDocument();
  expect(hostLink).toHaveAttribute("href", "/infrastructure/host/node-3");

  // Deduplicated — only one pod link
  expect(screen.getAllByRole("link", { name: "pod: checkout-pod-1" })).toHaveLength(1);
});

test("omits infra section entirely when no span has resource_attributes", () => {
  render(
    <QueryClientProvider client={queryClient}>
      <TenantContextProvider>
        <TimeDisplayProvider>
          <TraceDetail traceId="abc" spans={[baseSpan]} />
        </TimeDisplayProvider>
      </TenantContextProvider>
    </QueryClientProvider>,
  );
  expect(screen.queryByText(/Infrastructure/)).not.toBeInTheDocument();
});

test("omits infra section when resource_attributes has no recognised infra keys", () => {
  const spans = [
    {
      ...baseSpan,
      resource_attributes: { "custom.attr": "value" },
    },
  ];
  render(<TraceDetail traceId="abc" spans={spans} />, { wrapper });
  expect(screen.queryByText(/Infrastructure/)).not.toBeInTheDocument();
});

test("span context panel scrolls internally when content overflows", () => {
  const span = {
    ...baseSpan,
    attributes: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`attr.${i}`, `value-${i}`])),
  };
  render(<TraceDetail traceId="abc" spans={[span]} />, { wrapper });

  fireEvent.click(screen.getByRole("button", { name: /checkout: POST \/order/ }));

  const panel = screen.getByRole("complementary", { name: "Selected span context" });
  expect(panel).toHaveClass("overflow-y-auto");
});

test("renders page-header with Traces eyebrow and truncated trace ID", () => {
  render(<TraceDetail traceId="abcdef1234567890xyz" spans={[baseSpan]} />, { wrapper });
  expect(screen.getByText("Traces")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("abcdef1234567890…");
});

test("renders Back to traces link", () => {
  render(<TraceDetail traceId="abc" spans={[baseSpan]} />, { wrapper });
  const link = screen.getByRole("link", { name: "Back to traces" });
  expect(link).toBeInTheDocument();
  expect(link).toHaveAttribute("href", "/traces");
});

test("renders Compare trace link that preloads the current trace id", () => {
  render(<TraceDetail traceId="abc" spans={[baseSpan]} />, { wrapper });
  const link = screen.getByRole("link", { name: "Compare trace" });
  expect(link).toBeInTheDocument();
  expect(link).toHaveAttribute("href", "/traces/compare?left=abc");
});

test("renders MetricCard row with span count, duration, services, and errors", () => {
  const errorSpan: Span = { ...baseSpan, span_id: "222", status_code: "ERROR" };
  render(<TraceDetail traceId="abc" spans={[baseSpan, errorSpan]} />, { wrapper });
  expect(screen.getByText("Total Spans")).toBeInTheDocument();
  expect(screen.getByText("Duration")).toBeInTheDocument();
  expect(screen.getByText("Services")).toBeInTheDocument();
  expect(screen.getByText("Errors")).toBeInTheDocument();
});

test("Errors MetricCard is present when there are error spans", () => {
  const errorSpan: Span = { ...baseSpan, span_id: "222", status_code: "ERROR" };
  render(<TraceDetail traceId="abc" spans={[baseSpan, errorSpan]} />, { wrapper });
  expect(screen.getByText("Errors")).toBeInTheDocument();
});

test("waterfall row for an error span has the error border accent and an ERROR badge", () => {
  const errorSpan: Span = { ...baseSpan, span_id: "222", status_code: "ERROR" };
  render(<TraceDetail traceId="abc" spans={[baseSpan, errorSpan]} />, { wrapper });

  // baseSpan and errorSpan share the same service/operation text, so scope the
  // assertion to the row containing the ERROR badge rather than by row text.
  const errorBadges = screen.getAllByText("ERROR");
  expect(errorBadges.length).toBeGreaterThanOrEqual(1);
  const errorRow = errorBadges[0].closest('[role="button"]');
  expect(errorRow).not.toBeNull();
  expect(errorRow).toHaveClass("border-l-[var(--bad)]");
});

test("waterfall row for a non-error span has no error border accent or ERROR badge", () => {
  render(<TraceDetail traceId="abc" spans={[baseSpan]} />, { wrapper });

  const row = screen.getByRole("button", { name: /POST \/order/ });
  expect(row).not.toHaveClass("border-l-[var(--bad)]");
  expect(screen.queryByText("ERROR")).not.toBeInTheDocument();
});

test("renders service color legend with unique service names", () => {
  const paymentSpan = {
    ...baseSpan,
    span_id: "222",
    service_name: "payment",
  };
  render(<TraceDetail traceId="abc" spans={[baseSpan, paymentSpan]} />, { wrapper });
  const legend = screen.getByRole("region", { name: "Service color legend" });
  expect(legend).toBeInTheDocument();
  expect(legend).toHaveTextContent("checkout");
  expect(legend).toHaveTextContent("payment");
});

test("service color legend deduplicates services", () => {
  const span2 = { ...baseSpan, span_id: "222" };
  render(<TraceDetail traceId="abc" spans={[baseSpan, span2]} />, { wrapper });
  const legend = screen.getByRole("region", { name: "Service color legend" });
  expect(legend.querySelectorAll("span[aria-hidden]")).toHaveLength(1);
});

test("waterfall is wrapped in a Panel with Spans heading", () => {
  render(<TraceDetail traceId="abc" spans={[baseSpan]} />, { wrapper });
  expect(screen.getByText("Spans")).toBeInTheDocument();
  expect(screen.getByText("Waterfall")).toBeInTheDocument();
});

test("correlated logs panel shows Trace-correlated logs title when no span selected", () => {
  render(<TraceDetail traceId="abc" spans={[baseSpan]} />, { wrapper });
  expect(screen.getByText("Trace-correlated logs")).toBeInTheDocument();
  expect(screen.getByText("Correlation")).toBeInTheDocument();
});

test("span context panel is not inside the horizontal scroll container", () => {
  render(<TraceDetail traceId="abc" spans={[baseSpan]} />, { wrapper });
  fireEvent.click(screen.getByRole("button", { name: /checkout: POST \/order/ }));

  const panel = screen.getByRole("complementary", { name: "Selected span context" });
  // If the panel is inside overflow-x-auto, opening it widens the scroll area
  // and the panel overflows to the right instead of pushing the waterfall left.
  expect(panel.closest(".overflow-x-auto")).toBeNull();
});

test("sorts waterfall spans in DFS parent-child order and guards cyclic parent_span_id", () => {
  const root: Span = { ...baseSpan, span_id: "root", operation_name: "ROOT_OP", start_time_unix_nano: 0 };
  const childA: Span = {
    ...baseSpan,
    span_id: "child-a",
    parent_span_id: "root",
    operation_name: "CHILD_A",
    start_time_unix_nano: 1000,
  };
  const grandchild: Span = {
    ...baseSpan,
    span_id: "grand-a",
    parent_span_id: "child-a",
    operation_name: "GRAND_A",
    start_time_unix_nano: 1500,
  };
  const childB: Span = {
    ...baseSpan,
    span_id: "child-b",
    parent_span_id: "root",
    operation_name: "CHILD_B",
    start_time_unix_nano: 2000,
  };
  render(<TraceDetail traceId="abc" spans={[root, childB, childA, grandchild]} />, { wrapper });
  const rows = screen.getAllByRole("button").map((el) => el.textContent ?? "");
  const order = rows
    .map((t) => ["ROOT_OP", "CHILD_A", "GRAND_A", "CHILD_B"].find((op) => t.includes(op)))
    .filter((op): op is string => Boolean(op));
  expect(order).toEqual(["ROOT_OP", "CHILD_A", "GRAND_A", "CHILD_B"]);

  const cyc1: Span = { ...baseSpan, span_id: "c1", parent_span_id: "c2", operation_name: "CYC1" };
  const cyc2: Span = { ...baseSpan, span_id: "c2", parent_span_id: "c1", operation_name: "CYC2" };
  render(<TraceDetail traceId="cyc" spans={[cyc1, cyc2]} />, { wrapper });
  expect(screen.getByText(/CYC1/)).toBeInTheDocument();
});

test("handles empty spans without Infinityms and renders span status_message", () => {
  render(<TraceDetail traceId="empty" spans={[]} />, { wrapper });
  expect(screen.getByText("0.00ms")).toBeInTheDocument();
  expect(screen.queryByText(/Infinity/)).not.toBeInTheDocument();

  const errSpan: Span = {
    ...baseSpan,
    span_id: "err-1",
    status_code: "ERROR",
    status_message: "connection refused to postgres",
  };
  render(<TraceDetail traceId="abc" spans={[errSpan]} />, { wrapper });
  fireEvent.click(screen.getByRole("button", { name: /POST \/order/ }));
  expect(screen.getByText("connection refused to postgres")).toBeInTheDocument();
});

test("TraceDetailPage renders ErrorState with Retry when fetch fails", async () => {
  vi.mocked(useRuntime).mockReturnValue({
    traces: {
      get: vi.fn(async () => {
        throw new Error("trace store unavailable");
      }),
    },
    logs: { search: vi.fn(), context: vi.fn() },
  } as unknown as RuntimeApi);

  render(<TraceDetailPage />, { wrapper });
  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load trace/i);
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});

test("supports span search, collapse/expand, flamegraph, critical path, OTel v1.21+ semconv, parent link, and initialSpanId", () => {
  const root: Span = {
    ...baseSpan,
    span_id: "root-1",
    operation_name: "GET /api",
    start_time_unix_nano: 0,
    end_time_unix_nano: 10_000_000,
    duration_ns: 10_000_000,
  };
  const child: Span = {
    ...baseSpan,
    span_id: "child-1",
    parent_span_id: "root-1",
    service_name: "db",
    operation_name: "SELECT orders",
    start_time_unix_nano: 2_000_000,
    end_time_unix_nano: 9_000_000,
    duration_ns: 7_000_000,
    attributes: {
      "db.system.name": "postgresql",
      "db.query.text": "SELECT * FROM orders",
    },
  };

  render(<TraceDetail traceId="abc" spans={[root, child]} initialSpanId="child-1" />, { wrapper });

  const panel = screen.getByRole("complementary", { name: "Selected span context" });
  expect(panel).toHaveTextContent("postgresql");
  expect(panel).toHaveTextContent("SELECT * FROM orders");
  expect(screen.getByRole("button", { name: /Select parent span root-1/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Critical path" }));
  expect(screen.getByRole("button", { name: "Critical path" })).toHaveAttribute("aria-pressed", "true");

  fireEvent.click(screen.getByRole("button", { name: "Flamegraph" }));
  expect(screen.getByTestId("trace-flamegraph")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Waterfall view" }));
  fireEvent.click(screen.getByRole("button", { name: /Collapse children of root-1/i }));
  expect(screen.queryByRole("button", { name: /db: SELECT orders/ })).not.toBeInTheDocument();
  expect(screen.getByText("+1")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  fireEvent.change(screen.getByLabelText("Search spans"), { target: { value: "SELECT" } });
  expect(screen.getByTestId("span-search-count")).toHaveTextContent("1 / 2");

  // Flamegraph applies search dimming, critical-path highlight, aria-pressed, and full-width ruler
  fireEvent.click(screen.getByRole("button", { name: "Flamegraph" }));
  const flamegraph = screen.getByTestId("trace-flamegraph");
  const rootBtn = flamegraph.querySelector("button[title*='GET /api']") as HTMLButtonElement;
  const childBtn = flamegraph.querySelector("button[title*='SELECT orders']") as HTMLButtonElement;
  expect(rootBtn.className).toContain("opacity-35");
  expect(childBtn.className).not.toContain("opacity-35");
  expect(childBtn.className).toContain("ring-[var(--warn)]");
  expect(childBtn).toHaveAttribute("aria-pressed", "true");
});

test("supports Span list view, Service Time Breakdown, Jump to first error, Export JSON, and SpanContextPanel metrics", () => {
  const epochBase = 1_777_822_609_000_000_000;
  const root: Span = {
    ...baseSpan,
    span_id: "root-err",
    service_name: "gateway",
    operation_name: "GET /checkout",
    start_time_unix_nano: epochBase,
    end_time_unix_nano: epochBase + 100_000_000,
    duration_ns: 100_000_000,
    status_code: "OK",
  };
  const errChild: Span = {
    ...baseSpan,
    span_id: "child-err",
    parent_span_id: "root-err",
    service_name: "payments",
    operation_name: "POST /charge",
    start_time_unix_nano: epochBase + 20_000_000,
    end_time_unix_nano: epochBase + 85_000_000,
    duration_ns: 65_000_000,
    status_code: "ERROR",
    status_message: "card declined",
  };

  render(<TraceDetail traceId="trace-epoch" spans={[root, errChild]} />, { wrapper });

  // Export JSON & Jump to first error buttons present
  expect(screen.getByRole("button", { name: /Export JSON/i })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Jump to first error/i }));

  const panel = screen.getByRole("complementary", { name: "Selected span context" });
  expect(panel).toHaveTextContent("card declined");
  expect(panel).toHaveTextContent("+20.00ms");
  expect(panel).toHaveTextContent("65.0%");
  expect(panel.querySelector('a[href="/services/payments"]')).toBeInTheDocument();

  // Service time breakdown
  fireEvent.click(screen.getByRole("button", { name: /Service Time Breakdown/i }));
  const breakdown = screen.getByTestId("service-time-breakdown");
  expect(breakdown).toHaveTextContent("gateway");
  expect(breakdown).toHaveTextContent("payments");

  // Span list view
  fireEvent.click(screen.getByRole("button", { name: "Span list" }));
  expect(screen.getByRole("table", { name: "Span list" })).toHaveTextContent("POST /charge");
});
