import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { UserMenu } from "./UserMenu";

const mockLogout = vi.fn();
const mockInitiateLogin = vi.fn();
const mockCloseAllSubscriptions = vi.fn();
const mockUseAuth = vi.fn();
const mockUseAccessContext = vi.fn();

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    auth: {
      logout: mockLogout,
    },
  }),
}));

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("../hooks/useAccessContext", () => ({
  useAccessContext: () => mockUseAccessContext(),
}));

vi.mock("../api/auth", () => ({
  initiateLogin: () => mockInitiateLogin(),
}));

vi.mock("../runtime/viewSubscriptionManager", () => ({
  closeAllViewSubscriptions: () => mockCloseAllSubscriptions(),
}));

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("UserMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLogout.mockResolvedValue(undefined);
    mockUseAuth.mockReturnValue({
      data: { user_id: "u-1", email: "alice@example.com" },
      isLoading: false,
    });
    mockUseAccessContext.mockReturnValue({
      tenantName: "observable",
      role: "admin",
      isElevated: false,
      elevation: null,
      impersonating: null,
    });
  });

  test("renders org context and elevated access countdown indicator", () => {
    mockUseAccessContext.mockReturnValue({
      tenantName: "observable",
      role: "admin",
      isElevated: true,
      elevation: {
        active: true,
        scope: "incident_write",
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
      impersonating: null,
    });

    render(wrap(<UserMenu />));

    expect(screen.getByTestId("active-org-context")).toHaveTextContent("observable · admin");
    const elevated = screen.getByTestId("elevated-access-indicator");
    expect(elevated).toHaveTextContent("ELEVATED ACCESS");
    expect(elevated).toHaveTextContent("(incident_write)");
    expect(elevated.textContent).toMatch(/\d+[ms]\s+left/);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  test("opens account dropdown menu, closes on Escape, and signs out cleanly", async () => {
    render(wrap(<UserMenu />));

    const trigger = screen.getByRole("button", { name: /alice@example\.com/i });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));

    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledOnce();
      expect(mockCloseAllSubscriptions).toHaveBeenCalledOnce();
      expect(mockInitiateLogin).toHaveBeenCalledOnce();
    });
  });
});
