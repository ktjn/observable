import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AppShell } from "./AppShell";

let mockPathname = "/";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Outlet: () => <div data-testid="outlet" />,
    useLocation: () => ({ pathname: mockPathname }),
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
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (queryKey[0] === "tenants") {
      return { data: { tenants: [{ id: "test-tenant", name: "observable" }] } };
    }
    if (queryKey[0] === "environments") {
      return { data: { environments: [{ environment: "prod" }] } };
    }
    return { data: undefined };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("../hooks/useTenantContext", () => ({
  useTenantContext: () => ({
    tenantId: "test-tenant",
    tenantName: "observable",
    environment: null,
    setTenant: vi.fn(),
    setEnvironment: vi.fn(),
  }),
}));

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    tenants: { list: vi.fn(), create: vi.fn(), listEnvironments: vi.fn() },
  }),
}));

const mockUseAuth = vi.fn<() => { data: { user_id: string } | undefined; isLoading: boolean }>(() => ({
  data: { user_id: "user-1" },
  isLoading: false,
}));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => mockUseAuth(),
}));

const mockInitiateLogin = vi.fn();
vi.mock("../api/auth", () => ({
  initiateLogin: () => mockInitiateLogin(),
}));

vi.mock("../lib/theme", () => ({
  useTheme: () => ({
    preference: "system",
    setPreference: vi.fn(),
    contrastPreference: "default",
    setContrastPreference: vi.fn(),
    palettePreference: "designed",
    setPalettePreference: vi.fn(),
  }),
}));

vi.mock("../lib/timeDisplay", () => ({
  useTimeDisplay: () => ({ format: "relative", setFormat: vi.fn() }),
  TIME_FORMAT_OPTIONS: [{ value: "relative", label: "Relative" }],
}));

vi.mock("../hooks/useGlobalDateRange", () => ({
  DEFAULT_PRESET: "1h",
  PRESET_OPTIONS: [{ value: "1h", label: "Last 1 hour" }],
  useGlobalDateRange: () => ({
    preset: "1h",
    fromMs: 1_700_000_000_000,
    toMs: 1_700_003_600_000,
    setPreset: vi.fn(),
    setCustomRange: vi.fn(),
    clearCustomRange: vi.fn(),
  }),
}));

vi.mock("../components/TreeNav", () => ({
  TreeNav: ({
    items,
  }: {
    items: Array<{ label: string; to?: string; children?: Array<{ label: string; to?: string }> }>;
  }) => (
    <nav aria-label="mock nav">
      {items.flatMap((item) => [
        ...(item.to
          ? [
              <a key={`${item.label}-parent`} href={item.to}>
                {item.label}
              </a>,
            ]
          : []),
        ...(item.children
          ? item.children.map((child) => (
              <a key={child.label} href={child.to}>
                {child.label}
              </a>
            ))
          : []),
      ])}
    </nav>
  ),
}));

vi.mock("../components/UserMenu", () => ({
  UserMenu: () => <div data-testid="user-menu" />,
}));

describe("AppShell navigation", () => {
  afterEach(() => {
    mockPathname = "/";
    mockUseAuth.mockReturnValue({ data: { user_id: "user-1" }, isLoading: false });
    mockInitiateLogin.mockClear();
  });

  test("does not render the routed page while session state is unresolved, to avoid firing 401s before redirecting", () => {
    mockUseAuth.mockReturnValue({ data: undefined, isLoading: true });

    render(<AppShell />);

    expect(screen.queryByTestId("outlet")).not.toBeInTheDocument();
  });

  test("does not render the routed page once confirmed unauthenticated, and redirects instead", () => {
    mockUseAuth.mockReturnValue({ data: undefined, isLoading: false });

    render(<AppShell />);

    expect(screen.queryByTestId("outlet")).not.toBeInTheDocument();
    expect(mockInitiateLogin).toHaveBeenCalled();
  });

  test("still renders the routed page on /login while unauthenticated without app chrome", () => {
    mockPathname = "/login";
    mockUseAuth.mockReturnValue({ data: undefined, isLoading: false });

    render(<AppShell />);

    expect(screen.getByTestId("outlet")).toBeInTheDocument();
    expect(mockInitiateLogin).not.toHaveBeenCalled();
    expect(screen.queryByRole("complementary", { name: "Application sidebar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
  });

  test("renders the routed page once authenticated", () => {
    render(<AppShell />);

    expect(screen.getByTestId("outlet")).toBeInTheDocument();
  });

  test("points the primary notebook entry at /workbench", () => {
    render(<AppShell />);

    expect(screen.getByRole("link", { name: "Workbench" })).toHaveAttribute("href", "/workbench");
    expect(screen.queryByRole("link", { name: "Ask (NLQ)" })).not.toBeInTheDocument();
  });

  test("does not emit React key warnings for context selects", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      render(<AppShell />);

      expect(consoleError.mock.calls).not.toEqual(
        expect.arrayContaining([
          expect.arrayContaining([
            expect.stringContaining('Each child in a list should have a unique "key" prop.'),
          ]),
        ]),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  test("shows Ingest, LLM, Tokens, and Identity under Administration, not under a separate Setup group", () => {
    render(<AppShell />);

    expect(screen.getByRole("link", { name: "Ingest" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "LLM" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tokens" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Identity" })).toHaveAttribute("href", "/admin/identity");
    // No top-level "Setup" parent link should appear
    expect(screen.queryByRole("link", { name: "Setup" })).not.toBeInTheDocument();
  });

  test("toggles sidebar collapse state and mobile navigation drawer", () => {
    const { container } = render(<AppShell />);

    const collapseBtn = screen.getByRole("button", { name: "Toggle navigation sidebar" });
    expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(collapseBtn);
    expect(collapseBtn).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".app-shell")).toHaveClass("sidebar-collapsed");

    const mobileBtn = screen.getByRole("button", { name: "Toggle navigation menu" });
    expect(mobileBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(mobileBtn);
    expect(mobileBtn).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".sidebar")).toHaveClass("mobile-open");
  });

  test("renders topbar with route title without repeating tenant name and opens command palette from Search button", () => {
    render(<AppShell />);

    const banner = screen.getByRole("banner");
    expect(banner.querySelector(".topbar-title")).toHaveTextContent("Overview");
    expect(banner.querySelector(".topbar-title")).not.toHaveTextContent("observable");

    expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open command palette" }));
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
  });
});
