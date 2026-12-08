import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type { IncidentDetailResponse } from "../../api/incidents";
import type { TopologyResponse } from "../../api/services";
import { IncidentDetailPage } from "./IncidentDetailPage";
import type { RuntimeApi } from "../../runtime/types";

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../../hooks/useAuth", () => ({
  useAuth: () => ({
    data: {
      user_id: "u-1",
      email: "oncall@test.local",
      tenants: [{ tenant_id: "test-tenant", role: "admin" }],
    },
    isLoading: false,
  }),
}));

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: vi.fn(),
}));

vi.mock("../../lib/timeDisplay", () => ({
  useTimeDisplay: () => ({ format: "iso-local-ms" }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useParams: () => ({ incidentId: "inc-1" }),
    Link: ({
      children,
      to,
      params,
      search,
      ...props
    }: {
      children?: React.ReactNode;
      to: string;
      params?: Record<string, string>;
      search?: Record<string, unknown> | ((prev: Record<string, unknown>) => Record<string, unknown>);
    } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
      let href = to;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          href = href.includes(`$${k}`) ? href.replace(`$${k}`, encodeURIComponent(v)) : `${href}/${v}`;
        }
      }
      if (search) {
        const resolvedSearch = typeof search === "function" ? search({}) : search;
        const qs = new URLSearchParams(
          Object.entries(resolvedSearch)
            .filter(([, v]) => v !== undefined)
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

import { useRuntime } from "../../hooks/useRuntime";

const baseDetail: IncidentDetailResponse = {
  incident_id: "inc-1",
  title: "CPU spike",
  severity: "critical",
  status: "triggered",
  dedup_key: "rule-abc",
  triggered_at: "2026-05-18T10:00:00Z",
  resolved_at: null,
  triggered_by_rule_id: "rule-abc",
  runbook_url: null,
  rule_name: "High CPU Alert",
  impacted_service: null,
  timeline: [
    {
      event_time: "2026-05-18T10:00:01Z",
      event_type: "triggered",
      actor: "system",
      message: "Alert rule transitioned to active",
    },
    {
      event_time: "2026-05-18T10:00:05Z",
      event_type: "alert_fired",
      actor: "system",
      message: "High CPU Alert fired: value=95.30",
    },
  ],
};

function mockIncident(detail: IncidentDetailResponse, topology?: Promise<TopologyResponse>) {
  vi.mocked(useRuntime).mockReturnValue({
    incidents: { list: vi.fn(), get: vi.fn(async () => detail) },
    topology: { get: topology ? vi.fn(() => topology) : vi.fn() },
  } as unknown as RuntimeApi);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IncidentDetailPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

test("renders timeline events with humanized labels", async () => {
  mockIncident(baseDetail);
  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "CPU spike" }));
  expect(screen.getByText("triggered")).toBeInTheDocument();
  expect(screen.getByText("alert fired")).toBeInTheDocument();
});

test("renders view rule link on alert_fired when triggered_by_rule_id is set", async () => {
  mockIncident(baseDetail);
  renderPage();
  await waitFor(() => screen.getByText("→ View rule"));
  expect(screen.getByText("→ View rule")).toBeInTheDocument();
});

test("does not render view rule link when triggered_by_rule_id is null", async () => {
  mockIncident({
    ...baseDetail,
    triggered_by_rule_id: null,
  });
  renderPage();
  await waitFor(() => screen.getByText("alert fired"));
  expect(screen.queryByText("→ View rule")).not.toBeInTheDocument();
});

test("renders runbook_url as link when present", async () => {
  mockIncident({
    ...baseDetail,
    runbook_url: "https://runbooks.example.com/cpu-high",
  });
  renderPage();
  await waitFor(() => screen.getByText("https://runbooks.example.com/cpu-high"));
  const link = screen.getByRole("link", { name: "https://runbooks.example.com/cpu-high" });
  expect(link).toHaveAttribute("href", "https://runbooks.example.com/cpu-high");
});

test("does not render Runbook section when runbook_url is null", async () => {
  mockIncident(baseDetail);
  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1 }));
  expect(screen.queryByText("Runbook")).not.toBeInTheDocument();
});

