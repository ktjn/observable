import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type { AlertRuleItem, AlertRuleListResponse } from "../../api/alerts";
import { AlertsPage } from "./AlertsPage";
import type { RuntimeApi } from "../../runtime/types";

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: vi.fn(),
}));

const { mockUseSearch } = vi.hoisted(() => ({
  mockUseSearch: vi.fn((): Record<string, unknown> => ({})),
}));

vi.mock("@tanstack/react-router", () => ({
  useSearch: mockUseSearch,
  useNavigate: () => vi.fn(),
  Link: ({
    to,
    params,
    search,
    children,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    children?: ReactNode;
    [k: string]: unknown;
  }) => {
    let href = to;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        href = href.replace(`$${k}`, encodeURIComponent(v));
      }
    }
    if (search && Object.keys(search).length > 0) {
      const qs = new URLSearchParams(
        Object.entries(search)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      ).toString();
      if (qs) href = `${href}?${qs}`;
    }
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  },
}));

import { useRuntime } from "../../hooks/useRuntime";

const createMock = vi.fn<(req: unknown) => Promise<{ rule_id: string }>>();

function mockRuntime(rules: AlertRuleItem[]) {
  vi.mocked(useRuntime).mockReturnValue({
    alerts: {
      list: vi.fn(async (): Promise<AlertRuleListResponse> => ({ items: rules })),
      create: createMock,
    },
    slos: {
      list: vi.fn(async () => ({ items: [] })),
      create: vi.fn(),
    },
    notificationChannels: {
      list: vi.fn(async () => []),
      create: vi.fn(),
      delete: vi.fn(),
    },
  } as unknown as RuntimeApi);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AlertsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSearch.mockReturnValue({});
});

test("renders a no_data rule with a deadman condition label", async () => {
  mockRuntime([
    {
      rule_id: "rule-1",
      name: "Checkout silent",
      metric_name: "checkout",
      operator: "no_data" as AlertRuleItem["operator"],
      threshold: 300,
      severity: "warning",
      silenced: false,
      state: "ok",
      firing: false,
      last_fired_at: undefined,
      notification_channels: [],
      auto_trigger_incident: true,
      suppressed: false,
    },
  ]);

  renderPage();

  await waitFor(() => expect(screen.getByText("No data for 300s from checkout")).toBeInTheDocument());
});

test("rule name links to the rule detail page", async () => {
  mockRuntime([
    {
      rule_id: "rule-1",
      name: "Checkout silent",
      metric_name: "checkout",
      operator: "no_data" as AlertRuleItem["operator"],
      threshold: 300,
      severity: "warning",
      silenced: false,
      state: "ok",
      firing: false,
      last_fired_at: undefined,
      notification_channels: [],
      auto_trigger_incident: true,
      suppressed: false,
    },
  ]);

  renderPage();

  const link = await screen.findByRole("link", { name: "Checkout silent" });
  expect(link).toHaveAttribute("href", "/alerts/rule-1");
});

