import { describe, it, expect, vi, beforeEach } from "vitest";
import { fetchAvailableModels, getConfig, getFirstSignalStatus, saveLlmConfig } from "./setup";
import { listTokens } from "./tokens";

const MOCK_TENANT_ID = "00000000-0000-0000-0000-000000000001";

describe("getFirstSignalStatus", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("calls GET /v1/setup/status with credentials and no hardcoded x-api-key", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ state: "waiting", traces: 0, logs: 0, metrics: 0 }),
    } as Response);

    await getFirstSignalStatus(MOCK_TENANT_ID);

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/v1/setup/status");
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).has("x-api-key")).toBe(false);
  });

  it("does not send hardcoded x-api-key on config, llm, or token calls", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ tokens: [], ok: true, models: [] }),
    } as unknown as Response);

    await getConfig(MOCK_TENANT_ID);
    await saveLlmConfig(MOCK_TENANT_ID, { model: "gpt-4o" });
    await fetchAvailableModels(MOCK_TENANT_ID);
    await listTokens(MOCK_TENANT_ID);

    for (const [, init] of vi.mocked(fetch).mock.calls) {
      expect(new Headers(init?.headers).has("x-api-key")).toBe(false);
    }
  });

  it("returns the parsed status on success", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ state: "detected", traces: 3, logs: 1, metrics: 0 }),
    } as Response);

    const result = await getFirstSignalStatus(MOCK_TENANT_ID);

    expect(result).toEqual({ state: "detected", traces: 3, logs: 1, metrics: 0 });
  });

  it("returns an error state when the request fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response);

    const result = await getFirstSignalStatus(MOCK_TENANT_ID);

    expect(result).toEqual({ state: "error", traces: 0, logs: 0, metrics: 0 });
  });

  it("returns an error state when fetch throws", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));

    const result = await getFirstSignalStatus(MOCK_TENANT_ID);

    expect(result).toEqual({ state: "error", traces: 0, logs: 0, metrics: 0 });
  });
});
