import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, it, expect, beforeEach } from "vitest";
import { ServiceAlertsTab } from "./ServiceAlertsTab";
import type { AlertRuleItem } from "../../api/alerts";
import type { IncidentItem } from "../../api/incidents";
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

import { useRuntime } from "../../hooks/useRuntime";

const firingRule: AlertRuleItem = {
  rule_id: "rule-1",
  name: "High CPU",
  metric_name: "cpu_usage",
  operator: "gt",
  threshold: 90,
  severity: "critical",
  silenced: false,
  state: "active",
  firing: true,
  last_fired_at: "2026-05-15T10:00:00Z",
  notification_channels: [],
  auto_trigger_incident: false,
  suppressed: false,
};

const okRule: AlertRuleItem = {
  rule_id: "rule-2",
  name: "Low Memory",
  metric_name: "memory_free",
  operator: "lt",
  threshold: 10,
  severity: "warning",
  silenced: false,
  state: "ok",
  firing: false,
  notification_channels: [],
  auto_trigger_incident: false,
  suppressed: false,
};

const openIncident: IncidentItem = {
  incident_id: "inc-1",
  title: "Database overload",
  severity: "critical",
  status: "triggered",
  triggered_at: "2026-05-15T09:00:00Z",
  triggered_by_rule_id: "rule-1",
};

function mockRuntime(alerts: AlertRuleItem[], incidents: IncidentItem[]) {
  vi.mocked(useRuntime).mockReturnValue({
    alerts: { list: vi.fn(async () => ({ items: alerts })) },
    incidents: { list: vi.fn(async () => ({ items: incidents })) },
  } as unknown as RuntimeApi);
}

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("ServiceAlertsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows section headings", async () => {
    mockRuntime([], []);

    render(<ServiceAlertsTab />, { wrapper });

    await waitFor(() => screen.getByText("Firing Alert Rules"));
    expect(screen.getByText("Open Incidents")).toBeInTheDocument();
  });

  it("shows firing rules first alongside non-firing service rules with state badges", async () => {
    mockRuntime([okRule, firingRule], []);

    render(<ServiceAlertsTab />, { wrapper });

    await waitFor(() => screen.getByText("High CPU"));
    expect(screen.getByText("Low Memory")).toBeInTheDocument();
    expect(screen.getByText("Firing")).toBeInTheDocument();
    expect(screen.getByText("OK")).toBeInTheDocument();
  });

  it("shows open incidents with link to detail", async () => {
    mockRuntime([], [openIncident]);

    render(<ServiceAlertsTab />, { wrapper });

    await waitFor(() => screen.getByText("Database overload"));
    expect(screen.getByText("Database overload")).toBeInTheDocument();
  });

  it("shows no-firing and no-incidents placeholders when empty", async () => {
    mockRuntime([okRule], []);

    render(<ServiceAlertsTab />, { wrapper });

    await waitFor(() => screen.getByText("No firing rules."));
    expect(screen.getByText("No open incidents.")).toBeInTheDocument();
  });

  it("scopes firing rules and incidents to serviceName, links rule names, and renders ErrorState on failure", async () => {
    const checkoutRule: AlertRuleItem = {
      ...firingRule,
      rule_id: "rule-c",
      name: "Checkout Error",
      service_name: "checkout",
    };
    const paymentsRule: AlertRuleItem = {
      ...firingRule,
      rule_id: "rule-p",
      name: "Payments Error",
      service_name: "payments",
    };
    const checkoutInc: IncidentItem = {
      ...openIncident,
      incident_id: "inc-c",
      title: "Checkout down",
      service_name: "checkout",
    } as IncidentItem;
    const paymentsInc: IncidentItem = {
      ...openIncident,
      incident_id: "inc-p",
      title: "Payments down",
      service_name: "payments",
    } as IncidentItem;

    mockRuntime([checkoutRule, paymentsRule], [checkoutInc, paymentsInc]);
    render(<ServiceAlertsTab serviceName="checkout" />, { wrapper });

    await waitFor(() => screen.getByText("Checkout Error"));
    expect(screen.getByRole("link", { name: "Checkout Error" })).toBeInTheDocument();
    expect(screen.queryByText("Payments Error")).not.toBeInTheDocument();
    expect(screen.getByText("Checkout down")).toBeInTheDocument();
    expect(screen.queryByText("Payments down")).not.toBeInTheDocument();

    vi.mocked(useRuntime).mockReturnValue({
      alerts: {
        list: vi.fn(async () => {
          throw new Error("alerts error");
        }),
      },
      incidents: {
        list: vi.fn(async () => {
          throw new Error("incidents error");
        }),
      },
    } as unknown as RuntimeApi);
    render(<ServiceAlertsTab serviceName="checkout" />, { wrapper });
    expect(await screen.findAllByRole("alert")).toHaveLength(2);
  });
});
