import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
      children?: React.ReactNode;
    }) => {
      let resolved = to ?? "#";
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          resolved = resolved.replace(`$${k}`, encodeURIComponent(v));
        }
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
}));

const nlqExecuteMock = vi.fn();
const infraGetMock = vi.fn();

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    nlq: { execute: nlqExecuteMock },
    infrastructure: { get: infraGetMock },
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
  mockParams = { entityType: "pod", entityId: "pod-unknown" };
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
});
