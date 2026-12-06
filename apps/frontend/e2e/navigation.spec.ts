import { test, expect } from "@playwright/test";
import { mockCatalog } from "./catalogFixtures";

test("catalog navigation shows coverage, gaps, providers and ownerless assets", async ({ page }) => {
  await mockCatalog(page);
  await page.goto("/catalog");
  await expect(page.getByRole("table", { name: "Catalog services" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Checkout.*Critical.*Live/ })).toBeVisible();
  await page.getByRole("link", { name: "Coverage", exact: true }).click();
  await expect(page.getByRole("row", { name: /Checkout.*Unknown.*Stale/ })).toBeVisible();
  await page.getByRole("link", { name: "Gaps", exact: true }).click();
  await expect(page.getByRole("row", { name: /Objective.*Open/ })).toBeVisible();
  await page.getByRole("link", { name: "Providers", exact: true }).click();
  await expect(page.getByRole("row", { name: /Payment Gateway.*Material/ })).toBeVisible();
  await expect(
    page.getByRole("row", { name: /Card Tokenizer.*Unregistered provider.*Tokenize cards/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Payment Gateway", exact: true }).click();
  await expect(page.getByText("Processing agreement")).toBeVisible();
  await expect(page.getByRole("row", { name: /Authorize payments.*Checkout/ })).toBeVisible();
  await page.getByRole("link", { name: "Back to providers" }).click();
  await page.getByRole("link", { name: "Ownerless assets", exact: true }).click();
  await expect(page.getByRole("row", { name: /Checkout errors.*Departed/ })).toBeVisible();
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
  await expect(page.getByText("Commerce team", { exact: false })).toBeVisible();
  await expect(page.getByText("#checkout-on-call")).toBeVisible();
  await expect(page.getByText("Uncovered", { exact: true })).toBeVisible();
  await expect(page.getByText("No active objective")).toBeVisible();
});

// ── Shared mocks ──────────────────────────────────────────────────────────────

const MOCK_USER = {
  user_id: "00000000-0000-0000-0000-000000000001",
  email: "test@example.com",
  tenants: [{ tenant_id: "00000000-0000-0000-0000-000000000001", role: "admin" }],
};

async function mockAuth(page: import("@playwright/test").Page) {
  await page.route("**/v1/auth/me", (route) => route.fulfill({ json: MOCK_USER }));
  await page.route("**/v1/tenants", (route) =>
    route.fulfill({
      json: { tenants: [{ id: "00000000-0000-0000-0000-000000000001", name: "observable" }] },
    }),
  );
  await page.route("**/v1/tenants/**/environments", (route) =>
    route.fulfill({ json: { environments: [{ environment: "prod" }] } }),
  );
}

const T_NS = 1_700_000_000_000_000_000;
const TRACE_ID = "aaaa000000000000000000000000001a";

// ── Sidebar navigation ────────────────────────────────────────────────────────

test.describe("sidebar navigation", () => {
  test.beforeEach(async ({ page }) => {
    await mockAuth(page);
    // stub all data endpoints so pages can render without backend
    await page.route("**/v1/nlq", (route) => route.fulfill({ json: { type: "frame", frame: { data: [] } } }));
    await page.route("**/v1/traces/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));
    await page.route("**/v1/logs/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));
    await page.route("**/v1/services/summary**", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/v1/services", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/v1/topology**", (route) => route.fulfill({ json: { edges: [] } }));
    await page.route("**/v1/alerts/rules**", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/v1/slos**", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/v1/notification-channels**", (route) => route.fulfill({ json: [] }));
    await page.route("**/v1/dashboards", (route) => route.fulfill({ json: { items: [] } }));
  });

  test("clicking Traces in sidebar navigates to /traces", async ({ page }) => {
    await page.goto("/logs");
    await page.waitForSelector("text=Logs");
    await page.getByRole("link", { name: "Traces", exact: true }).click();
    await expect(page).toHaveURL(/\/traces/);
    await page.screenshot({ path: "e2e/screenshots/nav-sidebar-traces.png", fullPage: true });
  });

  test("clicking Logs in sidebar navigates to /logs", async ({ page }) => {
    await page.goto("/traces");
    await page.waitForSelector("text=Traces");
    await page.locator('a[href="/logs"]').click();
    await expect(page).toHaveURL(/\/logs/);
    await page.screenshot({ path: "e2e/screenshots/nav-sidebar-logs.png", fullPage: true });
  });

  test("clicking Infrastructure in sidebar navigates to /infrastructure", async ({ page }) => {
    await page.goto("/traces");
    await page.waitForSelector("text=Traces");
    await page.locator('a[href="/infrastructure"]').click();
    await expect(page).toHaveURL(/\/infrastructure/);
    await page.screenshot({ path: "e2e/screenshots/nav-sidebar-infrastructure.png", fullPage: true });
  });

  test("clicking Dashboards in sidebar navigates to /dashboards", async ({ page }) => {
    await page.goto("/traces");
    await page.waitForSelector("text=Traces");
    await page.locator('a[href="/dashboards"]').click();
    await expect(page).toHaveURL(/\/dashboards/);
    await page.screenshot({ path: "e2e/screenshots/nav-sidebar-dashboards.png", fullPage: true });
  });

  test("clicking Alerts & SLOs in sidebar navigates to /alerts", async ({ page }) => {
    await page.goto("/traces");
    await page.waitForSelector("text=Traces");
    await page.locator('a[href="/alerts"]').click();
    await expect(page).toHaveURL(/\/alerts/);
    await page.screenshot({ path: "e2e/screenshots/nav-sidebar-alerts.png", fullPage: true });
  });
});

// ── Trace row → detail drilldown ──────────────────────────────────────────────

test.describe("trace drilldown", () => {
  test("clicking a trace ID link navigates to trace detail", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/nlq", (route) =>
      route.fulfill({
        json: {
          type: "frame",
          frame: {
            data: [
              {
                trace_id: TRACE_ID,
                root_service: "checkout",
                root_operation: "GET /order",
                duration_ms: 150,
                status_code: "ERROR",
                environment: "prod",
                start_time_unix_nano: T_NS,
              },
            ],
          },
        },
      }),
    );
    await page.route("**/v1/traces/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));
    await page.route(`**/v1/traces/${TRACE_ID}`, (route) =>
      route.fulfill({
        json: {
          trace_id: TRACE_ID,
          spans: [
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              trace_id: TRACE_ID,
              span_id: "span001",
              service_name: "checkout",
              operation_name: "GET /order",
              start_time_unix_nano: 1_000_000_000,
              end_time_unix_nano: 6_000_000_000,
              duration_ns: 5_000_000_000,
              status_code: "ERROR",
            },
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              trace_id: TRACE_ID,
              span_id: "span002",
              service_name: "payments",
              operation_name: "POST /charge",
              start_time_unix_nano: 2_000_000_000,
              end_time_unix_nano: 5_000_000_000,
              duration_ns: 3_000_000_000,
              status_code: "OK",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/logs**", (route) => route.fulfill({ json: { logs: [], total: 0, facets: {} } }));

    await page.goto("/traces");
    await page.waitForSelector('[aria-label="Trace results"]');
    await page.locator('[aria-label="Trace results"] tbody tr').first().locator("a").click();
    await expect(page).toHaveURL(new RegExp(TRACE_ID));
    await page.waitForSelector("text=GET /order");
    await page.screenshot({ path: "e2e/screenshots/nav-trace-detail.png", fullPage: true });
  });
});

// ── Service row → detail drilldown ───────────────────────────────────────────

test.describe("service drilldown", () => {
  test("clicking a service name navigates to service detail", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/services/summary**", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              service_name: "checkout",
              request_rate: 42.5,
              error_rate: 0.001,
              p95_latency_ms: 85,
              slo_breaching: false,
              active_alert_count: 0,
              latest_deployment: "v1.4.2",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/services", (route) => route.fulfill({ json: { items: ["checkout"] } }));
    await page.route("**/v1/topology**", (route) => route.fulfill({ json: { edges: [] } }));
    await page.route("**/v1/services/checkout/summary**", (route) =>
      route.fulfill({
        json: {
          service: {
            service_name: "checkout",
            request_rate: 42.5,
            error_rate: 0.001,
            p95_latency_ms: 85,
            slo_breaching: false,
            active_alert_count: 0,
            latest_deployment: "v1.4.2",
          },
        },
      }),
    );
    await page.route("**/v1/deployments**", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/v1/infrastructure**", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/v1/metrics**", (route) => route.fulfill({ json: { series: [] } }));
    await page.route("**/v1/alerts/rules**", (route) => route.fulfill({ json: { items: [] } }));

    await page.goto("/services");
    await page.waitForSelector("table[aria-label='Service catalog']");
    await page.locator("table[aria-label='Service catalog'] a", { hasText: "checkout" }).click();
    await expect(page).toHaveURL(/\/services\/checkout/);
    await page.screenshot({ path: "e2e/screenshots/nav-service-detail.png", fullPage: true });
  });
});

// ── Services: List ↔ Topology toggle ─────────────────────────────────────────

test.describe("services view toggle", () => {
  test.beforeEach(async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/services/summary**", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              service_name: "checkout",
              request_rate: 42.5,
              error_rate: 0.001,
              p95_latency_ms: 85,
              slo_breaching: false,
              active_alert_count: 0,
              latest_deployment: "v1.4.2",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/services", (route) =>
      route.fulfill({ json: { items: ["checkout", "payments"] } }),
    );
    await page.route("**/v1/topology**", (route) =>
      route.fulfill({
        json: {
          edges: [
            {
              caller: "checkout",
              callee: "payments",
              request_count: 1000,
              error_rate: 0.02,
              p95_latency_ms: 45,
            },
          ],
        },
      }),
    );
  });

  test("switching to Topology view shows the canvas", async ({ page }) => {
    await page.goto("/services");
    await page.waitForSelector("table[aria-label='Service catalog']");
    await page.locator("button", { hasText: "Topology" }).click();
    await expect(page.locator("[data-testid='topology-background']")).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/nav-services-topology.png", fullPage: true });
  });

  test("switching back to List view restores the table", async ({ page }) => {
    await page.goto("/services");
    await page.waitForSelector("table[aria-label='Service catalog']");
    await page.locator("button", { hasText: "Topology" }).click();
    await expect(page.locator("[data-testid='topology-background']")).toBeVisible();
    await page.locator("button", { hasText: "List" }).click();
    await expect(page.locator("table[aria-label='Service catalog']")).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/nav-services-list-restored.png", fullPage: true });
  });
});

// ── Alerts: tab navigation ────────────────────────────────────────────────────

test.describe("alerts tab navigation", () => {
  test.beforeEach(async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/alerts/rules**", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              rule_id: "r1",
              name: "High Error Rate",
              metric_name: "error_rate",
              operator: "gt",
              threshold: 0.05,
              severity: "critical",
              silenced: false,
              state: "active",
              firing: true,
              last_fired_at: "2026-05-15T10:00:00Z",
              notification_channels: [],
              auto_trigger_incident: true,
            },
          ],
        },
      }),
    );
    await page.route("**/v1/slos**", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              slo_id: "slo-1",
              service_name: "checkout",
              environment: "prod",
              sli_type: "availability",
              target: 0.999,
              window_days: 30,
              burn_rate_fast_threshold: 14.4,
              burn_rate_slow_threshold: 1.0,
              description: "Checkout availability SLO",
              firing: false,
              last_fired_at: null,
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/notifications/channels**", (route) => route.fulfill({ json: [] }));
  });

  test("clicking SLOs tab shows SLO content", async ({ page }) => {
    await page.goto("/alerts");
    await page.waitForSelector("table[aria-label='Alert rules']");
    await page.getByRole("tab", { name: "SLOs" }).click();
    await expect(page.locator("text=Checkout availability SLO")).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/nav-alerts-slos-tab.png", fullPage: true });
  });

  test("clicking Notification Channels tab shows channels content", async ({ page }) => {
    await page.goto("/alerts");
    await page.waitForSelector("table[aria-label='Alert rules']");
    await page.getByRole("tab", { name: "Notification Channels" }).click();
    await expect(page.locator("text=No notification channels")).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/nav-alerts-channels-tab.png", fullPage: true });
  });

  test("Notification Channels tab shows ErrorState with retry when the channels request fails", async ({
    page,
  }) => {
    await page.route("**/v1/notifications/channels**", (route) =>
      route.fulfill({ status: 500, json: { error: "internal error" } }),
    );
    await page.goto("/alerts");
    await page.waitForSelector("table[aria-label='Alert rules']");
    await page.getByRole("tab", { name: "Notification Channels" }).click();
    await expect(page.locator("text=Failed to load channels")).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/nav-alerts-channels-tab-error.png", fullPage: true });
  });

  test("clicking back to Alert Rules tab restores the table", async ({ page }) => {
    await page.goto("/alerts");
    await page.waitForSelector("table[aria-label='Alert rules']");
    await page.getByRole("tab", { name: "SLOs" }).click();
    await expect(page.locator("text=Checkout availability SLO")).toBeVisible();
    await page.getByRole("tab", { name: "Alert Rules" }).click();
    await expect(page.locator("table[aria-label='Alert rules']")).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/nav-alerts-rules-restored.png", fullPage: true });
  });
});

