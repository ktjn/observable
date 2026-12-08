import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import type * as dashboardsApi from "../api/dashboards";
import DashboardDetailPage, { dashboardFiltersToNlqFilters } from "./DashboardDetailPage";
import { TimeDisplayProvider } from "../lib/timeDisplay";

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 1_700_000_000_000,
    toMs: 1_700_003_600_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  }),
  presetToMs: () => 3_600_000,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useParams: () => ({ dashboardId: "dash-1" }),
    useRouter: () => ({ navigate: vi.fn() }),
    Link: ({
      children,
      to,
      params,
      search,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
      search?: Record<string, string | number | undefined>;
      children?: React.ReactNode;
    }) => {
      let href = to ? to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "") : "#";
      if (search) {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(search)) {
          if (v !== undefined && v !== "") qs.set(k, String(v));
        }
        const suffix = qs.toString();
        if (suffix) href = `${href}?${suffix}`;
      }
      return (
        <a href={href} {...props}>
          {children}
        </a>
      );
    },
  };
});

const getMock = vi.fn();
const updateMock = vi.fn();
const exportMock = vi.fn();
const nlqExecuteMock = vi.fn();

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    dashboards: { get: getMock, update: updateMock, export: exportMock },
    nlq: { execute: nlqExecuteMock },
  }),
}));

vi.mock("react-grid-layout", () => {
  type LayoutItem = { i: string; x: number; y: number; w: number; h: number };
  const MockRGL = ({
    children,
    onLayoutChange,
  }: {
    children: import("react").ReactNode;
    onLayoutChange: (layout: LayoutItem[]) => void;
  }) => (
    <div data-testid="rgl">
      <button
        type="button"
        onClick={() =>
          onLayoutChange([
            { i: "query-1", x: 3, y: 0, w: 6, h: 4 },
            { i: "text-1", x: 6, y: 0, w: 6, h: 2 },
          ])
        }
      >
        Simulate layout change
      </button>
      {children}
    </div>
  );
  MockRGL.displayName = "MockRGL";
  const useContainerWidth = () => ({ width: 1200, containerRef: { current: null }, mounted: true });
  return { GridLayout: MockRGL, useContainerWidth };
});

const queryFrame = {
  type: "frame" as const,
  frame: {
    frame_type: "table" as const,
    x_field: null,
    y_field: null,
    series_field: null,
    unit: null,
    suggested_visualization: "table",
    field_roles: [],
    data: [{ service_name: "checkout", value: 42 }],
    nlq_ir: {
      operation: "table" as const,
      signals: ["logs" as const],
      filters: [],
      group_by: [],
      time_range: { from: "1", to: "2" },
      metric: null,
      window: null,
      resolution: null,
      visualization_hint: null,
    },
    source_sql: "select 1",
    time_range: { from: "1", to: "2" },
    signal_types: ["logs" as const],
    sample_rate: null,
    approximation_statement: "Approximate operational data.",
  },
};

const dashboard: dashboardsApi.Dashboard = {
  dashboard_id: "dash-1",
  name: "Checkout Health",
  visibility: "private",
  created_at: "2026-05-10T00:00:00Z",
  panels: [
    {
      panel_id: "query-1",
      title: "Error logs",
      panel_kind: "query",
      query_kind: "logs",
      service: "checkout",
      filters: {},
      query_text: "errors in checkout",
      layout: { x: 0, y: 0, w: 6, h: 4 },
      time_range: { mode: "global" },
    },
    {
      panel_id: "text-1",
      title: "Incident notes",
      panel_kind: "text",
      filters: {},
      content: "Escalate after deploy verification.",
      layout: { x: 6, y: 0, w: 6, h: 2 },
      time_range: { mode: "global" },
    },
  ],
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TimeDisplayProvider>
        <DashboardDetailPage />
      </TimeDisplayProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  getMock.mockReset();
  updateMock.mockReset();
  exportMock.mockReset();
  nlqExecuteMock.mockReset();
  nlqExecuteMock.mockResolvedValue(queryFrame);
});

