import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TimeDisplayProvider } from "../../lib/timeDisplay";
import ChangeEventsPage from "./ChangeEventsPage";

const listMock = vi.fn();
const deployListMock = vi.fn();
let mockGlobalService: string | null = null;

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
      const resolvedTo = Object.entries(params ?? {}).reduce(
        (href, [key, value]) => href.replace(`$${key}`, value),
        to ?? "",
      );
      return (
        <a href={resolvedTo} {...props}>
          {children}
        </a>
      );
    },
  };
});

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "tenant-1", environment: "production" }),
}));
vi.mock("../../hooks/useGlobalServiceFilter", () => ({
  useGlobalServiceFilter: () => ({ service: mockGlobalService, setService: vi.fn() }),
}));
vi.mock("../../hooks/useGlobalDateRange", () => ({
  useGlobalDateRange: () => ({ fromMs: 0, toMs: 1000 }),
}));
vi.mock("../../lib/timeDisplay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/timeDisplay")>();
  return {
    ...actual,
    useTimeDisplay: () => ({ format: "iso-local-ms" }),
  };
});
vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: () => ({
    mode: "http",
    changeEvents: { list: listMock },
    deployments: { list: deployListMock },
  }),
}));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TimeDisplayProvider>
        <ChangeEventsPage />
      </TimeDisplayProvider>
    </QueryClientProvider>,
  );
}

describe("ChangeEventsPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    listMock.mockReset();
    deployListMock.mockReset();
    deployListMock.mockResolvedValue({ items: [] });
    mockGlobalService = null;
  });

  it("renders an empty state when no events are returned", async () => {
    listMock.mockResolvedValue({ items: [] });
    renderPage();
    await waitFor(() => expect(screen.getByText("No change events found")).toBeInTheDocument());
  });

  it("renders the change events summary stat-card row", async () => {
    listMock.mockResolvedValue({
      items: [
        {
          change_event_id: "ce-2",
          tenant_id: "tenant-1",
          project_id: null,
          event_type: "deploy" as import("../../api/changeEvents").ChangeEventType,
          service_name: "api",
          environment: "production",
          title: "Deploy v1.2.3",
          description: null,
          occurred_at: new Date(500).toISOString(),
          source: "ci",
          created_by: "bot",
          metadata: null,
        },
      ],
    });
    renderPage();
    const summary = await screen.findByLabelText("Change events summary");
    expect(summary).toBeInTheDocument();
  });

  it("renders a row for each returned event", async () => {
    listMock.mockResolvedValue({
      items: [
        {
          change_event_id: "ce-1",
          tenant_id: "tenant-1",
          project_id: null,
          event_type: "incident",
          service_name: "checkout",
          environment: "production",
          title: "Payment gateway flapping",
          description: null,
          occurred_at: new Date(500).toISOString(),
          source: "manual",
          created_by: "oncall",
          metadata: null,
        },
      ],
    });
    renderPage();
    await waitFor(() => expect(screen.getByText("Payment gateway flapping")).toBeInTheDocument());
    expect(screen.getByText("checkout")).toBeInTheDocument();
  });

  it("keeps header and filters mounted while loading, supports full-text search, clickable service link, detail panel, histogram, and deployments toggle", async () => {
    let resolveLoad: ((v: unknown) => void) | undefined;
    listMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    );

    renderPage();
    expect(screen.getByRole("heading", { name: "Change Events" })).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by service")).toBeInTheDocument();

    resolveLoad?.({
      items: [
        {
          change_event_id: "ce-1",
          tenant_id: "tenant-1",
          project_id: null,
          event_type: "config_change",
          service_name: "checkout",
          environment: "production",
          title: "Increase pool size",
          description: "Raised connection cap to 200",
          occurred_at: new Date(500).toISOString(),
          source: "argocd",
          created_by: "alice",
          metadata: { pr: 42 },
        },
        {
          change_event_id: "ce-2",
          tenant_id: "tenant-1",
          project_id: null,
          event_type: "migration",
          service_name: "billing",
          environment: "production",
          title: "Add invoice index",
          description: null,
          occurred_at: new Date(700).toISOString(),
          source: "flyway",
          created_by: "bob",
          metadata: null,
        },
      ],
    });

    await screen.findByText("Increase pool size");
    expect(screen.getByRole("region", { name: "Change events timeline" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "checkout" })).toHaveAttribute("href", "/services/checkout");

    fireEvent.click(screen.getByText("Increase pool size"));
    const detail = screen.getByRole("complementary", { name: "Selected change event" });
    expect(detail).toHaveTextContent("Raised connection cap to 200");
    expect(detail).toHaveTextContent("alice");
    expect(detail).toHaveTextContent('"pr": 42');

    fireEvent.change(screen.getByLabelText("Search change events"), { target: { value: "pool" } });
    await waitFor(() => {
      expect(screen.queryByText("Add invoice index")).not.toBeInTheDocument();
    });

    deployListMock.mockResolvedValueOnce({
      items: [
        {
          deployment_id: "dep-1",
          tenant_id: "tenant-1",
          project_id: null,
          service_name: "checkout",
          environment: "production",
          service_version: "v2.4.0",
          status: "success",
          started_at: new Date(600).toISOString(),
          finished_at: new Date(620).toISOString(),
          deployed_by: "ci-bot",
          commit_sha: "abc123",
          rollback_of: null,
          metadata: null,
        },
      ],
    });
    fireEvent.change(screen.getByLabelText("Search change events"), { target: { value: "" } });
    fireEvent.click(screen.getByLabelText("Include deployments"));
    await waitFor(() => expect(screen.getByText(/Deploy v2\.4\.0/)).toBeInTheDocument());
  });
});
