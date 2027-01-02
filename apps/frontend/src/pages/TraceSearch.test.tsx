import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { TimeDisplayProvider } from "../lib/timeDisplay";
import { TenantContextProvider } from "../hooks/useTenantContext";
import { RuntimeProvider } from "../hooks/useRuntime";
import type { TraceResponse } from "../api/traces";
import TraceSearch, { TraceContextSidebar } from "./TraceSearch";

const FIXED_TO_MS = 1_700_100_000_000;
const FIXED_FROM_MS = FIXED_TO_MS - 60 * 60 * 1000;

vi.mock("../hooks/useGlobalDateRange", async () => {
  const { useState } = await import("react");
  return {
    useGlobalDateRange: () => {
      const [range, setRange] = useState<{ fromMs: number; toMs: number } | null>(null);
      return {
        preset: range ? null : "1h",
        fromMs: range?.fromMs ?? FIXED_FROM_MS,
        toMs: range?.toMs ?? FIXED_TO_MS,
        setPreset: vi.fn(),
        setCustomRange: (fromMs: number, toMs: number) => setRange({ fromMs, toMs }),
        clearCustomRange: () => setRange(null),
      };
    },
  };
});

/** NLQ trace row returned by execute_trace_query */
const nlqTraceRows = [
  {
    trace_id: "trace-abc-1234567890",
    root_service: "checkout",
    root_operation: "GET /checkout",
    duration_ms: 5,
    status_code: "OK",
    environment: "prod",
    start_time_unix_nano: 1,
  },
];

vi.mock("../api/nlq", () => ({
  submitNlqQuery: vi.fn(async () => ({
    type: "frame",
    frame: {
      frame_type: "table",
      x_field: null,
      y_field: null,
      series_field: null,
      unit: null,
      suggested_visualization: "table",
      field_roles: [],
      data: nlqTraceRows,
      nlq_ir: {},
      source_sql: "",
      time_range: { from: "now-1h", to: "now" },
      signal_types: ["traces"],
      sample_rate: null,
      approximation_statement: "",
    },
  })),
}));

vi.mock("../api/traces", () => ({
  fetchTraceHistogram: vi.fn(async () => ({ buckets: [] })),
  searchTraces: vi.fn(async () => ({ traces: [], total: 0, facets: {} })),
  getTrace: vi.fn(async () => ({ trace_id: "trace-1", spans: [], events: [] })),
}));

vi.mock("../api/dashboards", () => ({
  listDashboards: vi.fn(async () => ({ items: [] })),
  getDashboard: vi.fn(),
  updateDashboard: vi.fn(),
  deleteDashboard: vi.fn(),
  exportDashboard: vi.fn(),
  importDashboard: vi.fn(),
  createDashboard: vi.fn(async () => ({
    dashboard_id: "dash-1",
    name: "Promoted trace query",
    panels: [],
    created_at: "2026-04-30T00:00:00Z",
  })),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string | undefined>;
    children: ReactNode;
  }) => {
    let href = to;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        href = href.replace(`$${k}`, v);
      }
    }
    const entries = Object.entries(search ?? {}).filter(([, v]) => v !== undefined) as [string, string][];
    const qs = entries.length > 0 ? `?${new URLSearchParams(entries).toString()}` : "";
    return <a href={`${href}${qs}`}>{children}</a>;
  },
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));

const { fetchTraceHistogram } = await import("../api/traces");

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, i) => ({
        key: i,
        index: i,
        start: i * 40,
        end: (i + 1) * 40,
      })),
    getTotalSize: () => count * 40,
    measureElement: (_el: Element | null) => {},
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/traces");
  window.localStorage.clear();
});

function renderTraceSearch() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <TenantContextProvider>
      <RuntimeProvider>
        <QueryClientProvider client={client}>
          <TimeDisplayProvider>
            <TraceSearch />
          </TimeDisplayProvider>
        </QueryClientProvider>
      </RuntimeProvider>
    </TenantContextProvider>,
  );
}

test("queries traces via NLQ execute on load", async () => {
  const { submitNlqQuery } = await import("../api/nlq");
  renderTraceSearch();

  await waitFor(() =>
    expect(submitNlqQuery).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ mode: "execute", base_ir: expect.objectContaining({ signals: ["traces"] }) }),
    ),
  );
});

test("renders the trace explorer shell and named results table", async () => {
  renderTraceSearch();

  await waitFor(() => expect(screen.getByText("Explorer")).toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "Traces" })).toBeInTheDocument();

  const table = await screen.findByRole("table", { name: "Trace results" });
  expect(within(table).getByRole("columnheader", { name: "Trace ID" })).toBeInTheDocument();
  expect(within(table).getByRole("columnheader", { name: "Duration" })).toBeInTheDocument();
  expect(within(table).getByText("GET /checkout")).toBeInTheDocument();
});

