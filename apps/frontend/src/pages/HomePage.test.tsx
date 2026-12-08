import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import HomePage from "./HomePage";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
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
      let resolved = to ?? "#";
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          resolved = resolved.replace(`$${k}`, encodeURIComponent(v));
        }
      }
      return (
        <a href={resolved} {...props}>
          {children}
        </a>
      );
    },
  };
});

let mockReviewItems: unknown[] = [];
let mockQueryOverrides: Record<
  string,
  { data?: unknown; isLoading?: boolean; isError?: boolean; error?: Error }
> = {};
const mockRefetch = vi.fn();
const mockSavedViewsList = vi.fn(async () => ({ items: [] }));
const mockDeploymentsList = vi.fn(async () => ({ items: [] }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const key = String(queryKey[0] ?? "");
    if (mockQueryOverrides[key]) {
      return {
        data: undefined,
        isLoading: false,
        isError: false,
        refetch: mockRefetch,
        ...mockQueryOverrides[key],
      };
    }
    if (queryKey.includes("reviews")) {
      return { data: { items: mockReviewItems }, isLoading: false, isError: false, refetch: mockRefetch };
    }
    return { data: { items: [] }, isLoading: false, isError: false, refetch: mockRefetch };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  keepPreviousData: Symbol("keepPreviousData"),
}));

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    services: { list: vi.fn() },
    savedViews: { list: mockSavedViewsList },
    deployments: { list: mockDeploymentsList },
  }),
}));

describe("HomePage heading structure", () => {
  afterEach(() => {
    mockReviewItems = [];
    mockQueryOverrides = {};
    mockRefetch.mockClear();
    window.localStorage.removeItem("observable.home.workspaceRole");
  });

  test("panel section titles are real headings, nested above their empty-state message", () => {
    render(<HomePage />);

    for (const title of [
      "Highest Error Rates",
      "Firing Alerts",
      "Open Incidents",
      "Saved & Recent Investigations",
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: title })).toBeInTheDocument();
    }
    for (const message of [
      "No errors in observed telemetry",
      "No active alerts",
      "No open incidents",
      "No saved or recent investigations yet",
    ]) {
      expect(screen.getByRole("heading", { level: 3, name: message })).toBeInTheDocument();
    }
  });

  test("Critical Services and Customer Journeys panel labels are real headings when populated", () => {
    mockReviewItems = [
      {
        service: { id: "checkout", business_name: "Checkout", domain: "commerce", accountable: true },
        health: { state: "healthy" },
        confidence: { confidence: "high" },
      },
    ];
    render(<HomePage />);

    expect(screen.getByRole("heading", { level: 2, name: "Critical Services" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Customer Journeys & Business Impact" }),
    ).toBeInTheDocument();
  });

  test("Customer Journeys empty-state message nests under the panel heading as h3", () => {
    render(<HomePage />);

    fireEvent.change(screen.getByRole("combobox", { name: "Workspace role" }), {
      target: { value: "business_stakeholder" },
    });

    expect(
      screen.getByRole("heading", { level: 3, name: "No customer journeys registered yet" }),
    ).toBeInTheDocument();
  });
});

describe("HomePage navigation", () => {
  test("points the quick nav at the workbench", () => {
    render(<HomePage />);

    expect(screen.getByRole("link", { name: "Workbench" })).toHaveAttribute("href", "/workbench");
    expect(screen.queryByRole("link", { name: "Ask AI (NLQ)" })).not.toBeInTheDocument();
  });

  test("persists workspace role, sets accountable filter for service_owner, and links KPI cards", () => {
    mockReviewItems = [
      {
        service: { id: "checkout", business_name: "Checkout", domain: "commerce", accountable: true },
        health: { state: "healthy" },
        confidence: { confidence: "high" },
      },
      {
        service: { id: "billing", business_name: "Billing", domain: "finance", accountable: false },
        health: { state: "healthy" },
        confidence: { confidence: "high" },
      },
    ];

    render(<HomePage />);

    expect(screen.getByText("Services", { selector: ".metric-label" }).closest("a")).toHaveAttribute(
      "href",
      "/services",
    );
    expect(screen.getByText("Firing Alerts", { selector: ".metric-label" }).closest("a")).toHaveAttribute(
      "href",
      "/alerts",
    );
    expect(screen.getByText("Open Incidents", { selector: ".metric-label" }).closest("a")).toHaveAttribute(
      "href",
      "/incidents",
    );
    expect(screen.getByText("Mean Service P95", { selector: ".metric-label" }).closest("a")).toHaveAttribute(
      "href",
      "/services",
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Workspace role" }), {
      target: { value: "service_owner" },
    });
    expect(window.localStorage.getItem("observable.home.workspaceRole")).toBe("service_owner");
    expect((screen.getByRole("combobox", { name: "Accountable scope" }) as HTMLSelectElement).value).toBe(
      "accountable",
    );
    expect(screen.queryByRole("link", { name: "Billing" })).not.toBeInTheDocument();
  });

  test("surfaces API error states instead of showing misleading empty/zero states", () => {
    mockQueryOverrides = {
      "services-summary": { isError: true, error: new Error("services timeout") },
      "alert-rules": { isError: true, error: new Error("alerts timeout") },
      incidents: { isError: true, error: new Error("incidents timeout") },
    };

    render(<HomePage />);

    expect(screen.getByText("Failed to load services")).toBeInTheDocument();
    expect(screen.getByText("Failed to load alerts")).toBeInTheDocument();
    expect(screen.getByText("Failed to load incidents")).toBeInTheDocument();
    expect(screen.getByText("Services", { selector: ".metric-label" }).closest("a")).toHaveTextContent("—");
  });

  test("renders Recent Deployments when deployments are returned", () => {
    mockQueryOverrides = {
      "recent-deployments": {
        data: {
          items: [
            {
              deployment_id: "dep-1",
              service_name: "checkout",
              service_version: "v2.4.0",
              environment: "prod",
              status: "success",
              started_at: "2026-11-10T12:00:00Z",
            },
          ],
        },
      },
    };

    render(<HomePage />);

    expect(screen.getByRole("heading", { level: 2, name: "Recent Deployments" })).toBeInTheDocument();
    expect(screen.getByText("v2.4.0")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "checkout" })).toHaveAttribute(
      "href",
      "/services/checkout/deployments",
    );
  });
});
