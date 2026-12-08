import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import InfrastructureInventoryPage from "./InfrastructureInventoryPage";
import InfrastructureDetailPage from "./InfrastructureDetailPage";
import { TimeDisplayProvider } from "../lib/timeDisplay";
import type { InfrastructureDetailResponse, InfrastructureEntitySummary } from "../api/infrastructure";

const navigateMock = vi.fn();
let mockParams: { entityType?: string; entityId?: string } = {
  entityType: "pod",
  entityId: "pod-1",
};
let mockSearch: Record<string, string | undefined> = {};
let mockEnvironment: string | null = null;

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    getRouteApi: () => ({
      useSearch: () => mockSearch,
    }),
    useNavigate: () => navigateMock,
    useParams: () => mockParams,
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
      if (search) {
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
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 1_700_000_000_000,
    toMs: 1_700_003_600_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  }),
}));

const nlqExecuteMock = vi.fn();
const infraGetMock = vi.fn();
const infraListMock = vi.fn();

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    nlq: { execute: nlqExecuteMock },
    infrastructure: { get: infraGetMock, list: infraListMock },
    setup: { getConfig: vi.fn(async () => ({ llm_provider: "remote" })) },
  }),
}));

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <TimeDisplayProvider>{ui}</TimeDisplayProvider>
    </QueryClientProvider>
  );
}

const unknownEntity: InfrastructureEntitySummary = {
  entity_type: "pod",
  entity_id: "pod-unknown",
  display_name: "checkout-pod-unknown",
  parent_id: "ns-prod",
  parent_display_name: "prod",
  environment: "production",
  health_state: "unknown",
  last_seen_unix_nano: 1_700_000_000_000_000_000,
  related_services: ["checkout"],
  log_rate_per_minute: null,
  error_rate: null,
  restart_count: null,
  cpu_usage: null,
  memory_usage: null,
  disk_usage: null,
  network_io: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSearch = {};
  mockEnvironment = null;
  mockParams = { entityType: "pod", entityId: "pod-unknown" };
  infraListMock.mockResolvedValue({ items: [] });
});