// ── Dashboard: Open card → detail ────────────────────────────────────────────

test.describe("dashboard navigation", () => {
  test("clicking Open on a dashboard card navigates to dashboard detail", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/dashboards", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              dashboard_id: "dash-1",
              name: "Checkout Overview",
              panels: [],
              created_at: "2026-05-05T00:00:00Z",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/dashboards/dash-1", (route) =>
      route.fulfill({
        json: {
          dashboard_id: "dash-1",
          name: "Checkout Overview",
          panels: [],
          created_at: "2026-05-05T00:00:00Z",
        },
      }),
    );
    await page.route("**/v1/nlq", (route) => route.fulfill({ json: { type: "frame", frame: { data: [] } } }));

    await page.goto("/dashboards");
    await page.waitForSelector("[aria-label='Dashboard cards']");
    await page.locator("[aria-label='Dashboard cards'] a", { hasText: "Open" }).first().click();
    await expect(page).toHaveURL(/\/dashboards\/dash-1/);
    await page.screenshot({ path: "e2e/screenshots/nav-dashboard-detail.png", fullPage: true });
  });

  test("dashboard detail shows ErrorState when the dashboard fails to load", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/dashboards", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              dashboard_id: "dash-1",
              name: "Checkout Overview",
              panels: [],
              created_at: "2026-05-05T00:00:00Z",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/dashboards/dash-1", (route) =>
      route.fulfill({ status: 500, json: { error: "internal error" } }),
    );

    await page.goto("/dashboards");
    await page.waitForSelector("[aria-label='Dashboard cards']");
    await page.locator("[aria-label='Dashboard cards'] a", { hasText: "Open" }).first().click();
    await expect(page).toHaveURL(/\/dashboards\/dash-1/);
    await expect(page.locator("text=Dashboard could not be loaded")).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: "e2e/screenshots/nav-dashboard-detail-error.png", fullPage: true });
  });
});

