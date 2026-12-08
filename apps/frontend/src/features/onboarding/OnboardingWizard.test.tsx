import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const TENANT_ID = "00000000-0000-0000-0000-000000000002";

let App: typeof import("../../App").default;

function stubFetch(overrides: Record<string, (init?: RequestInit) => Response> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      for (const [pattern, handler] of Object.entries(overrides)) {
        if (url.includes(pattern)) return handler(init);
      }
      if (url.includes("/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user_id: "aaaaaaaa-0000-0000-0000-000000000001",
            email: "alice@example.com",
            tenants: [{ tenant_id: TENANT_ID, role: "tenant_admin" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/tenants/") && url.includes("/environments")) {
        return new Response(JSON.stringify({ environments: [] }), { status: 200 });
      }
      if (url.includes("/v1/tenants")) {
        return new Response(JSON.stringify({ tenants: [{ id: TENANT_ID, name: "observable" }] }), {
          status: 200,
        });
      }
      if (url.includes("/v1/setup/status")) {
        return new Response(JSON.stringify({ state: "waiting", traces: 0, logs: 0, metrics: 0 }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }),
  );
}

beforeEach(async () => {
  window.localStorage.clear();
  window.history.pushState({}, "", "/getting-started");
  vi.resetModules();
  stubFetch();
  ({ default: App } = await import("../../App"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

test("renders language picker on first visit", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  expect(screen.getByText("Node.js")).toBeInTheDocument();
  expect(screen.getByText("Python")).toBeInTheDocument();
  expect(screen.getByText("Go")).toBeInTheDocument();
});

test("shows an already-set-up nudge on a fresh wizard visit when the tenant already has telemetry", async () => {
  stubFetch({
    "/v1/services/summary": () =>
      new Response(
        JSON.stringify({
          items: [
            {
              service_name: "checkout",
              request_rate: 10,
              error_rate: 0,
              p95_latency_ms: 50,
              slo_breaching: false,
              active_alert_count: 0,
              latest_deployment: null,
            },
          ],
        }),
        { status: 200 },
      ),
  });
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  expect(await screen.findByText(/already (sending|flowing)|telemetry is already/i)).toBeInTheDocument();
});

test("does not crash when /v1/services/summary returns a body without an items field", async () => {
  // stubFetch's own unmatched-route fallback returns "{}" with 200, which is
  // exactly this shape -- this test exists to pin that fallback (and any
  // other malformed-but-200 response) from ever crashing the onboarding route.
  let resolveSummaryFetched: () => void;
  const summaryFetched = new Promise<void>((resolve) => {
    resolveSummaryFetched = resolve;
  });
  stubFetch({
    "/v1/services/summary": () => {
      resolveSummaryFetched();
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });

  // Wait for the services-summary fetch to resolve, then flush the
  // resulting react-query state update and re-render, or an assertion of
  // absence could pass merely because the query hadn't settled yet.
  await summaryFetched;
  await act(async () => {});

  expect(screen.queryByText(/something went wrong/i)).not.toBeInTheDocument();
});

test("does not show the already-set-up nudge when the tenant has no services yet", async () => {
  let resolveSummaryFetched: () => void;
  const summaryFetched = new Promise<void>((resolve) => {
    resolveSummaryFetched = resolve;
  });
  stubFetch({
    "/v1/services/summary": () => {
      resolveSummaryFetched();
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    },
  });
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });

  // Same reasoning as above: wait for the actual fetch resolution and one
  // more flush, not just for the request to have been issued, or this
  // assertion could pass vacuously while the query is still pending.
  await summaryFetched;
  await act(async () => {});

  expect(screen.queryByText(/already (sending|flowing)|telemetry is already/i)).not.toBeInTheDocument();
});

test("Next button disabled until language selected", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  const nextBtn = screen.getByRole("button", { name: "Next →" });
  expect(nextBtn).toBeDisabled();
  fireEvent.click(screen.getByText("Node.js"));
  expect(nextBtn).not.toBeDisabled();
});

test("advances to API key step after language selection", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  fireEvent.click(screen.getByText("Python"));
  fireEvent.click(screen.getByRole("button", { name: "Next →" }));
  expect(screen.getAllByText("Get API key").length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Create API key" })).toBeInTheDocument();
});

test("creates token, displays key and populated SDK command on step 2, then advances to waiting step", async () => {
  stubFetch({
    "/v1/tokens": (init) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-001",
            name: "onboarding-nodejs",
            environment: "production",
            created_at: new Date().toISOString(),
            revoked: false,
            plaintext: "secret-token-abc",
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ tokens: [] }), { status: 200 });
    },
  });
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  fireEvent.click(screen.getByText("Node.js"));
  fireEvent.click(screen.getByRole("button", { name: "Next →" }));
  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));

  await waitFor(() => expect(screen.getByText("secret-token-abc")).toBeInTheDocument());
  expect(screen.getByText("secret-token-abc").closest('[role="alert"]')).toBeNull();
  expect(screen.getByRole("button", { name: "Copy API key" })).toBeInTheDocument();
  expect(screen.getByText(/OTEL_SERVICE_NAME=/)).toBeInTheDocument();
  expect(screen.getByText(/deployment\.environment=production/)).toBeInTheDocument();

  const nextBtn = screen.getByRole("button", { name: "My SDK is configured →" });
  expect(nextBtn).toBeEnabled();
  fireEvent.click(nextBtn);

  await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument());
  expect(screen.getByRole("status").className).toContain("motion-safe:animate-pulse");
  expect(screen.getByText("secret-token-abc").closest('[role="alert"]')).toBeNull();
});

