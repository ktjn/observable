import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type { AlertRuleDetailResponse } from "../../api/alerts";
import { AlertRuleDetailPage } from "./AlertRuleDetailPage";
import type { RuntimeApi } from "../../runtime/types";

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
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
    useParams: () => ({ ruleId: "rule-1" }),
    Link: ({
      children,
      to,
      params,
      search,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
      search?: Record<string, unknown>;
      children?: import("react").ReactNode;
    }) => {
      let href = to ?? "#";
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
        <a href={href} {...props}>
          {children}
        </a>
      );
    },
  };
});

import { useRuntime } from "../../hooks/useRuntime";

const sampleRule: AlertRuleDetailResponse = {
  rule_id: "rule-1",
  name: "High CPU Alert",
  severity: "critical",
  alert_type: "threshold",
  condition: { metric_name: "cpu_usage", operator: "gt", threshold: 90 },
  silenced: false,
  firing: true,
  firings: [
    {
      firing_id: "f-1",
      state: "active",
      value: 95.3,
      occurred_at: "2026-05-18T10:00:05Z",
    },
    {
      firing_id: "f-2",
      state: "resolved",
      value: 91.0,
      occurred_at: "2026-05-18T09:00:00Z",
      resolved_at: "2026-05-18T09:30:00Z",
    },
  ],
  runbook_url: null,
};

const silenceMock = vi.fn(async () => {});

function mockRule(rule: AlertRuleDetailResponse) {
  vi.mocked(useRuntime).mockReturnValue({
    alerts: {
      get: vi.fn(async () => rule),
      setRunbook: vi.fn(async () => {}),
      silence: silenceMock,
    },
  } as unknown as RuntimeApi);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AlertRuleDetailPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

test("renders rule name and severity", async () => {
  mockRule(sampleRule);
  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "High CPU Alert" }));
  expect(screen.getByText("critical")).toBeInTheDocument();
  expect(screen.getByText("threshold")).toBeInTheDocument();
});

test("renders condition summary for threshold rule", async () => {
  mockRule(sampleRule);
  renderPage();
  await waitFor(() => screen.getByText("cpu_usage > 90"));
});

test("renders firings table with correct row count", async () => {
  mockRule(sampleRule);
  renderPage();
  await waitFor(() => screen.getByRole("table", { name: "Firing history" }));
  // 1 header row + 2 data rows
  expect(screen.getAllByRole("row")).toHaveLength(3);
});

test("renders empty state when no firings", async () => {
  mockRule({ ...sampleRule, firings: [] });
  renderPage();
  await waitFor(() => screen.getByText("No firings recorded."));
});

test("renders runbook URL as a link when present", async () => {
  mockRule({
    ...sampleRule,
    runbook_url: "https://runbooks.example.com/high-cpu",
  });
  renderPage();
  await waitFor(() => screen.getByRole("link", { name: "https://runbooks.example.com/high-cpu" }));
  expect(screen.getByRole("link", { name: "https://runbooks.example.com/high-cpu" })).toHaveAttribute(
    "href",
    "https://runbooks.example.com/high-cpu",
  );
});

test("shows a Silence action for an active rule and calls silence on click", async () => {
  mockRule(sampleRule);
  renderPage();

  const button = await screen.findByRole("button", { name: "Silence" });
  fireEvent.click(button);

  await waitFor(() => expect(silenceMock).toHaveBeenCalledWith("test-tenant", "rule-1", true));
});

test("shows an Unsilence action for an already-silenced rule", async () => {
  mockRule({ ...sampleRule, silenced: true });
  renderPage();

  const button = await screen.findByRole("button", { name: "Unsilence" });
  fireEvent.click(button);

  await waitFor(() => expect(silenceMock).toHaveBeenCalledWith("test-tenant", "rule-1", false));
});

test("renders dash when runbook URL is null", async () => {
  mockRule({
    ...sampleRule,
    runbook_url: null,
  });
  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "High CPU Alert" }));
  expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(1);
});

test("uses firings[0].occurred_at for scoped target window and formats deadman condition", async () => {
  mockRule({
    ...sampleRule,
    alert_type: "deadman",
    condition: { service_name: "checkout", window_secs: 300 },
  });
  renderPage();
  await waitFor(() => screen.getByText(/No data for 300s from checkout/));
  const scopedLink = screen.getByTestId("alert-scoped-target-link");
  const expectedToMs = Date.parse("2026-05-18T10:00:05Z");
  expect(scopedLink.getAttribute("href")).toContain(`to=${expectedToMs}`);
});

test("renders ErrorState with Retry when rule fetch fails", async () => {
  vi.mocked(useRuntime).mockReturnValue({
    alerts: {
      get: vi.fn(async () => {
        throw new Error("rule fetch failed");
      }),
      setRunbook: vi.fn(),
      silence: vi.fn(),
    },
  } as unknown as RuntimeApi);
  renderPage();
  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load alert rule/i);
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});

test("renders Back to alerts link, firing trend chart, small-rate precision, and owner metadata", async () => {
  mockRule({
    ...sampleRule,
    owner_kind: "team",
    owner_id: "checkout-oncall",
    firings: [
      {
        firing_id: "f-small",
        state: "active",
        value: 0.0042,
        occurred_at: "2026-05-18T10:00:05Z",
      },
      ...sampleRule.firings,
    ],
  });
  renderPage();

  await waitFor(() => screen.getByRole("heading", { level: 1, name: "High CPU Alert" }));
  expect(screen.getByRole("link", { name: /Back to alerts/i })).toHaveAttribute("href", "/alerts");
  expect(screen.getByText("0.0042")).toBeInTheDocument();
  expect(screen.getByText(/checkout-oncall/)).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Firing trend chart" })).toBeInTheDocument();
});

test("handles warn severity, renders service/channels/auto-trigger/pivots, chart axis & legend, and validates runbook URL", async () => {
  mockRule({
    ...sampleRule,
    severity: "warn",
    service_name: "checkout",
    notification_channels: ["PagerDuty", "Slack #ops"],
    auto_trigger_incident: true,
  } as AlertRuleDetailResponse);

  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "High CPU Alert" }));

  // Service link & metadata
  expect(screen.getByRole("link", { name: "checkout" })).toHaveAttribute("href", "/services/checkout");
  expect(screen.getByText("PagerDuty, Slack #ops")).toBeInTheDocument();
  expect(screen.getByText("Enabled")).toBeInTheDocument();

  // Cross-signal quick links
  expect(screen.getByRole("link", { name: /View metric/i })).toHaveAttribute(
    "href",
    expect.stringContaining("/metrics?"),
  );
  expect(screen.getByRole("link", { name: /View logs/i })).toHaveAttribute(
    "href",
    expect.stringContaining("/logs?"),
  );
  expect(screen.getByRole("link", { name: /View traces/i })).toHaveAttribute(
    "href",
    expect.stringContaining("/traces?"),
  );

  // Firing trend chart legend & axis labels
  expect(screen.getByText("Threshold")).toBeInTheDocument();
  expect(screen.getByText("Active")).toBeInTheDocument();
  expect(screen.getByText("Resolved")).toBeInTheDocument();

  // Runbook validation rejects javascript: URL
  fireEvent.click(screen.getByRole("button", { name: "Edit runbook URL" }));
  const input = screen.getByLabelText("Runbook URL");
  fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/valid http\(s\) URL/i);

  // Escape cancels runbook editing
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByLabelText("Runbook URL")).not.toBeInTheDocument();
});