test("renders a visible trace histogram from search results when histogram buckets are empty", async () => {
  renderTraceSearch();

  const histogram = await screen.findByRole("region", { name: "Trace volume histogram" });
  const traceBar = histogram.querySelector("[title*='Traces: 1']");

  expect(traceBar).toBeInTheDocument();
});

test("filters traces by histogram bucket selection and shows range notice", async () => {
  const { submitNlqQuery } = await import("../api/nlq");
  const start = FIXED_FROM_MS + 60_000;
  const end = start + 60_000;
  vi.mocked(fetchTraceHistogram).mockResolvedValueOnce({
    buckets: [{ start_ms: start, end_ms: end, count: 7 }],
  });
  renderTraceSearch();

  const histogram = await screen.findByRole("region", { name: "Trace volume histogram" });
  expect(within(histogram).queryByRole("button", { name: "Reset zoom" })).not.toBeInTheDocument();
  const bucket = await within(histogram).findByRole("button", { name: /Zoom to .+, 7 total/ });
  fireEvent.keyDown(bucket, { key: "Enter" });

  const timeRange = { from: String(start * 1_000_000), to: String(end * 1_000_000) };
  await waitFor(() =>
    expect(submitNlqQuery).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ base_ir: expect.objectContaining({ time_range: timeRange }) }),
    ),
  );
  expect(within(histogram).getByRole("button", { name: "Reset zoom" })).toBeVisible();
  const label = (ms: number) =>
    new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  expect(within(histogram).getByText(`Count (traces) · ${label(start)}–${label(end)}`)).toBeVisible();
});

test("selecting a trace opens context sidebar that scrolls internally", async () => {
  renderTraceSearch();

  await screen.findByRole("table", { name: "Trace results" });
  // The trace-id link stops propagation (it navigates to the full trace
  // page), so click another cell in the row to exercise row selection.
  fireEvent.click(screen.getByText("GET /checkout"));

  const sidebar = screen.getByRole("complementary", { name: "Selected trace context" });
  expect(within(sidebar).getByText("Root Span Details")).toBeInTheDocument();
  expect(sidebar).toHaveClass("overflow-y-auto");
});

test("toggles trace fields as table columns from the context panel", async () => {
  renderTraceSearch();
  const table = await screen.findByRole("table", { name: "Trace results" });
  fireEvent.click(screen.getByText("GET /checkout"));
  const sidebar = screen.getByRole("complementary", { name: "Selected trace context" });

  fireEvent.click(within(sidebar).getByRole("button", { name: "Remove operation column" }));
  expect(within(table).queryByRole("columnheader", { name: "Operation" })).not.toBeInTheDocument();
  expect(within(table).queryByText("GET /checkout")).not.toBeInTheDocument();
  fireEvent.click(within(sidebar).getByRole("button", { name: "Add operation as a column" }));
  expect(within(table).getByRole("columnheader", { name: "Operation" })).toBeInTheDocument();
  expect(within(table).getByText("GET /checkout")).toBeInTheDocument();

  fireEvent.click(within(sidebar).getByRole("button", { name: "Remove service.name column" }));
  expect(within(table).queryByRole("columnheader", { name: "service.name" })).not.toBeInTheDocument();
  fireEvent.click(within(sidebar).getByRole("button", { name: "Add service.name as a column" }));
  expect(within(table).getByRole("columnheader", { name: "service.name" })).toBeInTheDocument();

  fireEvent.click(within(sidebar).getByRole("button", { name: "Remove status column" }));
  expect(within(table).queryByRole("columnheader", { name: "Status" })).not.toBeInTheDocument();
  expect(within(sidebar).getByRole("status")).toHaveTextContent("OK");
});

test("persists column visibility across remounts", async () => {
  const { unmount } = renderTraceSearch();
  await screen.findByRole("table", { name: "Trace results" });
  fireEvent.click(screen.getByText("GET /checkout"));
  const sidebar = screen.getByRole("complementary", { name: "Selected trace context" });
  fireEvent.click(within(sidebar).getByRole("button", { name: "Remove service.name column" }));
  unmount();

  renderTraceSearch();
  const table = await screen.findByRole("table", { name: "Trace results" });
  expect(within(table).queryByRole("columnheader", { name: "service.name" })).not.toBeInTheDocument();
});

test("reordering columns via the picker changes the table header order", async () => {
  renderTraceSearch();
  const table = await screen.findByRole("table", { name: "Trace results" });

  fireEvent.click(screen.getByRole("button", { name: /columns/i }));
  const durationRow = screen.getByLabelText("duration").closest("[draggable]") as HTMLElement;
  const startTimeRow = screen.getByLabelText("start_time").closest("[draggable]") as HTMLElement;
  fireEvent.dragStart(durationRow);
  fireEvent.dragOver(startTimeRow);
  fireEvent.drop(startTimeRow);

  const headers = within(table)
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  expect(headers[0]).toBe("Duration");
  expect(headers[1]).toBe("Time");
});