// ── Explorer field ↔ table-column synchronization ────────────────────────────

test.describe("field column toggles", () => {
  test("log field action toggles a synchronized table column", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/nlq", (route) =>
      route.fulfill({
        json: {
          type: "frame",
          frame: {
            data: [
              {
                log_id: "log-field-column",
                timestamp_unix_nano: T_NS,
                observed_timestamp_unix_nano: T_NS,
                severity_number: 9,
                body: "unique log column row",
                service_name: "log-column-service-536",
                environment: "prod",
                host_id: "host-field-column",
                trace_id: null,
                span_id: null,
                fingerprint: null,
                attributes: {},
                resource_attributes: {},
              },
            ],
          },
        },
      }),
    );
    await page.route("**/v1/logs/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));

    await page.goto("/logs");
    const table = page.getByRole("table", { name: "Log results" });
    await page.getByRole("row", { name: "Open log context for unique log column row" }).click();
    const removeServiceColumn = page.getByRole("button", { name: "Remove service.name column" });
    await expect(removeServiceColumn).toBeVisible();
    await removeServiceColumn.click();
    await expect(table.getByRole("columnheader", { name: "service.name" })).toHaveCount(0);
    await expect(table.getByText("log-column-service-536")).toHaveCount(0);
    const addServiceColumn = page.getByRole("button", { name: "Add service.name as a column" });
    await expect(addServiceColumn).toBeVisible();
    await addServiceColumn.click();
    await expect(table.getByRole("columnheader", { name: "service.name" })).toBeVisible();
    await expect(table.getByText("log-column-service-536")).toBeVisible();
  });

  test("trace field action toggles a synchronized table column", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/nlq", (route) =>
      route.fulfill({
        json: {
          type: "frame",
          frame: {
            data: [
              {
                trace_id: "trace-field-column-536",
                root_service: "trace-column-service-536",
                root_operation: "GET /unique-trace-column-536",
                duration_ms: 25,
                status_code: "OK",
                environment: "prod",
                start_time_unix_nano: T_NS,
              },
            ],
          },
        },
      }),
    );
    await page.route("**/v1/traces/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));

    await page.goto("/traces");
    const table = page.getByRole("table", { name: "Trace results" });
    await table.getByRole("row").nth(1).click();
    const removeOperationColumn = page.getByRole("button", { name: "Remove operation column" });
    await expect(removeOperationColumn).toBeVisible();
    await removeOperationColumn.click();
    await expect(table.getByRole("columnheader", { name: "Operation" })).toHaveCount(0);
    await expect(table.getByText("GET /unique-trace-column-536")).toHaveCount(0);
    const addOperationColumn = page.getByRole("button", { name: "Add operation as a column" });
    await expect(addOperationColumn).toBeVisible();
    await addOperationColumn.click();
    await expect(table.getByRole("columnheader", { name: "Operation" })).toBeVisible();
    await expect(table.getByText("GET /unique-trace-column-536")).toBeVisible();
  });
});

