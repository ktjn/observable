import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { appendAndTrim, useLiveTail } from "./useLiveTail";
import type { LogRecord, LogListResponse } from "../api/logs";
import type { RuntimeApi } from "../runtime/types";

vi.mock("./useRuntime", () => ({
  useRuntime: vi.fn(),
}));

import { useRuntime } from "./useRuntime";

const tailMock =
  vi.fn<
    (
      tenantId: string,
      params: {
        service?: string;
        environment?: string;
        severity?: number;
        since_unix_nano?: string;
        limit?: number;
      },
    ) => Promise<LogListResponse>
  >();

describe("appendAndTrim", () => {
  it("keeps last N when combined length exceeds max", () => {
    expect(appendAndTrim(["a", "b", "c"], ["d", "e"], 3)).toEqual(["c", "d", "e"]);
  });

  it("keeps all when combined length is within max", () => {
    expect(appendAndTrim(["a"], ["b", "c"], 5)).toEqual(["a", "b", "c"]);
  });

  it("empty prev - returns last N of next", () => {
    expect(appendAndTrim([], ["a", "b", "c"], 2)).toEqual(["b", "c"]);
  });
});

function makeLog(id: string, timestampNano: number): LogRecord {
  return {
    tenant_id: "t1",
    log_id: id,
    timestamp_unix_nano: timestampNano,
    observed_timestamp_unix_nano: timestampNano,
    severity_number: 9,
    severity_text: "INFO",
    body: {},
    attributes: {},
    resource_attributes: {},
    service_name: "svc",
    environment: "prod",
    host_id: "node-1",
  };
}

describe("useLiveTail", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    tailMock.mockReset();
    tailMock.mockResolvedValue({ logs: [], total: 0, facets: {} });
    vi.mocked(useRuntime).mockReturnValue({
      logs: { tail: tailMock },
    } as unknown as RuntimeApi);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not fetch when disabled", async () => {
    renderHook(() => useLiveTail({ tenantId: "t1", enabled: false }));
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(tailMock).not.toHaveBeenCalled();
  });

  it("fetches immediately on enable and accumulates rows", async () => {
    tailMock.mockResolvedValue({
      logs: [makeLog("1", 1000), makeLog("2", 2000)],
      total: 2,
      facets: {},
    });
    const { result } = renderHook(() => useLiveTail({ tenantId: "t1", enabled: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.logs).toHaveLength(2);
  });

  it("advances cursor to newest timestamp after fetch", async () => {
    const ts1 = Date.now() * 1_000_000 + 1_000_000;
    const ts2 = Date.now() * 1_000_000 + 5_000_000;
    tailMock.mockResolvedValue({
      logs: [makeLog("1", ts1), makeLog("2", ts2)],
      total: 2,
      facets: {},
    });
    renderHook(() => useLiveTail({ tenantId: "t1", enabled: true }));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    const calls = tailMock.mock.calls;
    expect(calls[1][1]).toMatchObject({ since_unix_nano: String(ts2) });
  });

  it("caps accumulator at 500 rows across two ticks", async () => {
    const make300 = (offset: number) =>
      Array.from({ length: 300 }, (_, i) => makeLog(String(offset + i), offset + i + 1));
    tailMock
      .mockResolvedValueOnce({ logs: make300(0), total: 300, facets: {} })
      .mockResolvedValue({ logs: make300(300), total: 300, facets: {} });

    const { result } = renderHook(() => useLiveTail({ tenantId: "t1", enabled: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.logs).toHaveLength(300);
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(result.current.logs).toHaveLength(500);
  });

  it("resets state when disabled", async () => {
    tailMock.mockResolvedValue({
      logs: [makeLog("1", 1000)],
      total: 1,
      facets: {},
    });
    const { result, rerender } = renderHook(({ enabled }) => useLiveTail({ tenantId: "t1", enabled }), {
      initialProps: { enabled: true },
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.logs).toHaveLength(1);
    rerender({ enabled: false });
    expect(result.current.logs).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it("surfaces error and keeps accumulator on fetch failure", async () => {
    tailMock.mockRejectedValue(new Error("network error"));
    const { result } = renderHook(() => useLiveTail({ tenantId: "t1", enabled: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.error?.message).toBe("network error");
    expect(result.current.logs).toEqual([]);
  });

  it("does not poll on an interval while pushActive is true", async () => {
    renderHook(() => useLiveTail({ tenantId: "t1", enabled: true, pushActive: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to interval polling while pushActive is false", async () => {
    renderHook(() => useLiveTail({ tenantId: "t1", enabled: true, pushActive: false }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledTimes(2);
  });

  it("refresh() still fetches on demand while pushActive is true", async () => {
    const { result } = renderHook(() => useLiveTail({ tenantId: "t1", enabled: true, pushActive: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.refresh();
    });
    expect(tailMock).toHaveBeenCalledTimes(2);
  });

  it("toggling pushActive does not reset the cursor or accumulated rows", async () => {
    const ts1 = Date.now() * 1_000_000 + 1_000_000;
    tailMock.mockResolvedValueOnce({
      logs: [makeLog("1", ts1)],
      total: 1,
      facets: {},
    });
    const { result, rerender } = renderHook(
      ({ pushActive }) => useLiveTail({ tenantId: "t1", enabled: true, pushActive }),
      { initialProps: { pushActive: false } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.logs).toHaveLength(1);
    expect(tailMock).toHaveBeenCalledTimes(1);

    tailMock.mockResolvedValue({ logs: [], total: 0, facets: {} });
    rerender({ pushActive: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Toggling pushActive must not re-trigger the initial-fetch/cursor-reset
    // effect: no extra fetch beyond the interval effect tearing down.
    expect(tailMock).toHaveBeenCalledTimes(1);
    expect(result.current.logs).toHaveLength(1);

    rerender({ pushActive: false });
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    const sinceArg = tailMock.mock.calls.at(-1)?.[1].since_unix_nano;
    expect(sinceArg).toBe(String(ts1));
  });

  it("forwards normalized environment and restarts tail on environment change", async () => {
    const { rerender } = renderHook(
      ({ environment }: { environment?: string }) =>
        useLiveTail({ tenantId: "t1", environment, enabled: true }),
      { initialProps: { environment: "production" } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({
        environment: "production",
      }),
    );

    rerender({ environment: "staging" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenLastCalledWith(
      "t1",
      expect.objectContaining({
        environment: "staging",
      }),
    );
  });

  it("omits environment filter when unset or set to all", async () => {
    renderHook(() => useLiveTail({ tenantId: "t1", environment: "all", enabled: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({
        environment: undefined,
      }),
    );
  });

  it("computes initial cursor with BigInt nanosecond precision", async () => {
    vi.setSystemTime(new Date(1_777_822_609_123));
    renderHook(() => useLiveTail({ tenantId: "t1", enabled: true }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(tailMock).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({
        since_unix_nano: "1777822609123000000",
      }),
    );
  });
});
