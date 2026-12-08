import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, it, expect, beforeEach } from "vitest";
import { ServiceInfraPanel } from "./ServiceInfraPanel";
vi.mock("../hooks/useTenantContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useTenantContext")>();
  return {
    ...actual,
    useTenantContext: () => ({ tenantId: "t-1", environment: "prod" }),
  };
});
import type { InfrastructureInventoryResponse } from "../api/infrastructure";
import type { RuntimeApi } from "../runtime/types";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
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
      let href = to ?? "#";
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          href = href.replace(`$${k}`, encodeURIComponent(v));
        }
      }
      if (search && typeof search === "object") {
        const qs = new URLSearchParams(
          Object.entries(search)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)]),
        ).toString();
        if (qs) href = `${href}?${qs}`;
      }
      return (
        <a href={href} {...props}>
          {children}
        </a>
      );
    },
  };
});

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: vi.fn(),
}));

import { useRuntime } from "../hooks/useRuntime";

const listMock = vi.fn<(params: { service?: string }) => Promise<InfrastructureInventoryResponse>>();

function mockInfra() {
  vi.mocked(useRuntime).mockReturnValue({
    infrastructure: { list: listMock, get: vi.fn() },
  } as unknown as RuntimeApi);
}

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("ServiceInfraPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders entity cards with links", async () => {
    mockInfra();
    listMock.mockResolvedValue({
      items: [
        {
          entity_type: "pod",
          entity_id: "checkout-pod-1",
          display_name: "checkout-pod-1",
          parent_id: null,
          parent_display_name: null,
          environment: "prod",
          health_state: "healthy",
          last_seen_unix_nano: 0,
          related_services: ["checkout"],
          log_rate_per_minute: null,
          error_rate: null,
          restart_count: null,
          cpu_usage: 0.42,
          memory_usage: 0.31,
          disk_usage: null,
          network_io: null,
        },
      ],
    });

    render(<ServiceInfraPanel serviceName="checkout" />, { wrapper });

    await waitFor(() => expect(screen.getByRole("link", { name: /checkout-pod-1/ })).toBeInTheDocument());
    expect(screen.getByRole("link", { name: /checkout-pod-1/ })).toHaveAttribute(
      "href",
      "/infrastructure/pod/checkout-pod-1",
    );
    expect(screen.getByText("pod")).toBeInTheDocument();
  });

  it("encodes entity_id in the link href", async () => {
    mockInfra();
    listMock.mockResolvedValue({
      items: [
        {
          entity_type: "pod",
          entity_id: "checkout/pod:1",
          display_name: "checkout-pod-1",
          parent_id: null,
          parent_display_name: null,
          environment: null,
          health_state: "healthy",
          last_seen_unix_nano: 0,
          related_services: [],
          log_rate_per_minute: null,
          error_rate: null,
          restart_count: null,
          cpu_usage: null,
          memory_usage: null,
          disk_usage: null,
          network_io: null,
        },
      ],
    });

    render(<ServiceInfraPanel serviceName="checkout" />, { wrapper });

    await waitFor(() => expect(screen.getByRole("link", { name: /checkout-pod-1/ })).toBeInTheDocument());
    expect(screen.getByRole("link", { name: /checkout-pod-1/ })).toHaveAttribute(
      "href",
      "/infrastructure/pod/checkout%2Fpod%3A1",
    );
  });

  it("shows empty state when no entities", async () => {
    mockInfra();
    listMock.mockResolvedValue({ items: [] });

    render(<ServiceInfraPanel serviceName="checkout" />, { wrapper });

    await waitFor(() =>
      expect(screen.getByText("No infrastructure entities observed for this service.")).toBeInTheDocument(),
    );
  });

  it("shows error state when fetch fails", async () => {
    mockInfra();
    listMock.mockRejectedValue(new Error("fail"));

    render(<ServiceInfraPanel serviceName="checkout" />, { wrapper });

    await waitFor(() => expect(screen.getByText("Could not load infrastructure")).toBeInTheDocument());
  });

  it("shows cpu and memory when available", async () => {
    mockInfra();
    listMock.mockResolvedValue({
      items: [
        {
          entity_type: "host",
          entity_id: "node-3",
          display_name: "node-3",
          parent_id: null,
          parent_display_name: null,
          environment: null,
          health_state: "watch",
          last_seen_unix_nano: 0,
          related_services: [],
          log_rate_per_minute: null,
          error_rate: null,
          restart_count: null,
          cpu_usage: 0.75,
          memory_usage: 0.88,
          disk_usage: null,
          network_io: null,
        },
      ],
    });

    render(<ServiceInfraPanel serviceName="checkout" />, { wrapper });

    await waitFor(() => expect(screen.getByText(/CPU/)).toBeInTheDocument());
    expect(screen.getByText(/75%/)).toBeInTheDocument();
    expect(screen.getByText(/88%/)).toBeInTheDocument();
  });

  it("passes environment filter and links to view all entities when more than 10 exist", async () => {
    mockInfra();
    listMock.mockResolvedValue({
      items: Array.from({ length: 12 }, (_, idx) => ({
        entity_type: "pod",
        entity_id: `pod-${idx}`,
        display_name: `pod-${idx}`,
        parent_id: null,
        parent_display_name: null,
        environment: "prod",
        health_state: "healthy",
        last_seen_unix_nano: 0,
        related_services: ["checkout"],
        log_rate_per_minute: null,
        error_rate: null,
        restart_count: null,
        cpu_usage: null,
        memory_usage: null,
        disk_usage: null,
        network_io: null,
      })),
    });

    render(<ServiceInfraPanel serviceName="checkout" />, { wrapper });

    expect(await screen.findByRole("link", { name: /View all 12 entities/i })).toHaveAttribute(
      "href",
      "/infrastructure?search=checkout",
    );
    expect(listMock).toHaveBeenCalledWith("t-1", { service: "checkout", environment: "prod" });
  });
});