// ── Panel overflow regression ────────────────────────────────────────────────

test.describe("panel overflow (regression)", () => {
  test("long unbroken log message wraps instead of overflowing the page horizontally", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockAuth(page);
    const longMessage = "verylongunbrokentokenwithnospacesatallthatcouldcauseoverflow".repeat(5);
    await page.route("**/v1/nlq", (route) =>
      route.fulfill({
        json: {
          type: "frame",
          frame: {
            data: [
              {
                log_id: "log-long-message",
                timestamp_unix_nano: T_NS,
                observed_timestamp_unix_nano: T_NS,
                severity_number: 9,
                body: longMessage,
                service_name: "checkout",
                environment: "prod",
                host_id: "h1",
                trace_id: null,
                span_id: null,
                fingerprint: null,
                attributes: {},
                resource_attributes: {},
              },
            ],
          },
        },
      }),
    );
    await page.route("**/v1/logs/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));
    await page.goto("/logs");
    await page.waitForSelector('[aria-label="Log results"]');
    await page.locator('[aria-label="Log results"] tbody tr').first().click();
    await page.waitForSelector('[aria-label="Selected log context"]');
    // A long, unbroken token must wrap within its column, not force the table
    // (and the context panel beside it) wider than the viewport.
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 20);
    const panelRight = await page.evaluate(() => {
      const aside = document.querySelector('[aria-label="Selected log context"]');
      return aside?.getBoundingClientRect().right ?? 0;
    });
    expect(panelRight).toBeLessThanOrEqual(viewportWidth + 1);
  });

  test("log context panel stays within viewport when tall", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockAuth(page);
    // Mock a log with many resource attributes to produce a tall panel
    const manyAttrs: Record<string, string> = {};
    for (let i = 0; i < 60; i++) manyAttrs[`resource.key.${i}`] = `value-${i}`;
    await page.route("**/v1/nlq", (route) =>
      route.fulfill({
        json: {
          type: "frame",
          frame: {
            data: [
              {
                log_id: "log-overflow",
                timestamp_unix_nano: T_NS,
                observed_timestamp_unix_nano: T_NS,
                severity_number: 9,
                body: "test log",
                service_name: "checkout",
                environment: "prod",
                host_id: "h1",
                trace_id: null,
                span_id: null,
                fingerprint: null,
                attributes: {},
                resource_attributes: manyAttrs,
              },
            ],
          },
        },
      }),
    );
    await page.route("**/v1/logs/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));
    await page.goto("/logs");
    await page.waitForSelector('[aria-label="Log results"]');
    await page.locator('[aria-label="Log results"] tbody tr').first().click();
    await page.waitForSelector('[aria-label="Selected log context"]');
    // The aside must not extend beyond the viewport — scrollHeight of the panel
    // should be <= the viewport height (any overflow must be inside the panel's
    // own scroll, not the page scroll).
    const pageScrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    expect(pageScrollHeight).toBeLessThanOrEqual(viewportHeight + 20); // 20px tolerance
    await page.screenshot({ path: "e2e/screenshots/panel-log-overflow-fixed.png", fullPage: true });
  });

  test("span context panel stays within viewport when tall", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockAuth(page);
    const manyAttrs: Record<string, string> = {};
    for (let i = 0; i < 60; i++) manyAttrs[`span.attr.${i}`] = `value-${i}`;
    const resourceAttrs: Record<string, string> = {};
    for (let i = 0; i < 30; i++) resourceAttrs[`resource.${i}`] = `val-${i}`;

    await page.route(`**/v1/traces/${TRACE_ID}`, (route) =>
      route.fulfill({
        json: {
          trace_id: TRACE_ID,
          spans: [
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              trace_id: TRACE_ID,
              span_id: "span001",
              parent_span_id: null,
              service_name: "checkout",
              operation_name: "GET /order",
              start_time_unix_nano: 1_000_000_000,
              end_time_unix_nano: 6_000_000_000,
              duration_ns: 5_000_000_000,
              status_code: "OK",
              span_kind: "SERVER",
              service_version: "v1.0",
              attributes: manyAttrs,
              resource_attributes: resourceAttrs,
            },
          ],
        },
      }),
    );
    await page.route("**/v1/logs**", (route) => route.fulfill({ json: { logs: [], total: 0, facets: {} } }));

    await page.goto(`/traces/${TRACE_ID}`);
    await page.waitForSelector("text=GET /order");
    await page.locator('[role="button"]', { hasText: /checkout.*GET/ }).click();
    await page.waitForSelector('[aria-label="Selected span context"]');

    const pageScrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    expect(pageScrollHeight).toBeLessThanOrEqual(viewportHeight + 20);
    await page.screenshot({ path: "e2e/screenshots/panel-span-overflow-fixed.png", fullPage: true });
  });
});

