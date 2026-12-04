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
  await waitFor(() =>
    screen.getByRole("link", { name: "https://runbooks.example.com/high-cpu" }),
  );
  expect(
    screen.getByRole("link", { name: "https://runbooks.example.com/high-cpu" }),
  ).toHaveAttribute("href", "https://runbooks.example.com/high-cpu");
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
  await waitFor(() =>
    screen.getByRole("heading", { level: 1, name: "High CPU Alert" }),
  );
  expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(1);
});
