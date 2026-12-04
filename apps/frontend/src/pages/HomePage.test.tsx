import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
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

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { items: [] }, isLoading: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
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
  test("panel section titles are real headings, nested above their empty-state message", () => {
    render(<HomePage />);

    for (const title of ["Highest Error Rates", "Firing Alerts", "Open Incidents", "Saved & Recent Investigations"]) {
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
});

describe("HomePage navigation", () => {
  test("points the quick nav at the workbench", () => {
    render(<HomePage />);

    expect(screen.getByRole("link", { name: "Workbench" })).toHaveAttribute("href", "/workbench");
    expect(screen.queryByRole("link", { name: "Ask AI (NLQ)" })).not.toBeInTheDocument();
  });
});