test("removing trace_id still allows row selection and full-trace navigation", async () => {
  renderTraceSearch();
  await screen.findByRole("table", { name: "Trace results" });
  fireEvent.click(screen.getByText("GET /checkout"));
  let sidebar = screen.getByRole("complementary", { name: "Selected trace context" });
  fireEvent.click(within(sidebar).getByRole("button", { name: "Remove trace_id column" }));
  expect(screen.queryByRole("columnheader", { name: "Trace ID" })).not.toBeInTheDocument();
  fireEvent.click(within(sidebar).getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByText("GET /checkout"));
  sidebar = screen.getByRole("complementary", { name: "Selected trace context" });
  expect(within(sidebar).getByRole("link", { name: "View Full Trace Explorer" })).toHaveAttribute(
    "href",
    "/traces/trace-abc-1234567890",
  );
});

test("toggles an arbitrary resolvable trace attribute from the context sidebar", () => {
  const trace: TraceResponse = {
    trace_id: "trace-attribute",
    events: [],
    spans: [
      {
        tenant_id: "tenant",
        trace_id: "trace-attribute",
        span_id: "span",
        service_name: "checkout",
        service_namespace: "",
        service_version: "",
        operation_name: "GET /checkout",
        span_kind: "SERVER",
        start_time_unix_nano: 1,
        end_time_unix_nano: 2,
        duration_ns: 1,
        status_code: "OK",
        status_message: "",
        attributes: { "http.route": "/checkout" },
        resource_attributes: { "k8s.pod.name": "checkout-7f9" },
        environment: "",
        host_id: "",
        workload: "",
        deployment_id: "",
      },
    ],
  };
  const onToggleColumn = vi.fn();
  render(
    <TimeDisplayProvider>
      <TraceContextSidebar
        trace={trace}
        onClose={vi.fn()}
        visibleColumns={[]}
        onToggleColumn={onToggleColumn}
      />
    </TimeDisplayProvider>,
  );
  const sidebar = screen.getByRole("complementary", { name: "Selected trace context" });
  fireEvent.click(within(sidebar).getByRole("button", { name: "Add span.http.route as a column" }));
  expect(onToggleColumn).toHaveBeenCalledWith("span.http.route");
  expect(within(sidebar).getByText("/checkout")).toBeInTheDocument();
  expect(
    within(sidebar).getByRole("button", { name: "Add resource.k8s.pod.name as a column" }),
  ).toBeEnabled();
});

test("keeps a visible trace histogram when the histogram query fails", async () => {
  vi.mocked(fetchTraceHistogram).mockRejectedValueOnce(new Error("histogram backend error"));

  renderTraceSearch();

  const histogram = await screen.findByRole("region", { name: "Trace volume histogram" });
  const traceBar = histogram.querySelector("[title*='Traces: 1']");

  expect(traceBar).toBeInTheDocument();
});

test("renders the trace summary stat-card row", async () => {
  renderTraceSearch();

  const summary = await screen.findByLabelText("Trace summary");
  expect(summary).toBeInTheDocument();
});

function nlqFrameWith(rows: typeof nlqTraceRows) {
  return {
    type: "frame",
    frame: {
      frame_type: "table",
      x_field: null,
      y_field: null,
      series_field: null,
      unit: null,
      suggested_visualization: "table",
      field_roles: [],
      data: rows,
      nlq_ir: {},
      source_sql: "",
      time_range: { from: "now-1h", to: "now" },
      signal_types: ["traces"],
      sample_rate: null,
      approximation_statement: "",
    },
  } as unknown as Awaited<ReturnType<typeof import("../api/nlq").submitNlqQuery>>;
}

test("labels the trace-count stat as capped when the list query itself returns exactly the row limit", async () => {
  const { submitNlqQuery } = await import("../api/nlq");
  // Exactly 500 rows returned is itself the signal the backend's capped
  // query hit its limit -- this must not depend on the histogram, which is a
  // different, uncapped aggregate over a different filter set.
  const manyRows = Array.from({ length: 500 }, (_, i) => ({
    ...nlqTraceRows[0],
    trace_id: `trace-${i}`,
  }));
  vi.mocked(fetchTraceHistogram).mockResolvedValue({
    buckets: [{ start_ms: 0, end_ms: 1, count: 8167 }],
  });
  vi.mocked(submitNlqQuery).mockResolvedValueOnce(nlqFrameWith(manyRows));

  renderTraceSearch();

  const summary = await screen.findByLabelText("Trace summary");
  const label = within(summary).getByText(/Traces \(capped\)/i);
  expect(label).toBeInTheDocument();
  expect(label.closest("article")).toHaveTextContent("500 of ~8167");
});