test("announces empty environment validation error with role=alert", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  fireEvent.click(screen.getByText("Node.js"));
  fireEvent.click(screen.getByRole("button", { name: "Next →" }));

  fireEvent.change(screen.getByLabelText("Environment", { selector: "input" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Environment is required.");
});

test("shows success state when signals detected", async () => {
  stubFetch({
    "/v1/tokens": (init) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-001",
            name: "onboarding-nodejs",
            environment: "production",
            created_at: new Date().toISOString(),
            revoked: false,
            plaintext: "secret-token-abc",
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ tokens: [] }), { status: 200 });
    },
    "/v1/setup/status": () =>
      new Response(JSON.stringify({ state: "detected", traces: 1, logs: 0, metrics: 0 }), { status: 200 }),
  });
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  fireEvent.click(screen.getByText("Node.js"));
  fireEvent.click(screen.getByRole("button", { name: "Next →" }));
  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "My SDK is configured →" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "My SDK is configured →" }));

  await waitFor(() => expect(screen.getByText(/first signal arrived/i)).toBeInTheDocument(), {
    timeout: 10000,
  });
});

test("reload on done step without cached counts still renders StepDone and Start over action", async () => {
  window.localStorage.setItem(
    "observable_onboarding",
    JSON.stringify({ step: "done", language: "nodejs", complete: false }),
  );
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  expect(await screen.findByRole("heading", { name: /first signal arrived/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Go to Services →" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
});

test("skip wizard sets complete flag", async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });

  fireEvent.click(screen.getByRole("button", { name: "Skip wizard" }));

  const stored = JSON.parse(localStorage.getItem("observable_onboarding") ?? "{}");
  expect(stored.complete).toBe(true);
});

test("supports Service name customization in SDK snippet, Check now + error alert in StepWaiting, and quick links in StepDone", async () => {
  let statusCalls = 0;
  stubFetch({
    "/v1/tokens": (init) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "tok-002",
            name: "onboarding-nodejs",
            environment: "production",
            created_at: new Date().toISOString(),
            revoked: false,
            plaintext: "secret-token-xyz",
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ tokens: [] }), { status: 200 });
    },
    "/v1/setup/status": () => {
      statusCalls += 1;
      if (statusCalls === 1) {
        return new Response(JSON.stringify({ error: "poll failed" }), { status: 500 });
      }
      return new Response(JSON.stringify({ state: "waiting", traces: 0, logs: 0, metrics: 0 }), {
        status: 200,
      });
    },
  });
  vi.resetModules();
  ({ default: App } = await import("../../App"));

  render(<App />);
  await screen.findByRole("heading", { name: "Getting Started" });
  fireEvent.click(screen.getByText("Node.js"));
  fireEvent.click(screen.getByRole("button", { name: "Next →" }));

  fireEvent.change(screen.getByLabelText("Service name"), { target: { value: "orders-api" } });
  expect(screen.getByText(/OTEL_SERVICE_NAME=orders-api/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "My SDK is configured →" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "My SDK is configured →" }));

  const checkNowBtn = await screen.findByRole("button", { name: "Check now" });
  expect(await screen.findByRole("alert")).toHaveTextContent(/signal status check failed/i);
  fireEvent.click(checkNowBtn);
  await waitFor(() => expect(statusCalls).toBeGreaterThanOrEqual(2));

  // Done step exposes quick links
  window.localStorage.setItem(
    "observable_onboarding",
    JSON.stringify({ step: "done", language: "nodejs", complete: false }),
  );
  vi.resetModules();
  ({ default: App } = await import("../../App"));
  render(<App />);
  expect(await screen.findByRole("link", { name: "View Traces" })).toHaveAttribute("href", "/traces");
  expect(screen.getByRole("link", { name: "View Logs" })).toHaveAttribute("href", "/logs");
  expect(screen.getByRole("link", { name: "View Metrics" })).toHaveAttribute("href", "/metrics");
});