// ── Panel screenshots (post-fix baselines) ────────────────────────────────────

test.describe("panel screenshots (post-fix baselines)", () => {
  test("log context panel open — screenshot", async ({ page }) => {
    await mockAuth(page);
    await page.route("**/v1/nlq", (route) =>
      route.fulfill({
        json: {
          type: "frame",
          frame: {
            data: [
              {
                log_id: "log-panel-shot",
                timestamp_unix_nano: T_NS,
                observed_timestamp_unix_nano: T_NS,
                severity_number: 17,
                body: "checkout failed: timeout after 30s connecting to payments",
                service_name: "checkout",
                environment: "prod",
                host_id: "prod-host-1",
                trace_id: "abc123def456",
                span_id: "span001",
                fingerprint: null,
                attributes: { "error.type": "TimeoutError", "http.method": "POST" },
                resource_attributes: {
                  "k8s.pod.name": "checkout-6d8f9-xkpqr",
                  "k8s.namespace.name": "production",
                  "k8s.node.name": "prod-node-1",
                  "service.version": "v1.4.2",
                },
              },
            ],
          },
        },
      }),
    );
    await page.route("**/v1/logs/histogram**", (route) => route.fulfill({ json: { buckets: [] } }));
    await page.goto("/logs");
    await page.waitForSelector('[aria-label="Log results"]');
    await page.locator('[aria-label="Log results"] tbody tr').first().click();
    await page.waitForSelector('[aria-label="Selected log context"]');
    await page.screenshot({ path: "e2e/screenshots/panel-log-open.png", fullPage: true });
  });

  test("span context panel open — screenshot", async ({ page }) => {
    await mockAuth(page);
    await page.route(`**/v1/traces/${TRACE_ID}`, (route) =>
      route.fulfill({
        json: {
          trace_id: TRACE_ID,
          spans: [
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              trace_id: TRACE_ID,
              span_id: "span001",
              parent_span_id: null,
              service_name: "checkout",
              operation_name: "GET /order",
              start_time_unix_nano: 1_000_000_000,
              end_time_unix_nano: 6_000_000_000,
              duration_ns: 5_000_000_000,
              status_code: "ERROR",
              span_kind: "SERVER",
              service_version: "v1.4.2",
              attributes: {
                "http.method": "GET",
                "http.url": "https://api.internal/order/123",
                "http.status_code": 500,
                "error.message": "upstream timeout",
              },
              resource_attributes: {
                "k8s.pod.name": "checkout-6d8f9-xkpqr",
                "k8s.namespace.name": "production",
                "service.version": "v1.4.2",
              },
            },
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              trace_id: TRACE_ID,
              span_id: "span002",
              parent_span_id: "span001",
              service_name: "payments",
              operation_name: "POST /charge",
              start_time_unix_nano: 2_000_000_000,
              end_time_unix_nano: 5_000_000_000,
              duration_ns: 3_000_000_000,
              status_code: "OK",
              span_kind: "CLIENT",
              service_version: null,
              attributes: {},
              resource_attributes: {},
            },
          ],
        },
      }),
    );
    await page.route("**/v1/logs**", (route) => route.fulfill({ json: { logs: [], total: 0, facets: {} } }));
    await page.goto(`/traces/${TRACE_ID}`);
    await page.waitForSelector("text=GET /order");
    await page.locator('[role="button"]', { hasText: /checkout.*GET/ }).click();
    await page.waitForSelector('[aria-label="Selected span context"]');
    await page.screenshot({ path: "e2e/screenshots/panel-span-open.png", fullPage: true });
  });
});

