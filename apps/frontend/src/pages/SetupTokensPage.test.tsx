import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, test, expect, afterEach } from "vitest";
import SetupTokensPage from "./SetupTokensPage";
import { TenantContextProvider } from "../hooks/useTenantContext";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const {
  mockListTokens,
  mockCreateToken,
  mockRevokeToken,
  mockRenewToken,
  mockRestoreToken,
  mockDeleteToken,
} = vi.hoisted(() => ({
  mockListTokens: vi.fn(),
  mockCreateToken: vi.fn(),
  mockRevokeToken: vi.fn(),
  mockRenewToken: vi.fn(),
  mockRestoreToken: vi.fn(),
  mockDeleteToken: vi.fn(),
}));

vi.mock("../hooks/useRuntime", () => ({
  useRuntime: () => ({
    tokens: {
      list: mockListTokens,
      create: mockCreateToken,
      revoke: mockRevokeToken,
      renew: mockRenewToken,
      restore: mockRestoreToken,
      delete: mockDeleteToken,
    },
  }),
}));

const DEFAULT_TENANT_ID = "00000000-0000-0000-0000-000000000001";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <TenantContextProvider>
      <QueryClientProvider client={qc}>
        <SetupTokensPage />
      </QueryClientProvider>
    </TenantContextProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("SetupTokensPage", () => {
  test("renders ingestion tokens heading", async () => {
    mockListTokens.mockResolvedValue({ tokens: [] });
    renderPage();
    expect(await screen.findByRole("heading", { name: "Ingestion tokens", level: 1 })).toBeInTheDocument();
    expect(await screen.findByText("No tokens registered.")).toBeInTheDocument();
  });

  test("shows token list when tokens exist", async () => {
    mockListTokens.mockResolvedValue({
      tokens: [
        {
          id: "tok-1",
          name: "shop-api",
          environment: "staging",
          created_at: "2026-05-01T00:00:00Z",
          revoked: false,
        },
      ],
    });
    renderPage();
    expect(await screen.findByText("shop-api")).toBeInTheDocument();
    expect(screen.getByText("staging")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  test("can create a new token", async () => {
    mockListTokens.mockResolvedValue({ tokens: [] });
    mockCreateToken.mockResolvedValue({
      id: "tok-new",
      name: "api-prod",
      environment: "production",
      created_at: "2026-05-14T00:00:00Z",
      revoked: false,
      plaintext: "secret-token-123",
    });
    renderPage();
    await screen.findByText("No tokens registered.");

    fireEvent.click(screen.getByText("+ New token"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "api-prod" } });
    fireEvent.change(screen.getByLabelText("Environment"), { target: { value: "production" } });
    fireEvent.click(screen.getByText("Create token"));

    await waitFor(() =>
      expect(mockCreateToken).toHaveBeenCalledWith(DEFAULT_TENANT_ID, {
        name: "api-prod",
        environment: "production",
      }),
    );
  });

  test("shows validation error when name or environment is empty", async () => {
    mockListTokens.mockResolvedValue({ tokens: [] });
    renderPage();
    await screen.findByText("No tokens registered.");

    fireEvent.click(screen.getByText("+ New token"));
    fireEvent.click(screen.getByText("Create token"));

    expect(await screen.findByText("Name and environment are required.")).toBeInTheDocument();
    expect(mockCreateToken).not.toHaveBeenCalled();
  });

  test("renew requires confirmation, revoke copy is accurate, and errors surface cleanly", async () => {
    mockListTokens.mockResolvedValue({
      tokens: [
        {
          id: "tok-1",
          name: "shop-api",
          environment: "staging",
          created_at: "2026-05-01T00:00:00Z",
          revoked: false,
        },
      ],
    });
    mockRenewToken.mockResolvedValue({
      id: "tok-1",
      name: "shop-api",
      environment: "staging",
      created_at: "2026-05-01T00:00:00Z",
      revoked: false,
      plaintext: "rotated-secret",
    });
    const { unmount } = renderPage();
    await screen.findByText("shop-api");

    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    const revokeDialog = await screen.findByRole("alertdialog");
    expect(revokeDialog).not.toHaveTextContent("This cannot be undone.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Renew" }));
    expect(mockRenewToken).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Renew Token" }));
    await waitFor(() => expect(mockRenewToken).toHaveBeenCalledWith(DEFAULT_TENANT_ID, "tok-1"));

    unmount();
    mockListTokens.mockRejectedValueOnce(new Error("tokens unavailable"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(/failed to load tokens/i);
  });
});
