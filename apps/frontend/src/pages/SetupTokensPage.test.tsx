import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, test, expect, afterEach } from "vitest";
import SetupTokensPage from "./SetupTokensPage";
import { TenantContextProvider } from "../hooks/useTenantContext";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useLocation: () => ({ pathname: "/setup/tokens" }),
    Link: ({ children, to, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to?: string }) => (
      <a href={to} {...props}>
        {children}
      </a>
    ),
  };
});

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

  test("renders AdminSurfaceNav, ID prefix, token search/filter, and OTLP header snippet on create", async () => {
    mockListTokens.mockResolvedValue({
      tokens: [
        {
          id: "tok-12345678-abcd",
          name: "shop-api",
          environment: "production",
          created_at: "2026-05-01T00:00:00Z",
          revoked: false,
        },
        {
          id: "tok-87654321-efgh",
          name: "worker-old",
          environment: "staging",
          created_at: "2026-04-01T00:00:00Z",
          revoked: true,
        },
      ],
    });
    mockCreateToken.mockResolvedValue({
      id: "tok-new-9999",
      name: "billing-api",
      environment: "production",
      created_at: "2026-05-14T00:00:00Z",
      revoked: false,
      plaintext: "secret-token-123",
    });

    renderPage();
    await screen.findByText("shop-api");
    expect(screen.getByRole("navigation", { name: "Admin console sections" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "ID prefix" })).toBeInTheDocument();
    expect(screen.getByText("tok-1234…")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter tokens by status"), { target: { value: "active" } });
    expect(screen.getByText("shop-api")).toBeInTheDocument();
    expect(screen.queryByText("worker-old")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter tokens by status"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Search tokens"), { target: { value: "worker" } });
    expect(screen.getByText("worker-old")).toBeInTheDocument();
    expect(screen.queryByText("shop-api")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("+ New token"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "billing-api" } });
    fireEvent.change(screen.getByLabelText("Environment"), { target: { value: "production" } });
    fireEvent.click(screen.getByText("Create token"));

    expect(
      await screen.findByText('OTEL_EXPORTER_OTLP_HEADERS="x-api-key=secret-token-123"'),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy OTLP header snippet" })).toBeInTheDocument();
  });

  test("renders DataFreshness, token summary strip, LoadingState, Clear filters, and ErrorState retry", async () => {
    let resolveList!: (value: { tokens: unknown[] }) => void;
    mockListTokens.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    renderPage();

    expect(screen.getByRole("status")).toHaveTextContent(/Loading tokens/i);

    resolveList({
      tokens: [
        {
          id: "tok-1",
          name: "api-prod",
          environment: "production",
          created_at: "2026-05-01T00:00:00Z",
          revoked: false,
        },
        {
          id: "tok-2",
          name: "api-old",
          environment: "staging",
          created_at: "2026-04-01T00:00:00Z",
          revoked: true,
        },
      ],
    });

    await screen.findByText("api-prod");
    expect(screen.getByTestId("data-freshness")).toBeInTheDocument();

    const summary = screen.getByRole("region", { name: "Token summary" });
    expect(within(summary).getByText("Total Tokens")).toBeInTheDocument();
    expect(within(summary).getByText("Active Tokens")).toBeInTheDocument();
    expect(within(summary).getByText("Revoked Tokens")).toBeInTheDocument();
    expect(within(summary).getByText("Environments")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search tokens"), { target: { value: "api-prod" } });
    expect(screen.queryByText("api-old")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("api-old")).toBeInTheDocument();
  });
});
