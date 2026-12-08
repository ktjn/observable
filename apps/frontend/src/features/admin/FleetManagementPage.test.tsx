import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { FleetManagementPage } from "./FleetManagementPage";
import type { RuntimeApi } from "../../runtime/types";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useLocation: () => ({ pathname: "/admin/fleet" }),
    Link: ({
      children,
      to,
      params,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
    }) => {
      let href = to ?? "#";
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          href = href.replace(`$${k}`, encodeURIComponent(v));
        }
      }
      return (
        <a href={href} {...props}>
          {children}
        </a>
      );
    },
  };
});

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../../lib/timeDisplay", () => ({
  useTimeDisplay: () => ({ format: "iso-local-ms" }),
}));

const listMock = vi.fn();

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: () =>
    ({
      infrastructure: { list: listMock },
    }) as unknown as RuntimeApi,
}));

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FleetManagementPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FleetManagementPage", () => {
  test("renders DataFreshness, summary cards, host ID CopyableText, search, health & environment filters, and Clear filters", async () => {
    listMock.mockResolvedValue({
      items: [
        {
          entity_type: "host",
          entity_id: "host-01",
          display_name: "web-01.prod",
          parent_id: null,
          parent_display_name: null,
          environment: "prod",
          health_state: "healthy",
          last_seen_unix_nano: 1_780_000_000_000_000_000,
          related_services: ["checkout"],
          log_rate_per_minute: 100,
          error_rate: 0.01,
          restart_count: 0,
          cpu_usage: 0.3,
          memory_usage: 0.5,
          disk_usage: 0.4,
          network_io: 512,
        },
        {
          entity_type: "host",
          entity_id: "host-02",
          display_name: "worker-01.staging",
          parent_id: null,
          parent_display_name: null,
          environment: "staging",
          health_state: "breach",
          last_seen_unix_nano: 1_780_000_000_000_000_000,
          related_services: ["payments"],
          log_rate_per_minute: 200,
          error_rate: 0.12,
          restart_count: 2,
          cpu_usage: 0.85,
          memory_usage: 0.9,
          disk_usage: 0.7,
          network_io: 2048,
        },
      ],
    });

    renderPage();

    expect(await screen.findByRole("link", { name: "web-01.prod" })).toHaveAttribute(
      "href",
      "/infrastructure/host/host-01",
    );
    expect(screen.getByTestId("data-freshness")).toBeInTheDocument();
    expect(screen.getByText("host-01")).toBeInTheDocument();

    const summary = screen.getByRole("region", { name: "Fleet summary" });
    expect(within(summary).getByText("Reporting hosts")).toBeInTheDocument();
    expect(within(summary).getByText("2")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search hosts"), { target: { value: "worker" } });
    expect(screen.queryByRole("link", { name: "web-01.prod" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "worker-01.staging" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("link", { name: "web-01.prod" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by health"), { target: { value: "breach" } });
    expect(screen.queryByRole("link", { name: "web-01.prod" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by health"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("Filter by environment"), { target: { value: "prod" } });
    expect(screen.getByRole("link", { name: "web-01.prod" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "worker-01.staging" })).not.toBeInTheDocument();
  });

  test("renders ErrorState with Retry button on load failure", async () => {
    listMock.mockRejectedValueOnce(new Error("infra unavailable")).mockResolvedValueOnce({ items: [] });

    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load fleet hosts/i);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });
});
