import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type { IncidentItem } from "../../api/incidents";
import type { RuntimeApi } from "../../runtime/types";

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: vi.fn(),
}));

import { useRuntime } from "../../hooks/useRuntime";

function mockIncidents(items: IncidentItem[]) {
  vi.mocked(useRuntime).mockReturnValue({
    incidents: { list: vi.fn(async () => ({ items })), get: vi.fn() },
  } as unknown as RuntimeApi);
}
import { IncidentsPage } from "./IncidentsPage";

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../../lib/timeDisplay", () => ({
  useTimeDisplay: () => ({ format: "iso-local-ms" }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({
      children,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { children?: React.ReactNode }) => (
      <a {...props}>{children}</a>
    ),
  };
});

const sampleIncidents: IncidentItem[] = [
  {
    incident_id: "inc-1",
    title: "Database CPU spike",
    severity: "critical",
    status: "triggered",
    triggered_at: "2026-05-15T10:00:00Z",
    triggered_by_rule_id: "rule-1",
  },
  {
    incident_id: "inc-2",
    title: "API latency high",
    severity: "warning",
    status: "acknowledged",
    triggered_at: "2026-05-15T09:00:00Z",
  },
  {
    incident_id: "inc-3",
    title: "Disk full",
    severity: "critical",
    status: "resolved",
    triggered_at: "2026-05-15T08:00:00Z",
    resolved_at: "2026-05-15T08:30:00Z",
  },
];

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IncidentsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useRuntime).mockReturnValue({
    incidents: { list: vi.fn(async () => ({ items: sampleIncidents })), get: vi.fn() },
  } as unknown as RuntimeApi);
});

test("renders page header with Reliability eyebrow", async () => {
  renderPage();
  await waitFor(() => screen.getByRole("heading", { level: 1, name: "Incidents" }));
  expect(screen.getByText("Reliability")).toBeInTheDocument();
});

test("renders MetricCard summary row with correct counts", async () => {
  renderPage();
  // Wait for the data to load by checking for a metric value or the table content
  await waitFor(() => expect(screen.getByText("Database CPU spike")).toBeInTheDocument());
  expect(screen.getByText("Total")).toBeInTheDocument();
  // Use getAllByText for labels that appear in multiple places (pill + metric)
  const triggeredLabels = screen.getAllByText("Triggered");
  expect(triggeredLabels.length).toBeGreaterThanOrEqual(1);
  const acknowledgedLabels = screen.getAllByText("Acknowledged");
  expect(acknowledgedLabels.length).toBeGreaterThanOrEqual(1);
  const resolvedLabels = screen.getAllByText("Resolved");
  expect(resolvedLabels.length).toBeGreaterThanOrEqual(1);
  expect(screen.getByText("MTTR")).toBeInTheDocument();
  // 3 total, 1 triggered, 1 acknowledged, 1 resolved
  expect(screen.getByRole("region", { name: "Incident summary" })).toBeInTheDocument();
  // Verify numeric values are rendered (Total=3, each status=1, MTTR=30m)
  expect(screen.getByText("3")).toBeInTheDocument();
  expect(screen.getAllByText("1").length).toBeGreaterThanOrEqual(3);
  expect(screen.getByText("30m")).toBeInTheDocument();
});

test("renders filter pills and filters table on click", async () => {
  renderPage();
  await waitFor(() => screen.getByText("Database CPU spike"));

  // All three rows visible initially
  expect(screen.getByText("Database CPU spike")).toBeInTheDocument();
  expect(screen.getByText("API latency high")).toBeInTheDocument();
  expect(screen.getByText("Disk full")).toBeInTheDocument();

  // Click Triggered pill
  fireEvent.click(screen.getByRole("button", { name: /triggered/i }));
  await waitFor(() => expect(screen.queryByText("API latency high")).not.toBeInTheDocument());
  expect(screen.getByText("Database CPU spike")).toBeInTheDocument();
  expect(screen.queryByText("Disk full")).not.toBeInTheDocument();
});

test("renders empty state when no incidents", async () => {
  mockIncidents([]);
  renderPage();
  await waitFor(() => expect(screen.getByText("No incidents found.")).toBeInTheDocument());
});

test("MTTR shows dash when no resolved incidents", async () => {
  const noResolved = sampleIncidents.filter((i) => i.status !== "resolved");
  mockIncidents(noResolved);
  renderPage();
  await waitFor(() => screen.getByText("MTTR"));
  expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(1);
});

test("supports investigating status filter and renders ErrorState on failure", async () => {
  mockIncidents([
    ...sampleIncidents,
    {
      incident_id: "inc-4",
      title: "Redis timeout",
      severity: "warning",
      status: "investigating",
      triggered_at: "2026-05-15T10:05:00Z",
    },
  ]);
  renderPage();
  await waitFor(() => screen.getByText("Redis timeout"));
  fireEvent.click(screen.getByRole("button", { name: /investigating/i }));
  expect(screen.getByText("Redis timeout")).toBeInTheDocument();
  expect(screen.queryByText("Database CPU spike")).not.toBeInTheDocument();

  vi.mocked(useRuntime).mockReturnValue({
    incidents: {
      list: vi.fn(async () => {
        throw new Error("incidents unavailable");
      }),
    },
  } as unknown as RuntimeApi);
  renderPage();
  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load incidents/i);
});
