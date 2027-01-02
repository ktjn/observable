import { render, screen, within } from "@testing-library/react";

let App: typeof import("../App").default;

const TENANT_ID = "00000000-0000-0000-0000-000000000002";

function buildUsageReportResponse(overrides?: Partial<Record<string, unknown>>) {
  return {
    tenant_id: TENANT_ID,
    retention_days: 90,
    ingest_quota_per_sec: 500,
    from: "2026-05-22T08:00:00.000Z",
    to: "2026-05-22T14:00:00.000Z",
    telemetry_summary: {
      spans: 124,
      logs: 88,
      metric_points: 302,
      metric_series_created: 12,
    },
    control_plane_summary: {
      query_reads: 17,
      query_rows: 944,
      credential_checks: 9,
      credential_allows: 7,
      credential_denies: 2,
    },
    estimated_cost_index: 2434,
    ...overrides,
  };
}

beforeEach(async () => {
  window.localStorage.clear();
  window.history.pushState({}, "", "/admin");
  vi.resetModules();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }

      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), {
          status: 200,
        });
      }

      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(JSON.stringify(buildUsageReportResponse()), { status: 200 });
      }

      if (url.includes("/v1/admin/members")) {
        return new Response(JSON.stringify({ members: [] }), { status: 200 });
      }

      if (url.includes("/v1/tenants")) {
        return new Response(
          JSON.stringify({
            tenants: [{ id: TENANT_ID, name: "observable" }],
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  ({ default: App } = await import("../App"));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("renders the tenant usage report for the admin overview", async () => {
  render(<App />);

  await screen.findByRole("heading", { name: "Admin Console" });
  expect(screen.getByText(/Selected environment:/)).toBeInTheDocument();
  expect(screen.getByText(TENANT_ID)).toBeInTheDocument();
  expect(within(screen.getAllByRole("table")[0]).getByText("Tenant admin")).toBeInTheDocument();

  const usageSummary = await screen.findByRole("region", { name: "Usage summary" });
  expect(within(usageSummary).getByText("Cost index")).toBeInTheDocument();
  expect(within(usageSummary).getByText("2434")).toBeInTheDocument();

  const telemetry = screen.getByRole("region", { name: "Telemetry volume" });
  expect(within(telemetry).getByText("Spans")).toBeInTheDocument();
  expect(within(telemetry).getByText("124")).toBeInTheDocument();
  expect(within(telemetry).getByText("Logs")).toBeInTheDocument();
  expect(within(telemetry).getByText("88")).toBeInTheDocument();
  expect(within(telemetry).getByText("Metric points")).toBeInTheDocument();
  expect(within(telemetry).getByText("302")).toBeInTheDocument();

  const controlPlane = screen.getByRole("region", { name: "Control-plane activity" });
  expect(within(controlPlane).getByText("Query reads")).toBeInTheDocument();
  expect(within(controlPlane).getByText("17")).toBeInTheDocument();
  expect(within(controlPlane).getByText("Credential denials")).toBeInTheDocument();
  expect(within(controlPlane).getByText("2")).toBeInTheDocument();

  expect(screen.getByText(/1 environment available in the selected tenant/)).toBeInTheDocument();

  const quotaPosture = screen.getByRole("heading", { name: "Quota posture" });
  expect(quotaPosture).toBeInTheDocument();
  const quotaSection = quotaPosture.closest("section");
  if (!quotaSection) throw new Error("Expected Quota posture section");
  expect(within(quotaSection).getByText("Ingest quota")).toBeInTheDocument();
  expect(within(quotaSection).getByText("500 req/s")).toBeInTheDocument();
  expect(within(quotaSection).queryAllByText(/retention|90 days/i)).toHaveLength(0);
  expect(within(quotaSection).queryByText("Cost index")).not.toBeInTheDocument();

  const envScope = screen.getByRole("heading", { name: "Environment scope" });
  expect(envScope).toBeInTheDocument();

  const nav = screen.getByRole("navigation", { name: "Admin console sections" });
  expect(within(nav).getByRole("link", { name: "Identity" })).toHaveAttribute("href", "/admin/identity");
  expect(within(nav).getByRole("link", { name: "Ingest" })).toHaveAttribute("href", "/setup");
  expect(within(nav).getByRole("link", { name: "Tokens" })).toHaveAttribute("href", "/setup/tokens");
  expect(within(nav).getByRole("link", { name: "LLM" })).toHaveAttribute("href", "/setup/llm");
  expect(screen.queryByRole("heading", { name: "Identity provider" })).not.toBeInTheDocument();
});

test("renders zero usage without an empty state", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }

      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), {
          status: 200,
        });
      }

      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(
          JSON.stringify(
            buildUsageReportResponse({
              telemetry_summary: {
                spans: 0,
                logs: 0,
                metric_points: 0,
                metric_series_created: 0,
              },
              control_plane_summary: {
                query_reads: 0,
                query_rows: 0,
                credential_checks: 0,
                credential_allows: 0,
                credential_denies: 0,
              },
              estimated_cost_index: 0,
            }),
          ),
          { status: 200 },
        );
      }

      if (url.includes("/v1/tenants")) {
        return new Response(
          JSON.stringify({
            tenants: [{ id: TENANT_ID, name: "observable" }],
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  ({ default: App } = await import("../App"));

  render(<App />);

  await screen.findByRole("heading", { name: "Admin Console" });
  const usageSummary = await screen.findByRole("region", { name: "Usage summary" });
  expect(within(usageSummary).getByText("Cost index")).toBeInTheDocument();
  expect(within(usageSummary).getAllByText("0")).toHaveLength(4);

  const telemetry = screen.getByRole("region", { name: "Telemetry volume" });
  expect(within(telemetry).getAllByText("0")).toHaveLength(4);

  const controlPlane = screen.getByRole("region", { name: "Control-plane activity" });
  expect(within(controlPlane).getAllByText("0")).toHaveLength(5);
});

test("renders tenant context and an inline error when the usage report fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }

      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), {
          status: 200,
        });
      }

      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(JSON.stringify({ error: "internal error" }), { status: 500 });
      }

      if (url.includes("/v1/tenants")) {
        return new Response(
          JSON.stringify({
            tenants: [{ id: TENANT_ID, name: "observable" }],
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  ({ default: App } = await import("../App"));

  render(<App />);

  await screen.findByRole("heading", { name: "Admin Console" });
  expect(within(screen.getAllByRole("table")[0]).getByText("Tenant admin")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Environment scope" })).toBeInTheDocument();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/Failed to load the tenant usage report/i);
  expect(screen.queryByText("Loading admin console…")).not.toBeInTheDocument();
  expect(screen.queryByText("Loading usage report…")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Usage summary" })).not.toBeInTheDocument();
});

test("renders the fleet management page at /admin/fleet with empty state and active reporting hosts", async () => {
  window.history.pushState({}, "", "/admin/fleet");

  const first = render(<App />);
  await screen.findByRole("heading", { name: "Fleet management" });
  expect(await screen.findByText("No reporting hosts yet")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Configure collector setup/i })).toHaveAttribute("href", "/setup");
  expect(screen.getByText(/Remote config \(OpAMP\)/i)).toBeInTheDocument();
  expect(screen.queryByText("agent.up", { selector: "td" })).not.toBeInTheDocument();
  first.unmount();

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/infrastructure")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                entity_type: "host",
                entity_id: "host-web-01",
                display_name: "web-01.prod",
                parent_id: null,
                parent_display_name: null,
                environment: "prod",
                health_state: "healthy",
                last_seen_unix_nano: 1_780_000_000_000_000_000,
                related_services: ["checkout", "gateway"],
                log_rate_per_minute: 120,
                error_rate: 0.01,
                restart_count: 0,
                cpu_usage: 0.35,
                memory_usage: 0.55,
                disk_usage: 0.4,
                network_io: 1024,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );

  vi.resetModules();
  ({ default: App } = await import("../App"));

  render(<App />);
  const hostLink = await screen.findByRole("link", { name: "web-01.prod" });
  expect(hostLink).toHaveAttribute("href", "/infrastructure/host/host-web-01");
  expect(screen.getByRole("heading", { name: "Reporting hosts" })).toBeInTheDocument();
  expect(screen.getByText("checkout, gateway")).toBeInTheDocument();
});

test("renders the members management page at /admin/members", async () => {
  window.history.pushState({}, "", "/admin/members");

  render(<App />);

  await screen.findByRole("heading", { name: "Members" });
  await screen.findByText("No members");
});

test("high telemetry volume counts use neutral info tone instead of danger tone", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), { status: 200 });
      }
      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(
          JSON.stringify(
            buildUsageReportResponse({
              telemetry_summary: {
                spans: 50000,
                logs: 25000,
                metric_points: 100000,
                metric_series_created: 1500,
              },
              control_plane_summary: {
                query_reads: 5000,
                query_rows: 80000,
                credential_checks: 2000,
                credential_allows: 2000,
                credential_denies: 0,
              },
            }),
          ),
          { status: 200 },
        );
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  ({ default: App } = await import("../App"));

  render(<App />);
  const telemetry = await screen.findByRole("region", { name: "Telemetry volume" });
  expect(within(telemetry).getByText("50.0K")).toBeInTheDocument();
  expect(within(telemetry).getByText("100.0K")).toBeInTheDocument();
  const spansCard = within(telemetry).getByText("Spans").closest("article");
  expect(spansCard?.className).toContain("border-t-[var(--brand)]");
  expect(spansCard?.className).not.toContain("border-t-[var(--bad)]");
});