test("renders Impacted Services panel when impacted_service is set", async () => {
  mockIncident(
    {
      ...baseDetail,
      impacted_service: "payments",
    },
    Promise.resolve({
      edges: [
        {
          caller: "api-gateway",
          callee: "payments",
          request_count: 500,
          error_rate: 0.1,
          p95_latency_ms: 120,
        },
      ],
    }),
  );
  renderPage();
  await waitFor(() => screen.getByText("Impacted Services"));
  expect(screen.getByText("Impacted Services")).toBeInTheDocument();
  expect(screen.getByText("→ Service Detail")).toBeInTheDocument();
});

test("does not render Impacted Services panel when impacted_service is null", async () => {
  mockIncident({
    ...baseDetail,
    impacted_service: null,
  });
  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1 }));
  expect(screen.queryByText("Impacted Services")).not.toBeInTheDocument();
});

test("renders responder action buttons and allows acknowledging and resolving", async () => {
  const acknowledgeMock = vi.fn().mockResolvedValue({ ...baseDetail, status: "acknowledged" });
  const updateStatusMock = vi.fn().mockResolvedValue({ ...baseDetail, status: "investigating" });
  const resolveMock = vi.fn().mockResolvedValue({ ...baseDetail, status: "resolved" });
  const addCommentMock = vi.fn().mockResolvedValue({ ...baseDetail });

  vi.mocked(useRuntime).mockReturnValue({
    incidents: {
      list: vi.fn(),
      get: vi.fn(async () => baseDetail),
      acknowledge: acknowledgeMock,
      updateStatus: updateStatusMock,
      resolve: resolveMock,
      addComment: addCommentMock,
      linkDeployment: vi.fn(),
    },
    topology: { get: vi.fn() },
  } as unknown as RuntimeApi);

  renderPage();
  await waitFor(() => screen.getByRole("button", { name: "Acknowledge" }));

  const ackBtn = screen.getByRole("button", { name: "Acknowledge" });
  expect(ackBtn).toBeInTheDocument();
  const investBtn = screen.getByRole("button", { name: "Investigate" });
  expect(investBtn).toBeInTheDocument();
  const resolveBtn = screen.getByRole("button", { name: "Resolve" });
  expect(resolveBtn).toBeInTheDocument();

  fireEvent.click(ackBtn);
  await waitFor(() => expect(acknowledgeMock).toHaveBeenCalledWith("test-tenant", "inc-1"));

  fireEvent.click(investBtn);
  await waitFor(() => expect(updateStatusMock).toHaveBeenCalledWith("test-tenant", "inc-1", "investigating"));

  fireEvent.click(resolveBtn);
  expect(resolveMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm resolve" }));
  await waitFor(() => expect(resolveMock).toHaveBeenCalledWith("test-tenant", "inc-1"));
});

test("uses /services topology link, numeric epoch ms for drill-down windows, and tolerates malformed event_time", async () => {
  mockIncident(
    {
      ...baseDetail,
      impacted_service: "payments",
      timeline: [
        ...baseDetail.timeline,
        {
          event_time: "not-a-timestamp",
          event_type: "comment",
          actor: "alice",
          message: "Note with bad clock",
        },
      ],
    },
    Promise.resolve({ edges: [] }),
  );
  renderPage();
  await waitFor(() => screen.getByText("Impacted Services"));
  const topoLink = screen.getByRole("link", { name: "→ View in Topology" });
  expect(topoLink.getAttribute("href")).toMatch(/^\/services\?/);
  expect(topoLink.getAttribute("href")).not.toContain("/topology");

  const logsLink = screen.getByRole("link", { name: "→ Observed Errors" });
  const expectedFrom = String(Date.parse(baseDetail.triggered_at));
  expect(logsLink.getAttribute("href")).toContain(`from=${expectedFrom}`);
  expect(logsLink.getAttribute("href")).toContain("service=payments");
  expect(screen.getByText("Note with bad clock")).toBeInTheDocument();
});

test("incident topology node click opens service drilldown actions", async () => {
  mockIncident(
    { ...baseDetail, impacted_service: "payments" },
    Promise.resolve({
      edges: [
        { caller: "gateway", callee: "payments", request_count: 50, error_rate: 0.1, p95_latency_ms: 300 },
      ],
    }),
  );
  renderPage();

  const nodeBtn = await screen.findByRole("button", { name: "gateway" });
  fireEvent.click(nodeBtn);

  const selectedPanel = await screen.findByTestId("incident-topology-selected");
  expect(selectedPanel).toHaveTextContent("gateway");
  expect(screen.getByRole("link", { name: /Inspect service/i })).toHaveAttribute("href", "/services/gateway");
});

test("escalates via runtime with target/reason, supports Mark mitigated and Link deployment", async () => {
  const updateStatusMock = vi.fn().mockResolvedValue({ ...baseDetail, status: "mitigated" });
  const escalateMock = vi.fn().mockResolvedValue({ ...baseDetail, status: "investigating" });
  const linkDeploymentMock = vi.fn().mockResolvedValue({ ...baseDetail, related_deployment_id: "dep-900" });

  vi.mocked(useRuntime).mockReturnValue({
    incidents: {
      list: vi.fn(),
      get: vi.fn(async () => baseDetail),
      acknowledge: vi.fn(),
      updateStatus: updateStatusMock,
      resolve: vi.fn(),
      addComment: vi.fn(),
      linkDeployment: linkDeploymentMock,
      escalate: escalateMock,
    },
    topology: { get: vi.fn() },
  } as unknown as RuntimeApi);

  renderPage();
  await waitFor(() => screen.getByRole("button", { name: "Mark mitigated" }));

  fireEvent.click(screen.getByRole("button", { name: "Mark mitigated" }));
  await waitFor(() => expect(updateStatusMock).toHaveBeenCalledWith("test-tenant", "inc-1", "mitigated"));

  fireEvent.click(screen.getByRole("button", { name: "Escalate" }));
  fireEvent.change(screen.getByLabelText("Escalation target"), { target: { value: "dba-oncall" } });
  fireEvent.change(screen.getByLabelText("Escalation reason"), { target: { value: "DB CPU pegged" } });
  fireEvent.click(screen.getByRole("button", { name: "Send escalation" }));
  await waitFor(() =>
    expect(escalateMock).toHaveBeenCalledWith("test-tenant", "inc-1", {
      target: "dba-oncall",
      reason: "DB CPU pegged",
    }),
  );

  fireEvent.change(screen.getByLabelText("Deployment ID"), { target: { value: "dep-900" } });
  fireEvent.click(screen.getByRole("button", { name: "Link deployment" }));
  await waitFor(() => expect(linkDeploymentMock).toHaveBeenCalledWith("test-tenant", "inc-1", "dep-900"));
});

test("supports Reopen when resolved, clickable evidence links, and Export postmortem", async () => {
  const updateStatusMock = vi.fn().mockResolvedValue({ ...baseDetail, status: "investigating" });
  vi.mocked(useRuntime).mockReturnValue({
    incidents: {
      list: vi.fn(),
      get: vi.fn(async () => ({
        ...baseDetail,
        status: "resolved",
        resolved_at: "2026-05-18T10:30:00Z",
        findings: [
          {
            id: "f-1",
            title: "DB pool exhausted",
            kind: "confirmed_cause",
            verified: true,
            evidence_refs: ["trace:trace-991", "log:pool_exhausted"],
          },
        ],
      })),
      updateStatus: updateStatusMock,
    },
    topology: { get: vi.fn() },
  } as unknown as RuntimeApi);

  const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:postmortem");
  const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

  renderPage();
  const reopenBtn = await screen.findByRole("button", { name: "Reopen" });
  fireEvent.click(reopenBtn);
  await waitFor(() => expect(updateStatusMock).toHaveBeenCalledWith("test-tenant", "inc-1", "investigating"));

  expect(screen.getByRole("link", { name: "trace:trace-991" })).toHaveAttribute("href", "/traces/trace-991");
  expect(screen.getByRole("link", { name: "log:pool_exhausted" }).getAttribute("href")).toMatch(/^\/logs/);

  fireEvent.click(screen.getByRole("button", { name: "Export postmortem" }));
  expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Postmortem exported/i)).toBeInTheDocument();

  createObjectUrlSpy.mockRestore();
  revokeObjectUrlSpy.mockRestore();
});

