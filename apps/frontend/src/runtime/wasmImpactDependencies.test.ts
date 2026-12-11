import { beforeEach, describe, expect, it, vi } from "vitest";

const executeTopology = vi.fn();
vi.mock("../playground/engineClient", () => ({ executeTopology }));

import { wasmTransport } from "./wasmTransport";
import { confirmDependency, withdrawDependency } from "./playgroundDependencies";

describe("GET /v1/impact/dependencies (wasm playground)", () => {
  beforeEach(() => {
    executeTopology.mockReset();
    withdrawDependency("c4b1e8a2-7f3d-4c91-9b14-8a2e5f1d3c01", "e9b4a7c2-1d6f-4b54-8a32-9f1e6c4d8b04");
  });

  it("reports an observed edge as unconfirmed by default", async () => {
    executeTopology.mockResolvedValue({
      edges: [{ caller: "web", callee: "payment", request_count: 10, error_rate: 0, p95_latency_ms: 20 }],
    });

    const body = await wasmTransport.dispatch<{
      dependency: string;
      confirmed_count: number;
      unconfirmed_count: number;
      immediate_exposure: Array<{ business_service_name: string; mapping_status: string }>;
    }>({ method: "GET", path: "/v1/impact/dependencies", query: { dependency: "payment" } });

    expect(body.dependency).toBe("payment");
    expect(body.unconfirmed_count).toBe(1);
    expect(body.confirmed_count).toBe(0);
    expect(body.immediate_exposure[0].business_service_name).toBe("Web Storefront");
    expect(body.immediate_exposure[0].mapping_status).toBe("unconfirmed");
  });

  it("reports an edge as confirmed once the catalog records it", async () => {
    executeTopology.mockResolvedValue({
      edges: [{ caller: "web", callee: "payment", request_count: 10, error_rate: 0, p95_latency_ms: 20 }],
    });
    confirmDependency("c4b1e8a2-7f3d-4c91-9b14-8a2e5f1d3c01", "e9b4a7c2-1d6f-4b54-8a32-9f1e6c4d8b04");

    const body = await wasmTransport.dispatch<{
      confirmed_count: number;
      immediate_exposure: Array<{ mapping_status: string; mapping_source: string }>;
    }>({ method: "GET", path: "/v1/impact/dependencies", query: { dependency: "payment" } });

    expect(body.confirmed_count).toBe(1);
    expect(body.immediate_exposure[0].mapping_status).toBe("confirmed");
    expect(body.immediate_exposure[0].mapping_source).toBe("declared");
  });

  it("returns an empty result without touching the engine when no dependency is given", async () => {
    const body = await wasmTransport.dispatch<{ immediate_exposure: unknown[] }>({
      method: "GET",
      path: "/v1/impact/dependencies",
      query: {},
    });

    expect(body.immediate_exposure).toEqual([]);
    expect(executeTopology).not.toHaveBeenCalled();
  });

  it("omits a caller with no catalog record instead of fabricating one", async () => {
    executeTopology.mockResolvedValue({
      edges: [
        { caller: "ghost-caller", callee: "payment", request_count: 5, error_rate: 0, p95_latency_ms: 10 },
      ],
    });

    const body = await wasmTransport.dispatch<{ immediate_exposure: unknown[] }>({
      method: "GET",
      path: "/v1/impact/dependencies",
      query: { dependency: "payment" },
    });

    expect(body.immediate_exposure).toEqual([]);
  });
});