test("supports billing period selector and CSV usage report export", async () => {
  const fetchSpy = vi.mocked(globalThis.fetch);
  const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:usage-csv");
  const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const { fireEvent, waitFor } = await import("@testing-library/react");

  render(<App />);
  const periodSelect = await screen.findByLabelText("Billing period");
  fireEvent.change(periodSelect, { target: { value: "24h" } });

  await waitFor(() =>
    expect(
      fetchSpy.mock.calls.filter(([input]) => String(input).includes("/v1/tenants/usage-report")).length,
    ).toBeGreaterThanOrEqual(2),
  );

  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
  const csv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(createObjectUrlSpy.mock.calls[0][0] as Blob);
  });
  expect(csv).toContain('"ingest_quota_per_sec","500"');
  expect(csv).not.toContain("retention_days");
  expect(screen.getByText(/Usage report exported/i)).toBeInTheDocument();

  createObjectUrlSpy.mockRestore();
  revokeObjectUrlSpy.mockRestore();
});

test("renders DataFreshness, Refresh button refetches report, and role 'admin' maps cleanly", async () => {
  const { fireEvent, waitFor } = await import("@testing-library/react");
  let reportCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "admin" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), { status: 200 });
      }
      if (url.includes("/v1/tenants/usage-report")) {
        reportCalls += 1;
        return new Response(JSON.stringify(buildUsageReportResponse()), { status: 200 });
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  vi.resetModules();
  ({ default: App } = await import("../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Admin Console" });
  expect(await screen.findByTestId("data-freshness")).toBeInTheDocument();
  expect(within(screen.getAllByRole("table")[0]).getByText("Admin")).toBeInTheDocument();

  const refreshBtn = screen.getByRole("button", { name: "Refresh" });
  const before = reportCalls;
  fireEvent.click(refreshBtn);
  await waitFor(() => expect(reportCalls).toBeGreaterThan(before));
});