test("submitting the No data form sends a deadman create request", async () => {
  mockRuntime([]);
  createMock.mockResolvedValue({ rule_id: "rule-2" });

  renderPage();

  await waitFor(() => screen.getByRole("button", { name: "New Rule" }));
  fireEvent.click(screen.getByRole("button", { name: "New Rule" }));

  fireEvent.change(screen.getByLabelText("Alert type"), { target: { value: "deadman" } });
  fireEvent.change(screen.getByLabelText("Rule name"), {
    target: { value: "Checkout silent" },
  });
  fireEvent.change(screen.getByLabelText(/service name/i), {
    target: { value: "checkout" },
  });
  fireEvent.change(screen.getByLabelText("Window (seconds)"), {
    target: { value: "300" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

  await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
  expect(createMock).toHaveBeenCalledWith(
    "test-tenant",
    expect.objectContaining({
      name: "Checkout silent",
      alert_type: "deadman",
      service_name: "checkout",
      window_secs: 300,
    }),
  );
});

test("No data form with blank service name succeeds and passes empty string to the create op", async () => {
  mockRuntime([]);
  createMock.mockResolvedValue({ rule_id: "rule-blank-svc" });

  renderPage();

  await waitFor(() => screen.getByRole("button", { name: "New Rule" }));
  fireEvent.click(screen.getByRole("button", { name: "New Rule" }));
  fireEvent.change(screen.getByLabelText("Alert type"), { target: { value: "deadman" } });
  fireEvent.change(screen.getByLabelText("Rule name"), {
    target: { value: "Checkout silent" },
  });
  fireEvent.change(screen.getByLabelText("Window (seconds)"), {
    target: { value: "300" },
  });
  // Service name intentionally left blank — it is now optional.

  fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

  await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
  expect(createMock).toHaveBeenCalledWith(
    "test-tenant",
    expect.objectContaining({
      name: "Checkout silent",
      alert_type: "deadman",
      service_name: "",
      window_secs: 300,
    }),
  );
});

test("submitting the Change detection form sends a change_detection create request", async () => {
  mockRuntime([]);
  createMock.mockResolvedValue({ rule_id: "rule-3" });

  renderPage();

  await waitFor(() => screen.getByRole("button", { name: "New Rule" }));
  fireEvent.click(screen.getByRole("button", { name: "New Rule" }));

  fireEvent.change(screen.getByLabelText("Alert type"), {
    target: { value: "change_detection" },
  });
  fireEvent.change(screen.getByLabelText("Rule name"), {
    target: { value: "Error rate shift" },
  });
  fireEvent.change(screen.getByLabelText("Metric name"), {
    target: { value: "error_rate" },
  });
  fireEvent.change(screen.getByLabelText("Window (seconds)"), {
    target: { value: "600" },
  });
  fireEvent.change(screen.getByLabelText("Baseline offset (seconds)"), {
    target: { value: "3600" },
  });
  fireEvent.change(screen.getByLabelText("Threshold (%)"), {
    target: { value: "25" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

  await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
  expect(createMock).toHaveBeenCalledWith(
    "test-tenant",
    expect.objectContaining({
      name: "Error rate shift",
      metric_name: "error_rate",
      alert_type: "change_detection",
      window_secs: 600,
      baseline_offset_secs: 3600,
      threshold_percent: 25,
    }),
  );
});

test("Change detection form rejects a blank metric name", async () => {
  mockRuntime([]);

  renderPage();

  await waitFor(() => screen.getByRole("button", { name: "New Rule" }));
  fireEvent.click(screen.getByRole("button", { name: "New Rule" }));
  fireEvent.change(screen.getByLabelText("Alert type"), {
    target: { value: "change_detection" },
  });
  fireEvent.change(screen.getByLabelText("Rule name"), {
    target: { value: "Error rate shift" },
  });
  fireEvent.change(screen.getByLabelText("Window (seconds)"), {
    target: { value: "600" },
  });
  fireEvent.change(screen.getByLabelText("Baseline offset (seconds)"), {
    target: { value: "3600" },
  });
  fireEvent.change(screen.getByLabelText("Threshold (%)"), {
    target: { value: "25" },
  });

  // The Metric name field carries an HTML `required` attribute, so a plain
  // click on the submit button is intercepted by jsdom's native constraint
  // validation before React's onSubmit handler ever runs. Dispatching the
  // submit event directly exercises the form's own validation logic
  // (handleCreateSubmit's "Metric name is required" check) instead.
  const form = screen.getByRole("form", { name: "Create alert rule" });
  fireEvent.submit(form);

  await waitFor(() => expect(screen.getByText("Metric name is required")).toBeInTheDocument());
  expect(createMock).not.toHaveBeenCalled();
});

test("shows Suppressed badge for suppressed rules", async () => {
  mockRuntime([
    {
      rule_id: "rule-1",
      name: "CPU warning",
      metric_name: "cpu",
      operator: "gt" as const,
      threshold: 80,
      severity: "warning",
      silenced: false,
      state: "suppressed" as const,
      firing: false,
      last_fired_at: undefined,
      notification_channels: [],
      auto_trigger_incident: false,
      service_name: "payments",
      suppressed: true,
    },
  ]);

  renderPage();

  await waitFor(() => expect(screen.getByText("CPU warning")).toBeInTheDocument());
  expect(screen.getAllByText("Suppressed").length).toBeGreaterThan(0);
});

test("threshold rule create sends service_name and form title updates with alert type", async () => {
  mockRuntime([]);
  createMock.mockResolvedValue({ rule_id: "rule-4" });

  renderPage();
  await waitFor(() => screen.getByRole("button", { name: "New Rule" }));
  fireEvent.click(screen.getByRole("button", { name: "New Rule" }));

  expect(screen.getByRole("heading", { name: "Create Threshold Rule" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Alert type"), { target: { value: "deadman" } });
  expect(screen.getByRole("heading", { name: "Create No-Data Rule" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Alert type"), { target: { value: "threshold" } });

  fireEvent.change(screen.getByLabelText("Rule name"), { target: { value: "High Latency" } });
  fireEvent.change(screen.getByLabelText(/service name/i), { target: { value: "payments" } });
  fireEvent.change(screen.getByLabelText("Metric name"), { target: { value: "p95_ms" } });
  fireEvent.change(screen.getByLabelText("Threshold value"), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

  await waitFor(() =>
    expect(createMock).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        alert_type: "threshold",
        service_name: "payments",
      }),
    ),
  );
});

test("renders ErrorState when alert rules query fails", async () => {
  vi.mocked(useRuntime).mockReturnValue({
    alerts: {
      list: vi.fn(async () => {
        throw new Error("rules failed");
      }),
    },
    slos: { list: vi.fn(async () => ({ items: [] })) },
    notificationChannels: { list: vi.fn(async () => []) },
  } as unknown as RuntimeApi);

  renderPage();
  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load alert rules/i);
});

test("SloHealthCard does not plot targetPct as attainment on unassessed SLOs", async () => {
  vi.mocked(useRuntime).mockReturnValue({
    alerts: { list: vi.fn(async () => ({ items: [] })) },
    slos: {
      list: vi.fn(async () => ({
        items: [
          {
            slo_id: "slo-1",
            service_name: "checkout",
            environment: "prod",
            sli_type: "availability",
            target: 0.995,
            window_days: 30,
            burn_rate_fast_threshold: 14.4,
            burn_rate_slow_threshold: 1,
            description: "Checkout Availability",
            firing: false,
            created_at: "2026-05-20T00:00:00Z",
            updated_at: "2026-05-20T00:00:00Z",
          },
        ],
      })),
    },
    notificationChannels: { list: vi.fn(async () => []) },
  } as unknown as RuntimeApi);

  renderPage();
  fireEvent.click(await screen.findByRole("tab", { name: "SLOs" }));
  const bar = await screen.findByRole("progressbar");
  expect(bar).toHaveAttribute("aria-valuenow", "0");
});

test("supports alert rule search, clone, and configurable SLO window and burn thresholds", async () => {
  const createSloMock = vi.fn(async () => ({ slo_id: "slo-new" }));
  vi.mocked(useRuntime).mockReturnValue({
    alerts: {
      list: vi.fn(
        async (): Promise<AlertRuleListResponse> => ({
          items: [
            {
              rule_id: "rule-1",
              name: "High Latency",
              metric_name: "p95_ms",
              operator: "gt",
              threshold: 250,
              severity: "critical",
              silenced: false,
              state: "active",
              firing: true,
              notification_channels: [],
              auto_trigger_incident: true,
              suppressed: false,
            },
            {
              rule_id: "rule-2",
              name: "CPU Warning",
              metric_name: "cpu_pct",
              operator: "gt",
              threshold: 80,
              severity: "warning",
              silenced: false,
              state: "ok",
              firing: false,
              notification_channels: [],
              auto_trigger_incident: false,
              suppressed: false,
            },
          ],
        }),
      ),
      create: createMock,
    },
    slos: { list: vi.fn(async () => ({ items: [] })), create: createSloMock },
    notificationChannels: { list: vi.fn(async () => []) },
  } as unknown as RuntimeApi);

  renderPage();
  await screen.findByText("High Latency");

  fireEvent.change(screen.getByLabelText("Search alert rules"), { target: { value: "Latency" } });
  expect(screen.queryByText("CPU Warning")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clone High Latency" }));
  expect(screen.getByLabelText("Rule name")).toHaveValue("High Latency (copy)");

  fireEvent.click(screen.getByRole("tab", { name: "SLOs" }));
  fireEvent.click(await screen.findByRole("button", { name: "New SLO" }));
  fireEvent.change(screen.getByLabelText("SLO service"), { target: { value: "checkout" } });
  fireEvent.change(screen.getByLabelText("SLO environment"), { target: { value: "prod" } });
  fireEvent.change(screen.getByLabelText("Window (days)"), { target: { value: "14" } });
  fireEvent.change(screen.getByLabelText("Fast burn"), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText("Slow burn"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Create SLO" }));

  await waitFor(() =>
    expect(createSloMock).toHaveBeenCalledWith(
      "test-tenant",
      expect.objectContaining({
        window_days: 14,
        burn_rate_fast_threshold: 10,
        burn_rate_slow_threshold: 2,
      }),
    ),
  );
});

test("renders readable condition and preserves change_detection fields when cloning", async () => {
  mockRuntime([
    {
      rule_id: "rule-cd-1",
      name: "Latency Shift",
      metric_name: "p95_ms",
      operator: "" as AlertRuleListResponse["items"][number]["operator"],
      threshold: 0,
      severity: "warning",
      silenced: false,
      state: "ok",
      firing: false,
      notification_channels: [],
      auto_trigger_incident: false,
      suppressed: false,
      alert_type: "change_detection",
      window_secs: 600,
      baseline_offset_secs: 7200,
      threshold_percent: 30,
      runbook_url: "https://runbooks.example.com/cd",
    } as AlertRuleListResponse["items"][number],
  ]);

  renderPage();
  await screen.findByText("Latency Shift");
  const cdRow = screen.getByRole("row", { name: /Latency Shift/ });
  expect(within(cdRow).queryByText(/^0$/)).not.toBeInTheDocument();
  expect(within(cdRow).getByText(/Change detection|30%/i)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clone Latency Shift" }));
  expect(screen.getByLabelText("Alert type")).toHaveValue("change_detection");
  expect(screen.getByLabelText("Window (seconds)")).toHaveValue(600);
  expect(screen.getByLabelText("Baseline offset (seconds)")).toHaveValue(7200);
  expect(screen.getByLabelText("Threshold (%)")).toHaveValue(30);
  expect(screen.getByLabelText(/Runbook URL/i)).toHaveValue("https://runbooks.example.com/cd");
});

test("syncs URL search params, matches service_name in search with Clear filters, links service on rules/SLOs, and filters SLOs", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(useRuntime).mockReturnValue({
    alerts: {
      list: vi.fn(
        async (): Promise<AlertRuleListResponse> => ({
          items: [
            {
              rule_id: "rule-svc-1",
              name: "Queue Depth",
              metric_name: "queue_depth",
              operator: "gt",
              threshold: 100,
              severity: "warning",
              silenced: false,
              state: "active",
              firing: true,
              notification_channels: [],
              auto_trigger_incident: false,
              suppressed: false,
              service_name: "orders-worker",
            },
            {
              rule_id: "rule-svc-2",
              name: "Cache Misses",
              metric_name: "cache_miss_ratio",
              operator: "gt",
              threshold: 0.2,
              severity: "info",
              silenced: false,
              state: "ok",
              firing: false,
              notification_channels: [],
              auto_trigger_incident: false,
              suppressed: false,
              service_name: "catalog",
            },
          ],
        }),
      ),
      create: createMock,
    },
    slos: {
      list: vi.fn(async () => ({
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
            description: "Checkout Availability",
            firing: true,
            created_at: "2026-05-20T00:00:00Z",
            updated_at: "2026-05-20T00:00:00Z",
          },
          {
            slo_id: "slo-2",
            service_name: "search",
            environment: "prod",
            sli_type: "availability",
            target: 0.995,
            window_days: 30,
            burn_rate_fast_threshold: 14.4,
            burn_rate_slow_threshold: 1.0,
            description: "Search Availability",
            firing: false,
            created_at: "2026-05-20T00:00:00Z",
            updated_at: "2026-05-20T00:00:00Z",
          },
        ],
      })),
    },
    notificationChannels: { list: vi.fn(async () => []) },
  } as unknown as RuntimeApi);

  const view = render(
    <QueryClientProvider client={client}>
      <AlertsPage />
    </QueryClientProvider>,
  );
  await screen.findByText("Queue Depth");
  expect(screen.getByTestId("data-freshness")).toBeInTheDocument();

  const ordersLink = screen.getByRole("link", { name: "orders-worker" });
  expect(ordersLink).toHaveAttribute("href", "/services/orders-worker");

  // Service name search & Clear filters
  fireEvent.change(screen.getByLabelText("Search alert rules"), { target: { value: "orders-worker" } });
  expect(screen.getByText("Queue Depth")).toBeInTheDocument();
  expect(screen.queryByText("Cache Misses")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByText("Cache Misses")).toBeInTheDocument();

  // URL search param sync updates active tab while mounted
  mockUseSearch.mockReturnValue({ tab: "slos" });
  view.rerender(
    <QueryClientProvider client={client}>
      <AlertsPage />
    </QueryClientProvider>,
  );

  expect(await screen.findByText("Checkout Availability")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "checkout" })).toHaveAttribute("href", "/services/checkout");
  expect(screen.getAllByRole("link", { name: /Reliability/i })[0]).toHaveAttribute(
    "href",
    "/services/checkout/reliability",
  );

  fireEvent.change(screen.getByLabelText("Search SLOs"), { target: { value: "Search" } });
  expect(screen.queryByText("Checkout Availability")).not.toBeInTheDocument();
  expect(screen.getByText("Search Availability")).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Search SLOs"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Filter SLOs"), { target: { value: "burning" } });
  expect(screen.getByText("Checkout Availability")).toBeInTheDocument();
  expect(screen.queryByText("Search Availability")).not.toBeInTheDocument();
});