test("uses 15m pre-trigger buffer and retry for topology, shows DataFreshness/summary strip/rule link, and filters/reverses timeline", async () => {
  const topoGetMock = vi
    .fn()
    .mockRejectedValueOnce(new Error("topo down"))
    .mockResolvedValueOnce({ edges: [] });

  vi.mocked(useRuntime).mockReturnValue({
    incidents: {
      list: vi.fn(),
      get: vi.fn(async () => ({
        ...baseDetail,
        acknowledged_at: "2026-05-18T10:02:00Z",
        resolved_at: "2026-05-18T10:20:00Z",
        status: "resolved",
        impacted_service: "payments",
        timeline: [
          ...baseDetail.timeline,
          {
            event_time: "2026-05-18T10:02:00Z",
            event_type: "comment",
            actor: "alice",
            message: "Checking database locks",
          },
        ],
      })),
    },
    topology: { get: topoGetMock },
  } as unknown as RuntimeApi);

  renderPage();

  await screen.findByRole("heading", { level: 1, name: "CPU spike" });
  expect(screen.getByTestId("data-freshness")).toBeInTheDocument();

  // Summary strip with Duration (20m), TTA (2m), TTR (20m), Timeline Events (3)
  expect(screen.getByText("Duration")).toBeInTheDocument();
  expect(screen.getByText("Time to Acknowledge")).toBeInTheDocument();
  expect(screen.getByText("Time to Resolve")).toBeInTheDocument();
  expect(screen.getByText("Timeline Events")).toBeInTheDocument();
  expect(screen.getByText("2m")).toBeInTheDocument();

  // Triggered by rule link
  const ruleLink = screen.getByRole("link", { name: "High CPU Alert" });
  expect(ruleLink).toHaveAttribute("href", "/alerts/rule-abc");

  // Topology 15m pre-trigger buffer + Retry button on error
  const expectedFrom = Date.parse(baseDetail.triggered_at) - 15 * 60_000;
  expect(topoGetMock).toHaveBeenCalledWith(
    "test-tenant",
    expect.objectContaining({
      service: "payments",
      from: expectedFrom,
    }),
  );
  const topoRetry = await screen.findByRole("button", { name: "Retry" });
  fireEvent.click(topoRetry);
  await waitFor(() => expect(topoGetMock).toHaveBeenCalledTimes(2));

  // Timeline category filter & chronological sort toggle (oldest first by default)
  fireEvent.click(screen.getByRole("button", { name: "Notes" }));
  expect(screen.getByText("Checking database locks")).toBeInTheDocument();
  expect(screen.queryByText("Alert rule transitioned to active")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "All" }));
  expect(screen.getByText("Alert rule transitioned to active")).toBeInTheDocument();

  const orderToggle = screen.getByRole("button", { name: /Oldest first/i });
  fireEvent.click(orderToggle);
  expect(screen.getByRole("button", { name: /Newest first/i })).toBeInTheDocument();
});