test("tenant admin can create a tenant and sees a switch action", async () => {
  const { fireEvent, waitFor } = await import("@testing-library/react");
  let postedBody: unknown = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/tenants") && method === "POST") {
        postedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            id: "00000000-0000-0000-0000-000000000099",
            name: "home",
            retention_days: 30,
            ingest_quota_per_sec: 100,
          }),
          { status: 201 },
        );
      }
      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), { status: 200 });
      }
      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(JSON.stringify(buildUsageReportResponse()), { status: 200 });
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  vi.resetModules();
  ({ default: App } = await import("../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Admin Console" });
  const input = await screen.findByLabelText("New tenant name");
  fireEvent.change(input, { target: { value: "home" } });
  fireEvent.click(screen.getByRole("button", { name: "Create tenant" }));

  await waitFor(() => expect(postedBody).toEqual({ name: "home" }));
  expect(await screen.findByText("Tenant home created.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Switch to home" })).toBeInTheDocument();
});

test("create tenant shows conflict error on 409", async () => {
  const { fireEvent } = await import("@testing-library/react");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/tenants") && method === "POST") {
        return new Response(JSON.stringify({ error: "conflict" }), { status: 409 });
      }
      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), { status: 200 });
      }
      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(JSON.stringify(buildUsageReportResponse()), { status: 200 });
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  vi.resetModules();
  ({ default: App } = await import("../App"));

  render(<App />);
  const input = await screen.findByLabelText("New tenant name");
  fireEvent.change(input, { target: { value: "home" } });
  fireEvent.click(screen.getByRole("button", { name: "Create tenant" }));

  expect(await screen.findByText("A tenant with that name already exists.")).toBeInTheDocument();
});

test("viewer does not see create tenant form", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "user-1",
            email: "viewer@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "viewer" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [{ environment: "prod" }] }), { status: 200 });
      }
      if (url.includes("/v1/tenants/usage-report")) {
        return new Response(JSON.stringify(buildUsageReportResponse()), { status: 200 });
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
  vi.resetModules();
  ({ default: App } = await import("../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Admin Console" });
  expect(screen.queryByLabelText("New tenant name")).not.toBeInTheDocument();
});
