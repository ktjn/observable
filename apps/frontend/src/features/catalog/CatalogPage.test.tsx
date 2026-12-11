import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TimeDisplayProvider } from "../../lib/timeDisplay";
import type { CatalogRuntime } from "../../runtime/catalogContract";
import CatalogPage from "./CatalogPage";
import { CatalogServicePage } from "./CatalogRecords";

let mockSearch: Record<string, unknown> = {};
const mockNavigate = vi.fn();

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    getRouteApi: (routePath: string) => ({
      useSearch: () => mockSearch,
      useParams: () => (routePath.includes("services") ? { serviceId: "svc-1" } : { providerId: "prov-1" }),
    }),
    useNavigate: () => mockNavigate,
    Link: ({
      children,
      to,
      params,
      search,
      ...props
    }: AnchorHTMLAttributes<HTMLAnchorElement> & {
      to?: string;
      params?: Record<string, string>;
      search?: Record<string, unknown>;
      children?: ReactNode;
    }) => {
      let resolved = to ?? "#";
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          resolved = resolved.replace(`$${k}`, encodeURIComponent(v));
        }
      }
      if (search && typeof search === "object") {
        const qs = new URLSearchParams(
          Object.entries(search)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)]),
        ).toString();
        if (qs) resolved = `${resolved}?${qs}`;
      }
      return (
        <a href={resolved} {...props}>
          {children}
        </a>
      );
    },
  };
});

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "t-1", tenantName: "observable" }),
}));

vi.mock("../../hooks/useAuth", () => ({
  useAuth: () => ({ data: { user_id: "u-1", email: "alice@example.com" } }),
}));

vi.mock("../../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 1_700_000_000_000,
    toMs: 1_700_003_600_000,
  }),
}));

vi.mock("../../hooks/useReadonlyViewSubscription", () => ({
  useReadonlyViewSubscription: () => ({ status: "connected", lastUpdatedAt: null }),
}));

const getDependencyExposureMock = vi.fn();
vi.mock("../../api/impact", () => ({
  getDependencyExposure: (...args: unknown[]) => getDependencyExposureMock(...args),
}));

const catalogMock: Partial<CatalogRuntime> = {
  services: vi.fn(),
  service: vi.fn(),
  coverage: vi.fn(),
  assessment: vi.fn(),
  gaps: vi.fn(),
  providers: vi.fn(),
  provider: vi.fn(),
  providerGaps: vi.fn(),
  ownerlessAssets: vi.fn(),
  unregisteredObserved: vi.fn(),
  createService: vi.fn(),
  putBindings: vi.fn(),
  confirmDependency: vi.fn(),
  withdrawDependency: vi.fn(),
  review: vi.fn(),
  reviews: vi.fn(),
  overview: vi.fn(),
};

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    catalog: catalogMock,
  }),
}));

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <TimeDisplayProvider>{ui}</TimeDisplayProvider>
    </QueryClientProvider>
  );
}