// ── Metrics explorer interactions ─────────────────────────────────────────────

test.describe("metrics explorer interactions", () => {
  test("compares metrics, switches aggregation, toggles details inspector without overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockAuth(page);
    const nowMs = Date.now();
    const makePoints = (base: number) =>
      Array.from({ length: 12 }, (_, k) => ({
        tenant_id: "00000000-0000-0000-0000-000000000001",
        metric_series_id: "s-1",
        metric_name: "http_requests_total",
        service_name: "checkout",
        time_unix_nano: (nowMs - (11 - k) * 300_000) * 1_000_000,
        value_double: base + k * 60,
      }));

    await page.route("**/v1/metrics", (route) =>
      route.fulfill({
        json: {
          metrics: [
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              metric_name: "http_requests_total",
              description: "Total HTTP requests",
              unit: "count",
              metric_type: "counter",
              is_monotonic: true,
              aggregation_temporality: "cumulative",
              service_name: "checkout",
              environment: "prod",
              series_count: 12,
            },
            {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              metric_name: "http_errors_total",
              description: "Total HTTP 5xx errors",
              unit: "count",
              metric_type: "counter",
              is_monotonic: true,
              aggregation_temporality: "cumulative",
              service_name: "checkout",
              environment: "prod",
              series_count: 4,
            },
          ],
        },
      }),
    );
    await page.route("**/v1/metrics/points**", (route) => {
      const url = new URL(route.request().url());
      const name = url.searchParams.get("metric_name");
      return route.fulfill({
        json: { points: makePoints(name === "http_errors_total" ? 20 : 200) },
      });
    });

    await page.goto("/metrics");
    await page.waitForSelector("table[aria-label='Service metrics']");
    await page.waitForSelector('[aria-label^="Graph for"]');

    await page.getByRole("button", { name: "Compare http_errors_total" }).click();
    await expect(page.locator("polyline[data-series-key]")).toHaveCount(2);

    await page.getByLabel("Metric aggregation").selectOption("raw");
    await expect(page.getByLabel("Metric aggregation")).toHaveValue("raw");

    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByLabel("Selected metric details")).toBeVisible();

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);

    await page.getByLabel("Selected metric details").getByRole("button", { name: "Close" }).click();
    await expect(page.getByLabel("Selected metric details")).toBeHidden();
  });
});