test("does not claim capped when the list has fewer rows than the limit, even if the histogram (a different filter set) totals higher", async () => {
  const { submitNlqQuery } = await import("../api/nlq");
  vi.mocked(fetchTraceHistogram).mockResolvedValue({
    buckets: [{ start_ms: 0, end_ms: 1, count: 8167 }],
  });
  vi.mocked(submitNlqQuery).mockResolvedValueOnce(nlqFrameWith(nlqTraceRows));

  renderTraceSearch();

  const summary = await screen.findByLabelText("Trace summary");
  expect(within(summary).queryByText(/Traces \(capped\)/i)).not.toBeInTheDocument();
  expect(within(summary).getByText("Total Traces")).toBeInTheDocument();
});

test("renders saved views control in trace explorer", async () => {
  renderTraceSearch();

  expect(await screen.findByRole("button", { name: /saved views/i })).toBeInTheDocument();
});

test("renders left facet sidebar, P50/P95/P99 latency summary, sort control, Export CSV, and multi-select compare link", async () => {
  const { submitNlqQuery } = await import("../api/nlq");
  vi.mocked(submitNlqQuery).mockResolvedValueOnce(
    nlqFrameWith([
      {
        ...nlqTraceRows[0],
        trace_id: "trace-fast",
        root_service: "auth",
        duration_ms: 12,
      },
      {
        ...nlqTraceRows[0],
        trace_id: "trace-slow",
        root_service: "checkout",
        duration_ms: 250,
      },
    ]),
  );

  renderTraceSearch();

  await screen.findByText("trace-fast");
  expect(screen.getByRole("complementary", { name: "Trace facets" })).toBeInTheDocument();
  expect(screen.getByTestId("trace-latency-percentiles")).toHaveTextContent(/P95/i);
  expect(screen.getByRole("button", { name: /Export CSV/i })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Sort traces"), { target: { value: "duration_desc" } });
  const rows = within(screen.getByRole("table", { name: "Trace results" })).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("trace-slow");

  fireEvent.click(screen.getByRole("checkbox", { name: "Select trace-fast for compare" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select trace-slow for compare" }));
  expect(screen.getByRole("link", { name: /Compare selected \(2\)/i })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/traces\/compare\?/),
  );
});

test("pushes status_code != ERROR for OK filter, shows compare Clear button, and adds pivot links in TraceContextSidebar", async () => {
  const { submitNlqQuery } = await import("../api/nlq");
  vi.mocked(submitNlqQuery).mockResolvedValue(
    nlqFrameWith([
      {
        ...nlqTraceRows[0],
        trace_id: "trace-ok-1",
        root_service: "checkout",
        root_operation: "GET /checkout",
        status_code: "OK",
        duration_ms: 15,
      },
      {
        ...nlqTraceRows[0],
        trace_id: "trace-err-1",
        root_service: "payments",
        root_operation: "POST /pay",
        status_code: "ERROR",
        duration_ms: 45,
      },
    ]),
  );

  renderTraceSearch();
  await screen.findByText("trace-ok-1");

  // Selecting single compare trace shows 1/2 badge + Clear button
  fireEvent.click(screen.getByRole("checkbox", { name: "Select trace-ok-1 for compare" }));
  expect(screen.getByText(/1\/2 selected/i)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Clear compare selection/i }));
  expect(screen.queryByText(/1\/2 selected/i)).not.toBeInTheDocument();

  // Clicking OK pill pushes status_code != ERROR filter to NLQ execute
  fireEvent.click(
    within(screen.getByRole("group", { name: "Filter by status" })).getByRole("button", { name: /^OK/ }),
  );
  await waitFor(() => {
    expect(vi.mocked(submitNlqQuery)).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        base_ir: expect.objectContaining({
          filters: expect.arrayContaining([
            expect.objectContaining({ field: "status_code", op: "!=", value: "ERROR" }),
          ]),
        }),
      }),
    );
  });

  // Selecting a trace opens TraceContextSidebar with pivot links
  fireEvent.click(screen.getByText("trace-ok-1").closest("tr") as HTMLElement);
  const sidebar = screen.getByRole("complementary", { name: "Selected trace context" });
  expect(within(sidebar).getByRole("link", { name: /Correlated logs/i })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/logs/),
  );
  expect(within(sidebar).getByRole("link", { name: /Service metrics/i })).toHaveAttribute(
    "href",
    expect.stringMatching(/\/metrics/),
  );
  expect(within(sidebar).getByRole("link", { name: /Service detail/i })).toHaveAttribute(
    "href",
    "/services/checkout",
  );
});
