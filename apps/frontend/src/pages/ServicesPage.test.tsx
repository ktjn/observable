import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test, vi, beforeEach } from "vitest";
import type * as servicesApi from "../api/services";
import ServicesPage from "./ServicesPage";

const listMock = vi.fn();
let mockEnvironment: string | null = null;

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    services: { list: listMock },
  }),
}));

let mockSearch: { focus?: string } = {};

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useSearch: () => mockSearch,
    Link: ({
      children,
      to,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: string; children?: React.ReactNode }) => (
      <a href={to ?? "#"} {...props}>
        {children}
      </a>
    ),
  };
});

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant", environment: mockEnvironment }),
}));

vi.mock("../hooks/useGlobalDateRange", () => ({
  DEFAULT_PRESET: "1h",
  PRESET_OPTIONS: [{ value: "1h", label: "Last 1 hour" }],
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 0,
    toMs: 3_600_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  }),
}));

const sampleSummary: servicesApi.ServiceSummary = {
  service_name: "checkout",
  request_rate: 12.5,
  error_rate: 0.02,
  p95_latency_ms: 245,
  slo_breaching: false,
  active_alert_count: 2,
  latest_deployment: "v2.3.1",
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServicesPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  listMock.mockReset();
  mockEnvironment = null;
  mockSearch = {};
});

test("renders active alert count and latest deploy columns", async () => {
  listMock.mockResolvedValue({ items: [sampleSummary] });

  renderPage();

  await waitFor(() => expect(screen.getByText("checkout")).toBeInTheDocument());
  const row = screen.getByText("checkout").closest("tr");
  expect(row).not.toBeNull();
  expect(row).toHaveTextContent("2");
  expect(row).toHaveTextContent("v2.3.1");
  // Telemetry rows carry no health label (phase 1 C4.3); health lives in the service review.
  for (const label of ["Healthy", "Watch", "Breach"]) expect(row).not.toHaveTextContent(label);
  expect(screen.queryByRole("group", { name: "Filter by health" })).toBeNull();
});

test("propagates global environment and time window to runtime.services.list and surfaces errors", async () => {
  mockEnvironment = "staging";
  listMock.mockRejectedValueOnce(new Error("service query failed"));

  renderPage();

  await waitFor(() =>
    expect(listMock).toHaveBeenCalledWith("test-tenant", {
      environment: "staging",
      from: 0,
      to: 3_600_000,
    }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load services/i);
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

  listMock.mockResolvedValueOnce({
    items: [
      sampleSummary,
      { ...sampleSummary, service_name: "payments", p95_latency_ms: 45, active_alert_count: 0 },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText("payments")).toBeInTheDocument());
  expect(screen.getByRole("link", { name: /Service catalog/i })).toHaveAttribute("href", "/catalog");
});

test("renders customer experience focus banner when ?focus=experience is active", async () => {
  mockSearch = { focus: "experience" };
  listMock.mockResolvedValue({ items: [sampleSummary] });

  renderPage();

  expect(await screen.findByRole("region", { name: "Customer experience focus" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Customer Experience & Service Impact" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Show all services/i })).toHaveAttribute("href", "/services");
});
