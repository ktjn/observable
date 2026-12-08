import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import IdentitySettingsPage from "./IdentitySettingsPage";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useLocation: () => ({ pathname: "/admin/identity" }),
    Link: ({ children, to, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: string }) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
  };
});

let mockTenantId = "tenant-b";

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: mockTenantId }),
}));

const mockMe = vi.fn();

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    auth: { me: mockMe },
  }),
}));

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <IdentitySettingsPage />
    </QueryClientProvider>,
  );
}

describe("IdentitySettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("denies access when user is admin of another tenant but viewer in active tenant", async () => {
    mockTenantId = "tenant-b";
    mockMe.mockResolvedValue({
      user_id: "u-1",
      email: "alice@example.com",
      tenants: [
        { tenant_id: "tenant-a", role: "tenant_admin" },
        { tenant_id: "tenant-b", role: "viewer" },
      ],
    });

    renderPage();
    expect(
      await screen.findByText("Only tenant administrators can view identity settings."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Identity Settings" })).not.toBeInTheDocument();
  });

  test("renders Identity Settings when user is tenant_admin of active tenant", async () => {
    mockTenantId = "tenant-a";
    mockMe.mockResolvedValue({
      user_id: "u-1",
      email: "alice@example.com",
      tenants: [
        { tenant_id: "tenant-a", role: "tenant_admin" },
        { tenant_id: "tenant-b", role: "viewer" },
      ],
    });

    renderPage();
    expect(await screen.findByRole("heading", { name: "Identity Settings" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Admin console sections" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Identity provider" })).toBeInTheDocument();
  });

  test("allows role 'admin', renders Active session panel, and provides OIDC discovery copy button", async () => {
    mockTenantId = "tenant-a";
    mockMe.mockResolvedValue({
      user_id: "u-99",
      email: "admin-user@example.com",
      tenants: [{ tenant_id: "tenant-a", role: "admin" }],
    });

    renderPage();
    expect(await screen.findByRole("heading", { name: "Identity Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy OIDC discovery URL" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Active session" })).toBeInTheDocument();
    expect(screen.getByText("admin-user@example.com")).toBeInTheDocument();
    expect(screen.getByText("u-99")).toBeInTheDocument();
    expect(screen.getByText("tenant-a")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
  });
});