describe("Infrastructure truth & error handling", () => {
  test("inventory renders unknown health state as Unknown, never Healthy, and includes it in filter pills", async () => {
    nlqExecuteMock.mockResolvedValue({
      type: "frame",
      frame: {
        frame_type: "table",
        x_field: null,
        y_field: null,
        series_field: null,
        unit: null,
        suggested_visualization: "table",
        field_roles: [],
        data: [unknownEntity],
        nlq_ir: {},
        source_sql: "",
        time_range: { from: "1", to: "2" },
        signal_types: ["metrics"],
        sample_rate: null,
        approximation_statement: "",
      },
    });

    render(wrap(<InfrastructureInventoryPage />));

    await screen.findByText("checkout-pod-unknown");
    expect(screen.getByRole("status")).toHaveTextContent("Unknown");
    expect(screen.queryByRole("status", { name: "Healthy" })).not.toBeInTheDocument();
    const row = screen.getByText("checkout-pod-unknown").closest("tr");
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Unknown");
    expect(row?.textContent).not.toContain("Healthy");

    const healthFilter = screen.getByRole("group", { name: "Filter by health status" });
    expect(healthFilter).toHaveTextContent("unknown(1)");
    expect(healthFilter).toHaveTextContent("All health(1)");
  });

  test("detail renders unknown health state as Unknown, never Healthy", async () => {
    const detail: InfrastructureDetailResponse = {
      entity: unknownEntity,
      links: {
        logs: "/logs?host=pod-unknown",
        traces: "/traces?host=pod-unknown",
        metrics: "/metrics?host=pod-unknown",
      },
    };
    infraGetMock.mockResolvedValue(detail);

    render(wrap(<InfrastructureDetailPage />));

    await screen.findByRole("heading", { name: "checkout-pod-unknown" });
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.queryByText("Healthy")).not.toBeInTheDocument();
  });

  test("detail shows ErrorState with retry button when request fails", async () => {
    infraGetMock.mockRejectedValueOnce(new Error("backend unavailable"));
    render(wrap(<InfrastructureDetailPage />));

    expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load infrastructure/i);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

    infraGetMock.mockResolvedValueOnce({
      entity: unknownEntity,
      links: { logs: "/logs", traces: "/traces", metrics: "/metrics" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "checkout-pod-unknown" });
  });

  test("detail tolerates malformed percent encoding in entityId param", async () => {
    mockParams = { entityType: "pod", entityId: "%E0%A4%A" };
    infraGetMock.mockResolvedValue({
      entity: { ...unknownEntity, entity_id: "%E0%A4%A" },
      links: { logs: "/logs", traces: "/traces", metrics: "/metrics" },
    });

    render(wrap(<InfrastructureDetailPage />));
    await waitFor(() => expect(infraGetMock).toHaveBeenCalled());
    await screen.findByRole("heading", { name: "checkout-pod-unknown" });
  });

  test("inventory supports Restarts/Network columns, sorting, Hierarchy view, Host Map, and env filter", async () => {
    const podA: InfrastructureEntitySummary = {
      ...unknownEntity,
      entity_id: "pod-a",
      display_name: "checkout-pod-a",
      health_state: "healthy",
      cpu_usage: 0.25,
      restart_count: 1,
      network_io: 2048,
      environment: "production",
    };
    const podB: InfrastructureEntitySummary = {
      ...unknownEntity,
      entity_id: "pod-b",
      display_name: "checkout-pod-b",
      health_state: "breach",
      cpu_usage: 0.9,
      restart_count: 7,
      network_io: 4096,
      environment: "production",
    };
    const stagingHost: InfrastructureEntitySummary = {
      ...unknownEntity,
      entity_type: "host",
      entity_id: "host-stg",
      display_name: "stg-node-1",
      health_state: "healthy",
      environment: "staging",
    };

    mockEnvironment = "production";
    nlqExecuteMock.mockResolvedValue({
      type: "frame",
      frame: {
        frame_type: "table",
        x_field: null,
        y_field: null,
        series_field: null,
        unit: null,
        suggested_visualization: "table",
        field_roles: [],
        data: [podA, podB, stagingHost],
        nlq_ir: {},
        source_sql: "",
        time_range: { from: "1", to: "2" },
        signal_types: ["metrics"],
        sample_rate: null,
        approximation_statement: "",
      },
    });

    render(wrap(<InfrastructureInventoryPage />));

    await screen.findByText("checkout-pod-a");
    expect(screen.queryByText("stg-node-1")).not.toBeInTheDocument();
    expect(screen.getByText("2.0 KB/s")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Restarts/i }));
    fireEvent.click(screen.getByRole("button", { name: /Restarts/i }));
    const inventoryTable = screen.getByRole("table", { name: "Infrastructure inventory" });
    const rows = within(inventoryTable).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("checkout-pod-b");

    fireEvent.click(screen.getByRole("button", { name: "Hierarchy" }));
    expect(screen.getByTestId("infra-hierarchy-view")).toHaveTextContent("prod (2)");

    fireEvent.click(screen.getByRole("button", { name: "Host Map" }));
    expect(screen.getByTestId("infra-host-map")).toHaveTextContent("checkout-pod-b");
  });

  test("detail links parent entity, shows child entities, and preserves time window on signal links", async () => {
    infraGetMock.mockResolvedValue({
      entity: unknownEntity,
      links: {
        logs: "/logs?host=pod-unknown",
        traces: "/traces?host=pod-unknown",
        metrics: "/metrics?host=pod-unknown",
      },
    });
    infraListMock.mockResolvedValue({
      items: [
        {
          ...unknownEntity,
          entity_type: "container",
          entity_id: "ctr-1",
          display_name: "app-container",
          parent_id: "pod-unknown",
          parent_display_name: "checkout-pod-unknown",
          health_state: "healthy",
        },
      ],
    });

    render(wrap(<InfrastructureDetailPage />));

    const parentLink = await screen.findByRole("link", { name: "prod" });
    expect(parentLink).toHaveAttribute("href", "/infrastructure/namespace/ns-prod");

    const childrenPanel = await screen.findByTestId("infra-child-entities");
    expect(childrenPanel).toHaveTextContent("app-container");
    expect(screen.getByRole("link", { name: "Logs" })).toHaveAttribute(
      "href",
      "/logs?host=pod-unknown&preset=1h",
    );
    expect(screen.getByRole("link", { name: "Alerts" })).toHaveAttribute("href", "/alerts");
    expect(infraGetMock).toHaveBeenCalledWith("test-tenant", "pod", "pod-unknown", {
      environment: undefined,
      from: 1_700_000_000_000,
      to: 1_700_003_600_000,
    });
    expect(infraListMock).toHaveBeenCalledWith("test-tenant", {
      parent_id: "pod-unknown",
      environment: undefined,
    });
  });

  test("inventory passes environment in NLQ IR, shows Unknown KPI, Columns toggle, and Host Map Color by", async () => {
    mockEnvironment = "production";
    nlqExecuteMock.mockResolvedValue({
      type: "frame",
      frame: {
        frame_type: "table",
        x_field: null,
        y_field: null,
        series_field: null,
        unit: null,
        suggested_visualization: "table",
        field_roles: [],
        data: [
          {
            ...unknownEntity,
            entity_id: "pod-a",
            display_name: "checkout-pod-a",
            health_state: "healthy",
            cpu_usage: 0.85,
            memory_usage: 0.4,
            error_rate: 0.02,
          },
          { ...unknownEntity, entity_id: "pod-u", display_name: "checkout-pod-u", health_state: "unknown" },
        ],
        nlq_ir: {},
        source_sql: "",
        time_range: { from: "1", to: "2" },
        signal_types: ["metrics"],
        sample_rate: null,
        approximation_statement: "",
      },
    });

    render(wrap(<InfrastructureInventoryPage />));
    await screen.findByText("checkout-pod-a");

    expect(nlqExecuteMock).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        base_ir: expect.objectContaining({
          filters: [{ field: "environment", op: "eq", value: "production" }],
        }),
      }),
    );

    const summary = screen.getByRole("region", { name: "Infrastructure summary" });
    expect(within(summary).getByText("Unknown")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByLabelText("Disk"));
    expect(screen.queryByRole("button", { name: /^Disk/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hierarchy" }));
    expect(
      within(screen.getByTestId("infra-hierarchy-view")).getByRole("link", { name: "prod" }),
    ).toHaveAttribute("href", "/infrastructure/namespace/ns-prod");

    fireEvent.click(screen.getByRole("button", { name: "Host Map" }));
    const colorBy = screen.getByRole("combobox", { name: "Color by" });
    fireEvent.change(colorBy, { target: { value: "memory" } });
    expect(screen.getByTestId("infra-host-map")).toHaveTextContent("Mem 40%");
  });

  test("detail renders 0 and No related services instead of Unavailable when related_services is empty", async () => {
    infraGetMock.mockResolvedValue({
      entity: { ...unknownEntity, related_services: [] },
      links: { logs: "/logs", traces: "/traces", metrics: "/metrics" },
    });

    render(wrap(<InfrastructureDetailPage />));
    await screen.findByRole("heading", { name: "checkout-pod-unknown" });
    expect(screen.getByText("No related services")).toBeInTheDocument();
  });
});
