import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { TopologyMap } from "./TopologyMap";
import type { TopologyEdge } from "../../api/services";

const noop = vi.fn();

describe("TopologyMap", () => {
  test("shows an empty-state message when there are 0 services", () => {
    render(
      <TopologyMap
        edges={[]}
        allServices={[]}
        focusedService={null}
        onNodeClick={noop}
        onEdgeClick={noop}
        onBackgroundClick={noop}
      />,
    );
    expect(screen.getByText(/no service dependencies detected yet/i)).toBeInTheDocument();
  });

  test("shows an empty-state message when there is exactly 1 service and no edges", () => {
    render(
      <TopologyMap
        edges={[]}
        allServices={["checkout"]}
        focusedService={null}
        onNodeClick={noop}
        onEdgeClick={noop}
        onBackgroundClick={noop}
      />,
    );
    expect(screen.getByText(/no service dependencies detected yet/i)).toBeInTheDocument();
  });

  test("does not show the empty-state when there are 2+ connected services", () => {
    const edges: TopologyEdge[] = [
      { caller: "checkout", callee: "payments", request_count: 10, error_rate: 0.01, p95_latency_ms: 50 },
    ];
    render(
      <TopologyMap
        edges={edges}
        allServices={["checkout", "payments"]}
        focusedService={null}
        onNodeClick={noop}
        onEdgeClick={noop}
        onBackgroundClick={noop}
      />,
    );
    expect(screen.queryByText(/no service dependencies detected yet/i)).not.toBeInTheDocument();
  });

  test("renders a legend", () => {
    render(
      <TopologyMap
        edges={[]}
        allServices={["checkout", "payments"]}
        focusedService={null}
        onNodeClick={noop}
        onEdgeClick={noop}
        onBackgroundClick={noop}
      />,
    );
    expect(screen.getByText(/error rate/i)).toBeInTheDocument();
  });

  test("renders zoom controls, truncates long labels with title, and curves bidirectional edges", () => {
    const edges: TopologyEdge[] = [
      {
        caller: "payment-authorization-service",
        callee: "ledger",
        request_count: 100,
        error_rate: 0.12,
        p95_latency_ms: 420,
      },
      {
        caller: "ledger",
        callee: "payment-authorization-service",
        request_count: 40,
        error_rate: 0,
        p95_latency_ms: 80,
      },
    ];
    const { container } = render(
      <TopologyMap
        edges={edges}
        allServices={["payment-authorization-service", "ledger"]}
        focusedService={null}
        serviceMetrics={{
          "payment-authorization-service": {
            errorRate: 0.12,
            p95LatencyMs: 420,
            activeAlerts: 1,
            requestRate: 12,
          },
        }}
        onNodeClick={noop}
        onEdgeClick={noop}
        onBackgroundClick={noop}
      />,
    );

    expect(screen.getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset view" })).toBeInTheDocument();

    const longNode = screen.getByRole("button", { name: "payment-authorization-service" });
    expect(longNode.querySelector("text")?.textContent).toBe("payment-aut…");
    expect(longNode.querySelector("title")?.textContent).toContain("payment-authorization-service");
    expect(longNode.querySelector("circle")).toHaveAttribute("stroke", "var(--status-danger-solid)");

    expect(container.querySelectorAll("svg path[data-bidirectional='true']").length).toBe(2);
  });
});