test("renders query panels through NLQ and text panels as explanation boxes", async () => {
  getMock.mockResolvedValue(dashboard);
  updateMock.mockResolvedValue(dashboard);

  renderPage();

  expect(await screen.findByRole("heading", { name: "Checkout Health" })).toBeInTheDocument();
  expect(await screen.findByText("Escalate after deploy verification.")).toBeInTheDocument();
  expect(await screen.findByText("checkout")).toBeInTheDocument();
  expect(nlqExecuteMock).toHaveBeenCalledWith(
    "test-tenant",
    expect.objectContaining({
      question: "errors in checkout",
      mode: "execute",
      service_name: "checkout",
    }),
  );
});

test("local preset time range overrides the global date range", async () => {
  vi.spyOn(Date, "now").mockReturnValue(new Date("2026-05-10T12:00:00Z").getTime());
  getMock.mockResolvedValue({
    ...dashboard,
    panels: [
      {
        ...dashboard.panels[0],
        time_range: { mode: "preset", preset: "1h" },
      },
    ],
  });
  updateMock.mockResolvedValue(dashboard);

  renderPage();

  await screen.findByRole("heading", { name: "Checkout Health" });

  await waitFor(() =>
    expect(nlqExecuteMock).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        base_ir: expect.objectContaining({
          time_range: {
            from: "1778410800000000000",
            to: "1778414400000000000",
          },
        }),
      }),
    ),
  );
});

test("add panel button opens template library and custom form submits a new query panel", async () => {
  updateMock.mockResolvedValue(dashboard);
  getMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  await screen.findByRole("button", { name: "Add panel" });
  fireEvent.click(screen.getByRole("button", { name: "Add panel" }));

  expect(await screen.findByTestId("template-custom")).toBeInTheDocument();
  fireEvent.click(screen.getByTestId("template-custom"));

  expect(await screen.findByPlaceholderText("Panel title")).toBeInTheDocument();

  fireEvent.change(screen.getByPlaceholderText("Panel title"), { target: { value: "New metric" } });

  const submitButton = screen.getAllByRole("button", { name: "Add panel" })[1];
  fireEvent.click(submitButton);

  await waitFor(() =>
    expect(updateMock).toHaveBeenCalledWith(
      "test-tenant",
      "dash-1",
      expect.objectContaining({
        panels: expect.arrayContaining([
          expect.objectContaining({
            title: "New metric",
            panel_kind: "query",
            query_kind: "logs",
            layout: expect.objectContaining({ x: 0, y: 4, w: 12, h: 4 }),
          }),
        ]),
      }),
    ),
  );
});

test("add panel form shows text content field when kind is text", async () => {
  updateMock.mockResolvedValue(dashboard);
  getMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  fireEvent.click(screen.getByRole("button", { name: "Add panel" }));
  fireEvent.click(await screen.findByTestId("template-custom"));
  await screen.findByPlaceholderText("Panel title");

  fireEvent.change(screen.getByDisplayValue("Query"), { target: { value: "text" } });

  expect(screen.getByPlaceholderText("Panel text content")).toBeInTheDocument();
  expect(
    screen.queryByPlaceholderText("Natural language question, e.g. error rate over time"),
  ).not.toBeInTheDocument();
});

test("add panel cancel button closes the form", async () => {
  getMock.mockResolvedValue(dashboard);
  updateMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  fireEvent.click(screen.getByRole("button", { name: "Add panel" }));
  fireEvent.click(await screen.findByTestId("template-custom"));
  expect(await screen.findByPlaceholderText("Panel title")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByPlaceholderText("Panel title")).not.toBeInTheDocument();
});

