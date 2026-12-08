import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi, afterEach, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import QueryWorkbench from "./QueryWorkbench";
import { TenantContextProvider } from "../../hooks/useTenantContext";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useSearch: vi.fn(() => ({})),
    useNavigate: () => vi.fn(),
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

vi.mock("../../api/nlq", () => ({
  submitNlqQuery: vi.fn(),
  prepareNlqQuery: vi.fn(),
  completeNlqQuery: vi.fn(),
}));

const { mockGetConfig, mockCreateDashboard, mockUseTenantContext } = vi.hoisted(() => ({
  mockGetConfig: vi.fn(),
  mockCreateDashboard: vi.fn(),
  mockUseTenantContext: vi.fn((): { tenantId: string; environment?: string } => ({
    tenantId: "test-tenant",
  })),
}));

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: () => ({
    setup: {
      getConfig: mockGetConfig,
      saveLlmConfig: vi.fn(),
      fetchAvailableModels: vi.fn(),
      getFirstSignalStatus: vi.fn(),
    },
    dashboards: {
      create: mockCreateDashboard,
    },
  }),
}));

vi.mock("../../lib/webllm/webllmEngine", () => ({
  checkWebGpuSupport: vi.fn(),
  getOrCreateEngine: vi.fn(),
}));

vi.mock("../../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 1_700_000_000_000,
    toMs: 1_700_003_600_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  }),
}));

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: mockUseTenantContext,
  TenantContextProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("./NotebookEditor", () => ({
  NotebookEditor: ({
    value,
    mode,
    onChange,
  }: {
    value: string;
    mode: "nlq" | "raw";
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label={mode === "raw" ? "Raw IR editor" : "Natural language editor"}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

import { submitNlqQuery, prepareNlqQuery, completeNlqQuery } from "../../api/nlq";
import { checkWebGpuSupport, getOrCreateEngine } from "../../lib/webllm/webllmEngine";

const mockSubmit = vi.mocked(submitNlqQuery);
const mockPrepare = vi.mocked(prepareNlqQuery);
const mockComplete = vi.mocked(completeNlqQuery);
const mockCheckWebGpuSupport = vi.mocked(checkWebGpuSupport);
const mockGetOrCreateEngine = vi.mocked(getOrCreateEngine);

const FRAME_RESPONSE = {
  type: "frame" as const,
  frame: {
    frame_type: "timeseries" as const,
    x_field: "bucket",
    y_field: "value",
    series_field: null,
    unit: "ms",
    suggested_visualization: "timeseries" as const,
    field_roles: [
      { name: "bucket", role: "time" as const },
      { name: "value", role: "value" as const },
    ],
    data: [{ bucket: "2026-06-01 10:00:00", value: 120.5 }],
    nlq_ir: {
      operation: "timeseries" as const,
      signals: ["metrics" as const],
      filters: [],
      group_by: [],
      time_range: { from: "1700000000000000000", to: "1700003600000000000" },
      metric: "latency_ms",
      window: null,
      resolution: null,
      visualization_hint: null,
    },
    source_sql: "SELECT bucket, avg(value) FROM ...",
    time_range: { from: "1700000000000000000", to: "1700003600000000000" },
    signal_types: ["metrics" as const],
    sample_rate: null,
    approximation_statement:
      "Advisory result for now-1h to now. This result is approximate and must not be used for billing.",
  },
};

const DECLINE_RESPONSE = {
  type: "decline" as const,
  reason: "This question is outside the NLQ scope",
};

afterEach(() => {
  vi.clearAllMocks();
});

const REMOTE_CONFIG = {
  llm_key_configured: true,
  llm_url: null,
  llm_model: null,
  llm_provider: "remote" as const,
  webllm_model: null,
};

beforeEach(() => {
  mockUseTenantContext.mockReturnValue({ tenantId: "test-tenant" });
  mockGetConfig.mockResolvedValue(REMOTE_CONFIG);
});

function renderWorkbench() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <TenantContextProvider>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </TenantContextProvider>
    );
  }
  return render(<QueryWorkbench />, { wrapper });
}

describe("QueryWorkbench", () => {
  test("renders the fixed three-block starter notebook", () => {
    renderWorkbench();

    expect(screen.getByRole("heading", { name: "Query Workbench" })).toBeInTheDocument();
    expect(screen.getByTestId("workbench-block-metrics")).toBeInTheDocument();
    expect(screen.getByTestId("workbench-block-logs")).toBeInTheDocument();
    expect(screen.getByTestId("workbench-block-traces")).toBeInTheDocument();
    expect(within(screen.getByTestId("workbench-block-metrics")).getByRole("textbox")).toHaveValue("");
  });

  test("runs the metrics block against the metrics base IR and renders the result", async () => {
    let resolveQuery!: (value: typeof FRAME_RESPONSE) => void;
    mockSubmit.mockReturnValue(
      new Promise((resolve) => {
        resolveQuery = resolve;
      }),
    );
    renderWorkbench();

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.change(within(metricsBlock).getByRole("textbox"), {
      target: { value: "p95 latency" },
    });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));

    expect(await within(metricsBlock).findByTestId("workbench-results-loading")).toBeInTheDocument();
    resolveQuery(FRAME_RESPONSE);
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );

    expect(mockSubmit).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        mode: "execute",
        question: "p95 latency",
        base_ir: expect.objectContaining({
          operation: "catalog",
          signals: ["metrics"],
          time_range: {
            from: "1700000000000000000",
            to: "1700003600000000000",
          },
        }),
      }),
    );
    expect(within(metricsBlock).getByTestId("workbench-question")).toHaveTextContent("p95 latency");
    expect(within(metricsBlock).getByTestId("workbench-approximation")).toHaveTextContent("approximate");
  });

  test("keeps block runtime state independent across signals", async () => {
    mockSubmit.mockImplementation(async (_tenantId, request) => {
      if (request.question === "p95 latency") return FRAME_RESPONSE;
      return DECLINE_RESPONSE;
    });

    renderWorkbench();

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    const logsBlock = screen.getByTestId("workbench-block-logs");

    fireEvent.change(within(metricsBlock).getByRole("textbox"), {
      target: { value: "p95 latency" },
    });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );

    fireEvent.change(within(logsBlock).getByRole("textbox"), {
      target: { value: "error logs" },
    });
    fireEvent.click(within(logsBlock).getByTestId("workbench-run-logs"));
    await waitFor(() =>
      expect(within(logsBlock).getByTestId("workbench-results-decline")).toBeInTheDocument(),
    );

    expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument();
    expect(within(logsBlock).getByTestId("workbench-results-decline")).toHaveTextContent(
      "outside the NLQ scope",
    );
  });

  test("switching a block to raw mode preserves the draft and submits raw JSON directly", async () => {
    mockSubmit.mockResolvedValue(FRAME_RESPONSE);
    renderWorkbench();

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    const editor = within(metricsBlock).getByRole("textbox");
    fireEvent.change(editor, {
      target: { value: '{"metric":"latency_ms"}' },
    });
    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Raw" }));

    expect(within(metricsBlock).getByLabelText("Raw IR editor")).toHaveValue('{"metric":"latency_ms"}');

    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );

    expect(mockSubmit).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        mode: "execute",
        base_ir: expect.objectContaining({
          operation: "catalog",
          signals: ["metrics"],
        }),
      }),
    );
    expect(mockSubmit.mock.calls[0]?.[1].question).toBeUndefined();
  });

  test("raw mode preserves user-specified operation, signals, and time_range", async () => {
    mockSubmit.mockResolvedValue(FRAME_RESPONSE);
    renderWorkbench();

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Raw" }));
    fireEvent.change(within(metricsBlock).getByLabelText("Raw IR editor"), {
      target: {
        value: JSON.stringify({
          operation: "timeseries",
          signals: ["traces"],
          time_range: { from: "now-6h", to: "now" },
          metric: "duration_ms",
        }),
      },
    });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));

    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
    expect(mockSubmit).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        base_ir: expect.objectContaining({
          operation: "timeseries",
          signals: ["traces"],
          time_range: { from: "now-6h", to: "now" },
          metric: "duration_ms",
        }),
      }),
    );
  });

  test("invalid raw JSON blocks submission and shows a validation message", async () => {
    renderWorkbench();

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Raw" }));
    fireEvent.change(within(metricsBlock).getByLabelText("Raw IR editor"), {
      target: { value: "{not valid json" },
    });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));

    expect(within(metricsBlock).getByTestId("workbench-results-error")).toHaveTextContent(
      "Raw mode expects valid JSON.",
    );
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  // Regression test for the bug where QueryWorkbench called submitNlqQuery
  // directly instead of the shared provider-aware submitNlqWithProvider,
  // so it ignored the user's WebLLM provider selection on the Setup page.
  test("routes through the two-phase WebLLM flow when the configured provider is webllm", async () => {
    mockGetConfig.mockResolvedValue({
      llm_key_configured: false,
      llm_url: null,
      llm_model: null,
      llm_provider: "webllm" as const,
      webllm_model: "Phi-3-mini-4k-instruct-q4f16_1-MLC",
    });
    mockCheckWebGpuSupport.mockResolvedValue({ supported: true });
    mockPrepare.mockResolvedValue({
      type: "prepared",
      session_token: "token-1",
      system_prompt: "sys",
      question: "p95 latency",
    });
    mockGetOrCreateEngine.mockResolvedValue({
      complete: vi.fn().mockResolvedValue('{"operation":"timeseries"}'),
      dispose: vi.fn(),
    });
    mockComplete.mockResolvedValue({ type: "final", response: FRAME_RESPONSE });

    renderWorkbench();
    await waitFor(() => expect(mockGetConfig).toHaveBeenCalled());

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.change(within(metricsBlock).getByRole("textbox"), {
      target: { value: "p95 latency" },
    });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));

    await waitFor(() => expect(mockPrepare).toHaveBeenCalled());
    expect(mockSubmit).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );
  });

  test("supports adding markdown blocks, Run all, raw sample IR, title edit, and Promote to dashboard", async () => {
    mockSubmit.mockResolvedValue(FRAME_RESPONSE);
    mockCreateDashboard.mockResolvedValue({ dashboard_id: "dash-wb-1" });
    renderWorkbench();

    fireEvent.click(screen.getByRole("button", { name: "Rename notebook" }));
    fireEvent.change(screen.getByLabelText("Notebook title"), { target: { value: "Latency Investigation" } });
    fireEvent.keyDown(screen.getByLabelText("Notebook title"), { key: "Enter" });
    expect(screen.getByRole("heading", { name: "Latency Investigation" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "+ Markdown" }));
    expect(screen.getByTestId("workbench-block-list").children).toHaveLength(4);

    const logsBlock = screen.getByTestId("workbench-block-logs");
    fireEvent.click(within(logsBlock).getByRole("button", { name: "Raw" }));
    fireEvent.click(within(logsBlock).getByRole("button", { name: /Insert sample IR/i }));
    expect((within(logsBlock).getByLabelText("Raw IR editor") as HTMLTextAreaElement).value).toContain(
      '"signals"',
    );

    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.change(within(metricsBlock).getByRole("textbox"), { target: { value: "p95 latency" } });
    fireEvent.click(screen.getByRole("button", { name: "Run all" }));
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );

    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Promote to dashboard" }));
    await waitFor(() => expect(mockCreateDashboard).toHaveBeenCalled());
  });

  test("generates unique block IDs after deleting and adding blocks, confirms reset, and links promoted dashboard", async () => {
    mockSubmit.mockResolvedValue(FRAME_RESPONSE);
    mockCreateDashboard.mockResolvedValue({ dashboard_id: "dash-wb-99" });
    renderWorkbench();

    // Remove logs block, then add a new logs block and a second metrics block — IDs must remain unique
    fireEvent.click(
      within(screen.getByTestId("workbench-block-logs")).getByRole("button", { name: "Remove" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "+ Logs" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Metrics" }));

    const list = screen.getByTestId("workbench-block-list");
    const ids = Array.from(list.children).map((el) => el.getAttribute("data-testid"));
    expect(new Set(ids).size).toBe(ids.length);

    // Promote a Raw IR block and check link
    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Raw" }));
    fireEvent.change(within(metricsBlock).getByLabelText("Raw IR editor"), {
      target: { value: '{"operation":"catalog"}' },
    });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );
    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Promote to dashboard" }));
    await waitFor(() => expect(mockCreateDashboard).toHaveBeenCalled());
    expect(mockCreateDashboard.mock.calls[0]?.[1]?.panels?.[0]?.query_text).toBe('{"operation":"catalog"}');
    expect(await screen.findByRole("link", { name: /Open dashboard/i })).toHaveAttribute(
      "href",
      "/dashboards/dash-wb-99",
    );

    // Reset notebook requires confirmation
    fireEvent.click(screen.getByRole("button", { name: "Reset notebook" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Reset" }));
    expect(screen.getByTestId("workbench-block-list").children).toHaveLength(3);
  });

  test("threads environment filter per ADR-031, records duration and row count, renders markdown preview, copy buttons, duplicate, share link, export/import, and clear results", async () => {
    mockUseTenantContext.mockReturnValue({ tenantId: "test-tenant", environment: "prod" });
    mockSubmit.mockResolvedValue(FRAME_RESPONSE);

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:wb");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    renderWorkbench();

    // Execute metrics block with environment="prod" threaded into baseIr.filters
    const metricsBlock = screen.getByTestId("workbench-block-metrics");
    fireEvent.change(within(metricsBlock).getByRole("textbox"), { target: { value: "p95 latency" } });
    fireEvent.click(within(metricsBlock).getByTestId("workbench-run-metrics"));
    await waitFor(() =>
      expect(within(metricsBlock).getByTestId("workbench-results-frame")).toBeInTheDocument(),
    );

    expect(mockSubmit).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        base_ir: expect.objectContaining({
          filters: expect.arrayContaining([{ field: "environment", op: "=", value: "prod" }]),
        }),
      }),
    );

    // Duration & row count metadata badges + Export JSON on block + Copy NLQ IR & SQL buttons
    expect(within(metricsBlock).getByText("1 row")).toBeInTheDocument();
    expect(within(metricsBlock).getByText(/\d+ms/)).toBeInTheDocument();

    fireEvent.click(within(metricsBlock).getByText("Show query details"));
    expect(within(metricsBlock).getByRole("button", { name: "Copy NLQ IR" })).toBeInTheDocument();
    expect(within(metricsBlock).getByRole("button", { name: "Copy SQL" })).toBeInTheDocument();

    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Export JSON" }));
    expect(createObjectUrlSpy).toHaveBeenCalledWith(expect.any(Blob));

    // Duplicate block inserts a copy right below
    fireEvent.click(within(metricsBlock).getByRole("button", { name: "Duplicate" }));
    expect(screen.getByTestId("workbench-block-list").children).toHaveLength(4);

    // Markdown block renders MarkdownContent preview (headings & lists)
    fireEvent.click(screen.getByRole("button", { name: "+ Markdown" }));
    const mdNotes = screen.getByLabelText("Markdown note");
    fireEvent.change(mdNotes, { target: { value: "## Incident Hypothesis\n- Check **timeout**" } });
    expect(screen.getByRole("heading", { level: 3, name: "Incident Hypothesis" })).toBeInTheDocument();
    expect(screen.getByText("timeout").tagName).toBe("STRONG");

    // Copy share link
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith(window.location.href));
    expect(screen.getByRole("button", { name: /Copied/i })).toBeInTheDocument();

    // Clear results resets block results to idle
    fireEvent.click(screen.getByRole("button", { name: "Clear results" }));
    expect(within(metricsBlock).queryByTestId("workbench-results-frame")).not.toBeInTheDocument();

    // Toolbar Export JSON + Import JSON
    fireEvent.click(screen.getByRole("button", { name: "Export notebook JSON" }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);

    const importedNotebook = {
      version: 1,
      title: "Imported Notebook",
      activeBlockId: "logs-imp",
      blocks: [{ id: "logs-imp", signal: "logs", mode: "nlq", draft: "errors", collapsed: false }],
    };
    const goodFile = new File([JSON.stringify(importedNotebook)], "nb.json", { type: "application/json" });
    const importInput = screen.getByLabelText("Import notebook JSON") as HTMLInputElement;
    Object.defineProperty(importInput, "files", { value: [goodFile], configurable: true });
    fireEvent.change(importInput);
    expect(await screen.findByRole("heading", { name: "Imported Notebook" })).toBeInTheDocument();

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    clickSpy.mockRestore();
  });
});
