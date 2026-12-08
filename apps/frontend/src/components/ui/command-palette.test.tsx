import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi, beforeEach } from "vitest";
import { CommandPalette } from "./command-palette";
import type { RuntimeApi } from "../../runtime/types";
import { recordRecentEntry } from "../../utils/navigationContext";

const mockNavigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: mockNavigate }),
}));

beforeEach(() => {
  window.localStorage.clear();
  mockNavigate.mockClear();
});

test("renders nothing when open is false", () => {
  render(<CommandPalette open={false} onClose={vi.fn()} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("renders dialog when open is true", () => {
  render(<CommandPalette open={true} onClose={vi.fn()} />);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("has role='dialog' with accessible name 'Command palette' when open", () => {
  render(<CommandPalette open={true} onClose={vi.fn()} />);
  expect(screen.getByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
});

test("pressing Escape calls onClose", () => {
  const onClose = vi.fn();
  render(<CommandPalette open={true} onClose={onClose} />);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

describe("result filtering", () => {
  test("typing 'trace' shows Traces page navigation result", () => {
    render(<CommandPalette open={true} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "trace" } });
    expect(screen.getByText("Traces")).toBeInTheDocument();
  });

  test("typing a 32-char hex string shows trace lookup result", () => {
    render(<CommandPalette open={true} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    const traceId = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4";
    fireEvent.change(input, { target: { value: traceId } });
    expect(screen.getByText(`Go to trace: ${traceId}`)).toBeInTheDocument();
  });

  test("typing a non-hex string does NOT show trace lookup", () => {
    render(<CommandPalette open={true} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "my-service-name" } });
    expect(screen.queryByText(/Go to trace:/)).not.toBeInTheDocument();
  });

  test("typing a hex string shorter than 16 chars does NOT show trace lookup", () => {
    render(<CommandPalette open={true} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "a1b2c3d4" } });
    expect(screen.queryByText(/Go to trace:/)).not.toBeInTheDocument();
  });
});

test("shows 'No results' when input matches nothing", () => {
  render(<CommandPalette open={true} onClose={vi.fn()} />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "zzzzzzzzzzzzz" } });
  expect(screen.getByText("No results")).toBeInTheDocument();
});

test("clicking a page result calls router navigate and onClose", () => {
  const onClose = vi.fn();
  render(<CommandPalette open={true} onClose={onClose} />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "services" } });
  const servicesItem = screen.getByText("Services");
  fireEvent.click(servicesItem);
  expect(mockNavigate).toHaveBeenCalledWith({ to: "/services" });
  expect(onClose).toHaveBeenCalledOnce();
});

test("clicking a trace lookup result navigates to /traces/:traceId", () => {
  const onClose = vi.fn();
  render(<CommandPalette open={true} onClose={onClose} />);
  const input = screen.getByRole("combobox");
  const traceId = "deadbeefdeadbeefdeadbeefdeadbeef";
  fireEvent.change(input, { target: { value: traceId } });
  const traceItem = screen.getByText(`Go to trace: ${traceId}`);
  fireEvent.click(traceItem);
  expect(mockNavigate).toHaveBeenCalledWith({ to: `/traces/${traceId}` });
  expect(onClose).toHaveBeenCalledOnce();
});

test("includes admin, setup, and compare trace navigation entries", () => {
  render(<CommandPalette open={true} onClose={vi.fn()} />);
  const input = screen.getByRole("combobox");

  fireEvent.change(input, { target: { value: "members" } });
  expect(screen.getByText("Admin: Members")).toBeInTheDocument();

  fireEvent.change(input, { target: { value: "tokens" } });
  expect(screen.getByText("Admin: Tokens")).toBeInTheDocument();

  fireEvent.change(input, { target: { value: "identity" } });
  expect(screen.getByText("Admin: Identity")).toBeInTheDocument();

  fireEvent.change(input, { target: { value: "compare traces" } });
  expect(screen.getByText("Compare Traces")).toBeInTheDocument();
});

test("searches dashboards, alert rules, and infrastructure entities via runtime", async () => {
  const onClose = vi.fn();
  const mockRuntime = {
    dashboards: {
      list: vi.fn().mockResolvedValue({
        items: [{ dashboard_id: "dash-1", name: "Checkout Latency Dashboard" }],
      }),
    },
    alerts: {
      list: vi.fn().mockResolvedValue({
        items: [{ rule_id: "rule-9", name: "High Error Budget Burn" }],
      }),
    },
    infrastructure: {
      list: vi.fn().mockResolvedValue({
        items: [{ entity_type: "host", entity_id: "web-01", display_name: "web-01.prod" }],
      }),
    },
  } as unknown as RuntimeApi;

  render(<CommandPalette open={true} onClose={onClose} tenantId="t-1" runtime={mockRuntime} />);

  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "web-01" } });

  await waitFor(() => {
    expect(screen.getByText("Infra: web-01.prod (host)")).toBeInTheDocument();
  });

  fireEvent.click(screen.getByText("Infra: web-01.prod (host)"));
  expect(mockNavigate).toHaveBeenCalledWith({ to: "/infrastructure/host/web-01" });

  fireEvent.change(input, { target: { value: "High Error Budget" } });
  fireEvent.click(screen.getByText("Alert: High Error Budget Burn"));
  expect(mockNavigate).toHaveBeenCalledWith({ to: "/alerts/rule-9" });

  fireEvent.change(input, { target: { value: "Checkout Latency Dashboard" } });
  fireEvent.click(screen.getByText("Dashboard: Checkout Latency Dashboard"));
  expect(mockNavigate).toHaveBeenCalledWith({ to: "/dashboards/dash-1" });
});

test("shows recent entries on empty query and clears cached results on tenant switch", async () => {
  recordRecentEntry({
    pathAndSearch: "/services/checkout",
    label: "Service: checkout",
    kind: "service",
  });

  let resolveSecondTenant!: (value: { items: Array<{ dashboard_id: string; name: string }> }) => void;
  const listDashboards = vi
    .fn()
    .mockResolvedValueOnce({ items: [{ dashboard_id: "d-1", name: "Tenant One Board" }] })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecondTenant = resolve;
        }),
    );

  const mockRuntime = {
    dashboards: { list: listDashboards },
  } as unknown as RuntimeApi;

  const { rerender } = render(
    <CommandPalette open={true} onClose={vi.fn()} tenantId="t-1" runtime={mockRuntime} />,
  );

  expect(screen.getByText("Service: checkout")).toBeInTheDocument();
  expect(screen.getByText("Recent")).toBeInTheDocument();

  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "Tenant One" } });
  await waitFor(() => expect(screen.getByText("Dashboard: Tenant One Board")).toBeInTheDocument());

  rerender(<CommandPalette open={true} onClose={vi.fn()} tenantId="t-2" runtime={mockRuntime} />);
  fireEvent.change(input, { target: { value: "Tenant One" } });
  expect(screen.queryByText("Dashboard: Tenant One Board")).not.toBeInTheDocument();

  resolveSecondTenant({ items: [] });
});