test("add panel from template submits pre-filled query panel", async () => {
  updateMock.mockResolvedValue(dashboard);
  getMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  fireEvent.click(screen.getByRole("button", { name: "Add panel" }));
  expect(await screen.findByTestId("template-error-rate")).toBeInTheDocument();

  fireEvent.click(screen.getByTestId("template-error-rate"));

  await waitFor(() =>
    expect(updateMock).toHaveBeenCalledWith(
      "test-tenant",
      "dash-1",
      expect.objectContaining({
        panels: expect.arrayContaining([
          expect.objectContaining({
            title: "Error rate",
            panel_kind: "query",
            query_kind: "metrics",
            query_text: "error rate over time",
            layout: expect.objectContaining({ x: 0, y: 4, w: 12, h: 4 }),
          }),
        ]),
      }),
    ),
  );
});

test("Edit layout button enters edit mode showing Done and Cancel", async () => {
  getMock.mockResolvedValue(dashboard);
  updateMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit layout" }));

  expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit layout" })).not.toBeInTheDocument();
});

test("Cancel exits edit mode without calling updateDashboard", async () => {
  updateMock.mockResolvedValue(dashboard);
  getMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  fireEvent.click(screen.getByRole("button", { name: "Edit layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Simulate layout change" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(screen.getByRole("button", { name: "Edit layout" })).toBeInTheDocument();
  expect(updateMock).not.toHaveBeenCalled();
});

test("Done saves staged layout to API and exits edit mode", async () => {
  updateMock.mockResolvedValue(dashboard);
  getMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  fireEvent.click(screen.getByRole("button", { name: "Edit layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Simulate layout change" }));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));

  await waitFor(() =>
    expect(updateMock).toHaveBeenCalledWith(
      "test-tenant",
      "dash-1",
      expect.objectContaining({
        panels: expect.arrayContaining([
          expect.objectContaining({
            panel_id: "query-1",
            layout: { x: 3, y: 0, w: 6, h: 4 },
          }),
        ]),
      }),
    ),
  );

  await waitFor(() => expect(screen.getByRole("button", { name: "Edit layout" })).toBeInTheDocument());
});

test("panel shows ErrorState when the panel query fails", async () => {
  getMock.mockResolvedValue(dashboard);
  updateMock.mockResolvedValue(dashboard);
  nlqExecuteMock.mockRejectedValue(new Error("upstream timeout"));

  renderPage();

  await screen.findByRole("heading", { name: "Checkout Health" });
  expect(await screen.findByText("Panel query failed")).toBeInTheDocument();
  expect(await screen.findByText(/upstream timeout/)).toBeInTheDocument();
});

test("panel shows EmptyState when the query returns no frame data", async () => {
  getMock.mockResolvedValue(dashboard);
  updateMock.mockResolvedValue(dashboard);
  nlqExecuteMock.mockResolvedValue({ type: "text", text: "no data" } as never);

  renderPage();

  await screen.findByRole("heading", { name: "Checkout Health" });
  expect(await screen.findByText("No panel data")).toBeInTheDocument();
});

test("dashboard shows ErrorState when the dashboard fails to load", async () => {
  getMock.mockRejectedValue(new Error("dashboard fetch failed"));

  renderPage();

  expect(await screen.findByText("Dashboard could not be loaded")).toBeInTheDocument();
});

test("metrics panels without query text execute a metric catalog base IR", async () => {
  getMock.mockResolvedValue({
    ...dashboard,
    panels: [
      {
        ...dashboard.panels[0],
        query_kind: "metrics",
        query_text: undefined,
        service: undefined,
        filters: { name: "request", type: "histogram", environment: "prod" },
      },
    ],
  });
  updateMock.mockResolvedValue(dashboard);

  renderPage();

  await screen.findByRole("heading", { name: "Checkout Health" });

  await waitFor(() =>
    expect(nlqExecuteMock).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        question: undefined,
        mode: "execute",
        base_ir: expect.objectContaining({
          operation: "catalog",
          signals: ["metrics"],
          catalog_field: "metric_name",
          filters: expect.arrayContaining([
            { field: "metric_name", op: "=", value: "request" },
            { field: "metric_type", op: "=", value: "histogram" },
            { field: "environment", op: "=", value: "prod" },
          ]),
        }),
      }),
    ),
  );
});

