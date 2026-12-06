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
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: string; children?: React.ReactNode }) => (
      <a href={to ?? "#"} {...props}>
        {children}
      </a>
    ),
  };
});

let mockReviewItems: unknown[] = [];

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (queryKey.includes("reviews")) {
      return { data: { items: mockReviewItems }, isLoading: false };
    }
    return { data: { items: [] }, isLoading: false };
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
  }),
}));

describe("HomePage heading structure", () => {
  afterEach(() => {
    mockReviewItems = [];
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
});