describe("Catalog Phase 2 upgrades", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch = {};
    getDependencyExposureMock.mockResolvedValue({
      dependency: "",
      confirmed_count: 0,
      unconfirmed_count: 0,
      immediate_exposure: [],
    });
    vi.mocked(catalogMock.services ?? vi.fn()).mockResolvedValue({
      items: [
        {
          id: "svc-1",
          business_name: "Checkout API",
          operational_name: "checkout-svc",
          domain: "Commerce",
          criticality: "critical",
          lifecycle: "active",
          accountable: true,
        },
      ],
      total: 1,
    });
  });

  test("ServiceList links operational_name to /services/$serviceId and offers Export CSV", async () => {
    render(wrap(<CatalogPage />));

    const telemetryLink = await screen.findByRole("link", { name: "checkout-svc" });
    expect(telemetryLink).toHaveAttribute("href", "/services/checkout-svc");
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeInTheDocument();
  });

  test("Gaps and OwnerlessAssets resolve service UUIDs to service business names", async () => {
    mockSearch = { view: "gaps" };
    vi.mocked(catalogMock.gaps ?? vi.fn()).mockResolvedValue({
      items: [
        {
          id: "gap-1",
          service_id: "svc-1",
          journey_id: null,
          item: "latency_objective",
          state: "open",
          remediation_owner_id: null,
          due_date: null,
          review_date: null,
          acceptance_rationale: null,
        },
      ],
      total: 1,
    });

    const first = render(wrap(<CatalogPage />));
    expect(await screen.findByRole("link", { name: "Checkout API" })).toHaveAttribute(
      "href",
      "/catalog/services/svc-1",
    );
    first.unmount();

    mockSearch = { view: "assets" };
    vi.mocked(catalogMock.ownerlessAssets ?? vi.fn()).mockResolvedValue({
      items: [
        {
          kind: "endpoint",
          external_id: "/checkout",
          owning_component: "checkout",
          service_id: "svc-1",
          name: "POST /checkout",
          owner_state: "none",
        },
      ],
      total: 1,
    });

    render(wrap(<CatalogPage />));
    expect(await screen.findByRole("link", { name: "Checkout API" })).toHaveAttribute(
      "href",
      "/catalog/services/svc-1",
    );
  });

  test("ServiceOverview renders pagination controls and Inspection telemetry link", async () => {
    mockSearch = { view: "overview", selected: "svc-1" };
    vi.mocked(catalogMock.overview ?? vi.fn()).mockResolvedValue({
      scope: { environment_class: "production", context: "business_critical" },
      period: { as_of: "2026-12-06T12:00:00Z", freshness_seconds: 15 },
      confidence: {
        confidence: "full",
        affected: [],
        functions: [],
        checked_at: "2026-12-06T12:00:00Z",
      },
      items: [
        {
          service: {
            id: "svc-1",
            business_name: "Checkout API",
            operational_name: "checkout-svc",
            criticality: "critical",
            lifecycle: "active",
            accountable: true,
          },
          live: true,
          state: "normal",
          freshness: {
            status: "current",
            last_evidence_at: "2026-12-06T11:59:00Z",
            age_seconds: 60,
            bound_seconds: 300,
          },
          issues: { status: "current", open: 0 },
          fit_for_decision: true,
          unfit_reasons: [],
        },
      ],
      total: 80,
    });

    render(wrap(<CatalogPage />));

    const pager = await screen.findByRole("navigation", { name: "Service overview pages" });
    expect(pager).toHaveTextContent("1–50 of 80");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(mockNavigate).toHaveBeenCalled();

    const inspectionHeading = screen.getByRole("heading", { name: "Inspection" });
    expect(inspectionHeading).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "checkout-svc" })).toHaveAttribute(
      "href",
      "/services/checkout-svc",
    );
  });

  test("CatalogResult keeps table visible during background refetch (isFetching && !isPending)", async () => {
    const { CatalogResult } = await import("./catalogUi");
    render(
      wrap(
        <CatalogResult
          query={
            {
              isPending: false,
              isFetching: true,
              isError: false,
              data: { rows: ["item-a"] },
            } as unknown as Parameters<typeof CatalogResult<{ rows: string[] }>>[0]["query"]
          }
          label="services"
        >
          {(data) => <div>{data.rows[0]}</div>}
        </CatalogResult>,
      ),
    );
    expect(screen.getByText("item-a")).toBeInTheDocument();
    expect(screen.queryByText(/Loading services/)).not.toBeInTheDocument();
  });

  test("CatalogServicePage provides Open telemetry & APM bridge link", async () => {
    vi.mocked(catalogMock.service ?? vi.fn()).mockResolvedValue({
      id: "svc-1",
      business_name: "Checkout API",
      operational_name: "checkout-svc",
      domain: "Commerce",
      criticality: "critical",
      lifecycle: "live",
      description: "Handles card authorization",
      support_route: "#checkout",
      aliases: [],
      owners: [],
      outcomes: [],
      exceptions: [],
    });
    vi.mocked(catalogMock.assessment ?? vi.fn()).mockResolvedValue(null);
    vi.mocked(catalogMock.review ?? vi.fn()).mockResolvedValue(null);

    render(wrap(<CatalogServicePage />));

    const apmLink = await screen.findByRole("link", { name: /Open telemetry & APM/i });
    expect(apmLink).toHaveAttribute("href", "/services/checkout-svc");
  });

  test("CatalogServicePage lists dependents and confirms an unconfirmed edge", async () => {
    vi.mocked(catalogMock.service ?? vi.fn()).mockResolvedValue({
      id: "payments-id",
      business_name: "Payments",
      operational_name: "payments-svc",
      domain: "Commerce",
      criticality: "critical",
      lifecycle: "live",
      description: "",
      support_route: "",
      aliases: [],
      owners: [],
      outcomes: [],
      exceptions: [],
    });
    vi.mocked(catalogMock.assessment ?? vi.fn()).mockResolvedValue(null);
    vi.mocked(catalogMock.review ?? vi.fn()).mockResolvedValue(null);
    getDependencyExposureMock.mockResolvedValue({
      dependency: "payments-svc",
      confirmed_count: 0,
      unconfirmed_count: 1,
      immediate_exposure: [
        {
          business_service_id: "checkout-id",
          business_service_name: "Checkout",
          criticality: "critical",
          journeys: ["Place order"],
          mapping_status: "unconfirmed",
          mapping_source: "observed_unconfirmed",
        },
      ],
    });
    vi.mocked(catalogMock.confirmDependency ?? vi.fn()).mockResolvedValue(undefined);

    render(wrap(<CatalogServicePage />));

    expect(await screen.findByRole("link", { name: "Checkout" })).toBeInTheDocument();
    expect(getDependencyExposureMock).toHaveBeenCalledWith("payments-svc");
    expect(screen.getByText("Unconfirmed (observed)")).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: "Confirm dependency from Checkout" });
    fireEvent.click(confirmButton);

    await waitFor(() =>
      expect(catalogMock.confirmDependency).toHaveBeenCalledWith("t-1", "checkout-id", "payments-id"),
    );
  });

  test("CatalogServicePage formats latency objectives in ms instead of percentage", async () => {
    vi.mocked(catalogMock.service ?? vi.fn()).mockResolvedValue({
      id: "svc-1",
      business_name: "Checkout API",
      operational_name: "checkout-svc",
      domain: "Commerce",
      criticality: "critical",
      lifecycle: "live",
      description: "Handles card authorization",
      support_route: "#checkout",
      aliases: [],
      owners: [],
      outcomes: [],
      exceptions: [],
    });
    vi.mocked(catalogMock.assessment ?? vi.fn()).mockResolvedValue(null);
    vi.mocked(catalogMock.review ?? vi.fn()).mockResolvedValue({
      service: {
        id: "svc-1",
        business_name: "Checkout API",
        operational_name: "checkout-svc",
        domain: "Commerce",
        criticality: "critical",
        lifecycle: "active",
      },
      environment_class: "production",
      live: true,
      health: {
        state: "normal",
        evidence_status: "current",
        evaluated_at: "2026-11-13T18:59:00Z",
        last_evidence_at: "2026-11-13T18:58:00Z",
      },
      expectation: {
        status: "compliant",
        reason: "meets",
        objectives: [
          {
            objective_id: "obj-avail",
            sli_type: "availability",
            description: "Availability",
            target: 0.999,
            window_days: 28,
            approved: true,
            status: "compliant",
            evidence_status: "current",
            attainment: 0.9995,
            error_budget_consumed: 0.1,
            last_evidence_at: "2026-11-13T18:58:00Z",
          },
          {
            objective_id: "obj-lat",
            sli_type: "latency",
            description: "P95 latency",
            target: 250,
            window_days: 28,
            approved: true,
            status: "compliant",
            evidence_status: "current",
            attainment: 1,
            error_budget_consumed: 0,
            last_evidence_at: "2026-11-13T18:58:00Z",
          },
        ],
      },
      freshness: {
        status: "current",
        age_seconds: 60,
        bound_seconds: 300,
        last_evidence_at: "2026-11-13T18:58:00Z",
      },
      issues: { status: "current", open: 0 },
      fit_for_decision: true,
      unfit_reasons: [],
    });

    render(wrap(<CatalogServicePage />));

    expect(await screen.findByText("99.90%")).toBeInTheDocument();
    expect(screen.getByText("250 ms")).toBeInTheDocument();
    expect(screen.queryByText("25000.00%")).not.toBeInTheDocument();
  });

  test("preserves env and accountable across overview and review tabs and renders Inspection Close + filter notice", async () => {
    mockSearch = {
      view: "overview",
      env: "non_production",
      accountable: true,
      state: "normal",
      selected: "svc-1",
    };
    vi.mocked(catalogMock.overview ?? vi.fn()).mockResolvedValue({
      scope: { environment_class: "non_production", context: "business_critical" },
      period: { as_of: "2026-12-06T12:00:00Z", freshness_seconds: 15 },
      confidence: {
        confidence: "full",
        affected: [],
        functions: [],
        checked_at: "2026-12-06T12:00:00Z",
      },
      items: [
        {
          service: {
            id: "svc-1",
            business_name: "Checkout API",
            operational_name: "checkout-svc",
            criticality: "critical",
            lifecycle: "active",
            accountable: true,
          },
          live: true,
          state: "normal",
          freshness: {
            status: "current",
            last_evidence_at: "2026-12-06T11:59:00Z",
            age_seconds: 60,
            bound_seconds: 300,
          },
          issues: { status: "current", open: 0 },
          fit_for_decision: true,
          unfit_reasons: [],
        },
      ],
      total: 80,
    });

    render(wrap(<CatalogPage />));

    const reviewTab = await screen.findByRole("link", { name: "Service review" });
    expect(reviewTab).toHaveAttribute("href", "/catalog?view=review&env=non_production&accountable=true");
    expect(await screen.findByText(/Filters apply to the current page/i)).toBeInTheDocument();

    const closeBtn = screen.getByRole("button", { name: "Close inspection" });
    fireEvent.click(closeBtn);
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ selected: undefined }),
      }),
    );
  });

  test("CatalogServicePage renders all owners per role and additional owners", async () => {
    vi.mocked(catalogMock.service ?? vi.fn()).mockResolvedValue({
      id: "svc-1",
      business_name: "Checkout API",
      operational_name: "checkout-svc",
      domain: "Commerce",
      criticality: "critical",
      lifecycle: "live",
      description: "",
      support_route: "#checkout",
      aliases: [],
      owners: [
        {
          role: "business_owner",
          principal_id: "u1",
          principal_kind: "team",
          team_name: "Team Alpha",
          state: "active",
        },
        {
          role: "business_owner",
          principal_id: "u2",
          principal_kind: "team",
          team_name: "Team Beta",
          state: "active",
        },
        {
          role: "operational_owner",
          principal_id: "u3",
          principal_kind: "team",
          team_name: "Team SRE",
          state: "active",
        },
        {
          role: "security_reviewer",
          principal_id: "u4",
          principal_kind: "team",
          team_name: "SecOps",
          state: "active",
        },
      ],
      outcomes: [],
      exceptions: [],
    });
    vi.mocked(catalogMock.assessment ?? vi.fn()).mockResolvedValue(null);
    vi.mocked(catalogMock.review ?? vi.fn()).mockResolvedValue(null);

    render(wrap(<CatalogServicePage />));

    expect(await screen.findByText(/Team Alpha/)).toBeInTheDocument();
    expect(screen.getByText(/Team Beta/)).toBeInTheDocument();
    expect(screen.getByText(/SecOps/)).toBeInTheDocument();
  });

  test("Gaps view provides quick client-side search filter", async () => {
    mockSearch = { view: "gaps" };
    vi.mocked(catalogMock.gaps ?? vi.fn()).mockResolvedValue({
      items: [
        {
          id: "gap-1",
          service_id: "svc-1",
          journey_id: null,
          item: "latency_objective",
          state: "open",
          remediation_owner_id: "alice",
          due_date: null,
          review_date: null,
          acceptance_rationale: null,
        },
        {
          id: "gap-2",
          service_id: null,
          journey_id: "j-9",
          item: "runbook_link",
          state: "open",
          remediation_owner_id: "bob",
          due_date: null,
          review_date: null,
          acceptance_rationale: null,
        },
      ],
      total: 2,
    });

    render(wrap(<CatalogPage />));
    const filter = await screen.findByRole("searchbox", { name: "Filter coverage gaps" });
    fireEvent.change(filter, { target: { value: "runbook" } });
    expect(screen.getByText("Runbook link")).toBeInTheDocument();
    expect(screen.queryByText("Latency objective")).not.toBeInTheDocument();
  });

  test("Discovered services view lists telemetry identities with no catalog record", async () => {
    mockSearch = { view: "discovered" };
    vi.mocked(catalogMock.unregisteredObserved ?? vi.fn()).mockResolvedValue([
      {
        id: "obs-1",
        operational_name: "legacy-cache",
        component_kind: "service",
        last_observed_at: "2026-12-01T00:00:00Z",
      },
    ]);

    render(wrap(<CatalogPage />));

    const link = await screen.findByRole("link", { name: "legacy-cache" });
    expect(link).toHaveAttribute("href", "/services/legacy-cache");
    expect(screen.getByText("Unassigned")).toBeInTheDocument();
  });

  test("Discovered services Register action creates and binds a catalog service", async () => {
    mockSearch = { view: "discovered" };
    vi.mocked(catalogMock.unregisteredObserved ?? vi.fn()).mockResolvedValue([
      {
        id: "obs-1",
        operational_name: "legacy-cache",
        component_kind: "service",
        last_observed_at: "2026-12-01T00:00:00Z",
      },
    ]);
    vi.mocked(catalogMock.createService ?? vi.fn()).mockResolvedValue({
      id: "new-svc-id",
      business_name: "Legacy Cache",
      operational_name: "legacy-cache",
      domain: "",
      criticality: "standard",
      lifecycle: "live",
      description: "",
      support_route: "",
      aliases: [],
      owners: [],
      outcomes: [],
      exceptions: [],
    });
    vi.mocked(catalogMock.putBindings ?? vi.fn()).mockResolvedValue(undefined);

    render(wrap(<CatalogPage />));

    await screen.findByRole("link", { name: "legacy-cache" });
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    const businessNameInput = await screen.findByLabelText("Business name");
    expect(businessNameInput).toHaveValue("Legacy Cache");

    const submitButtons = screen.getAllByRole("button", { name: "Register" });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    await waitFor(() =>
      expect(catalogMock.createService).toHaveBeenCalledWith("t-1", {
        business_name: "Legacy Cache",
        operational_name: "legacy-cache",
        criticality: "standard",
        domain: undefined,
      }),
    );
    expect(catalogMock.putBindings).toHaveBeenCalledWith("t-1", "new-svc-id", [
      { service_name: "legacy-cache", environment: "" },
    ]);
  });
});