test("governance metadata does not fabricate owner or purpose when absent", async () => {
  getMock.mockResolvedValue(dashboard);
  renderPage();

  await screen.findByRole("heading", { name: "Checkout Health" });
  const gov = screen.getByTestId("dashboard-governance-meta");
  expect(gov).toHaveTextContent("Owner: Unassigned");
  expect(gov).toHaveTextContent("Purpose: Not specified");
  expect(gov).not.toHaveTextContent("Platform Operations");
  expect(gov).not.toHaveTextContent("Operational service & telemetry overview");
});

test("supports Close on template library, Markdown template, Edit drawer outside grid, ConfirmDialog on panel delete, and $service variable", async () => {
  getMock.mockResolvedValue({
    ...dashboard,
    panels: [
      dashboard.panels[0],
      {
        ...dashboard.panels[1],
        content: "## Runbook Steps\n- Check pods",
      },
    ],
  });
  updateMock.mockResolvedValue(dashboard);

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });
  expect(screen.getByRole("heading", { name: "Runbook Steps" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Add panel" }));
  expect(await screen.findByTestId("template-markdown-notes")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByTestId("template-markdown-notes")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Edit panel Error logs" }));
  const drawer = screen.getByRole("complementary", { name: "Edit panel drawer" });
  expect(drawer).toBeInTheDocument();
  expect(drawer.closest('[data-testid="rgl"]')).toBeNull();
  fireEvent.click(drawer.querySelector('button[type="button"]') as HTMLButtonElement);

  fireEvent.click(screen.getByRole("button", { name: "Delete panel Error logs" }));
  expect(updateMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm Delete Panel" }));
  await waitFor(() => expect(updateMock).toHaveBeenCalled());

  nlqExecuteMock.mockClear();
  fireEvent.change(screen.getByLabelText("Dashboard service variable"), {
    target: { value: "payments" },
  });
  await waitFor(() =>
    expect(nlqExecuteMock).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({ service_name: "payments" }),
    ),
  );
});

test("resets EditPanelForm state when switching edited panels and preserves form on failed save", async () => {
  getMock.mockResolvedValue({
    ...dashboard,
    panels: [
      dashboard.panels[0],
      {
        ...dashboard.panels[1],
        title: "Second Panel",
        content: "Second content",
      },
    ],
  });
  updateMock.mockRejectedValueOnce(new Error("Save failed: 500"));

  renderPage();
  await screen.findByRole("heading", { name: "Checkout Health" });

  fireEvent.click(screen.getByRole("button", { name: "Edit panel Error logs" }));
  const drawer = screen.getByRole("complementary", { name: "Edit panel drawer" });
  expect((within(drawer).getByLabelText("Title") as HTMLInputElement).value).toBe("Error logs");

  fireEvent.click(screen.getByRole("button", { name: "Edit panel Second Panel" }));
  const switchedTitleInput = within(
    screen.getByRole("complementary", { name: "Edit panel drawer" }),
  ).getByLabelText("Title") as HTMLInputElement;
  expect(switchedTitleInput.value).toBe("Second Panel");

  fireEvent.submit(switchedTitleInput.closest("form") as HTMLFormElement);
  expect(await screen.findByRole("alert")).toHaveTextContent(/Save failed/i);
  expect(screen.getByRole("complementary", { name: "Edit panel drawer" })).toBeInTheDocument();
});

test("dashboardFiltersToNlqFilters maps promoted metric_name, status_filter, and severity_filter fields", () => {
  expect(
    dashboardFiltersToNlqFilters({
      metric_name: "http.server.duration",
      status_filter: "error",
      severity_filter: "ERROR",
      environment: "staging",
    }),
  ).toEqual([
    { field: "metric_name", op: "=", value: "http.server.duration" },
    { field: "environment", op: "=", value: "staging" },
    { field: "status_code", op: "=", value: "ERROR" },
    { field: "severity_number", op: ">=", value: "17" },
  ]);

  expect(dashboardFiltersToNlqFilters({ status_filter: "ok", severity_filter: "warn" })).toEqual([
    { field: "status_code", op: "!=", value: "ERROR" },
    { field: "severity_number", op: ">=", value: "13" },
  ]);
});

test("wires Retry on page and panel errors, Export JSON, Refresh, Unsaved layout badge, per-panel time range, Duplicate, Explore link, and $service clear", async () => {
  getMock.mockRejectedValueOnce(new Error("initial load failed"));
  renderPage();
  await screen.findByText("Dashboard could not be loaded");
  getMock.mockResolvedValue(dashboard);
  updateMock.mockResolvedValue(dashboard);
  exportMock.mockResolvedValue({ schema_version: "1", name: "Checkout Health", panels: [] });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:dash");
  vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("heading", { name: "Checkout Health" });

  // Header controls: back link, Export JSON, Refresh
  expect(screen.getByRole("link", { name: /Dashboards/i })).toHaveAttribute("href", "/dashboards");
  fireEvent.click(screen.getByRole("button", { name: "Export JSON" }));
  await waitFor(() => expect(exportMock).toHaveBeenCalledWith("test-tenant", "dash-1"));

  nlqExecuteMock.mockRejectedValueOnce(new Error("transient panel error"));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("Panel query failed")).toBeInTheDocument();
  nlqExecuteMock.mockResolvedValue(queryFrame);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByText("Panel query failed")).not.toBeInTheDocument());

  // Explore link & Duplicate panel
  const exploreLink = screen.getByRole("link", { name: /Explore/i });
  expect(exploreLink).toHaveAttribute("href", expect.stringContaining("/logs?"));
  expect(exploreLink).toHaveAttribute("href", expect.stringContaining("service=checkout"));

  fireEvent.click(screen.getByRole("button", { name: "Duplicate panel Error logs" }));
  await waitFor(() =>
    expect(updateMock).toHaveBeenCalledWith(
      "test-tenant",
      "dash-1",
      expect.objectContaining({
        panels: expect.arrayContaining([expect.objectContaining({ title: "Error logs (Copy)" })]),
      }),
    ),
  );

  // Unsaved layout badge in edit mode
  fireEvent.click(screen.getByRole("button", { name: "Edit layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Simulate layout change" }));
  expect(screen.getByText("Unsaved layout")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // $service variable clear button + datalist
  const svcInput = screen.getByLabelText("Dashboard service variable") as HTMLInputElement;
  expect(svcInput.getAttribute("list")).toBe("dashboard-service-options");
  fireEvent.change(svcInput, { target: { value: "payments" } });
  fireEvent.click(screen.getByRole("button", { name: "Clear service variable" }));
  expect(svcInput.value).toBe("");

  // Per-panel time range in AddPanelForm
  fireEvent.click(screen.getByRole("button", { name: "Add panel" }));
  fireEvent.click(await screen.findByTestId("template-custom"));
  fireEvent.change(screen.getByPlaceholderText("Panel title"), { target: { value: "Timed Logs" } });
  fireEvent.change(screen.getByLabelText("Time range"), { target: { value: "15m" } });
  const submitButton = screen.getAllByRole("button", { name: "Add panel" })[1];
  fireEvent.click(submitButton);
  await waitFor(() =>
    expect(updateMock).toHaveBeenCalledWith(
      "test-tenant",
      "dash-1",
      expect.objectContaining({
        panels: expect.arrayContaining([
          expect.objectContaining({
            title: "Timed Logs",
            time_range: { mode: "preset", preset: "15m" },
          }),
        ]),
      }),
    ),
  );
});
