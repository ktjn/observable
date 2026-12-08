import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import type { NotificationChannelItem } from "../../api/notifications";
import { NotificationChannelsList } from "./NotificationChannelsList";
import type { RuntimeApi } from "../../runtime/types";

vi.mock("../../hooks/useTenantContext", () => ({
  useTenantContext: () => ({ tenantId: "test-tenant" }),
}));

vi.mock("../../hooks/useRuntime", () => ({
  useRuntime: vi.fn(),
}));

import { useRuntime } from "../../hooks/useRuntime";

const listMock = vi.fn<() => Promise<NotificationChannelItem[]>>();

function mockChannels() {
  vi.mocked(useRuntime).mockReturnValue({
    notificationChannels: {
      list: listMock,
      create: vi.fn(),
      delete: vi.fn(),
    },
  } as unknown as RuntimeApi);
}

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NotificationChannelsList />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

test("renders EmptyState when there are no channels", async () => {
  listMock.mockResolvedValue([]);
  mockChannels();

  renderList();

  expect(await screen.findByText("No notification channels")).toBeInTheDocument();
});

test("renders channel list when channels are present", async () => {
  listMock.mockResolvedValue([
    {
      channel_id: "chan-1",
      name: "Prod Webhook",
      channel_type: "webhook",
      config: { url: "https://example.com/hook" },
    } as unknown as NotificationChannelItem,
  ]);
  mockChannels();

  renderList();

  expect(await screen.findByText("Prod Webhook")).toBeInTheDocument();
});

test("renders ErrorState with retry when channels fail to load", async () => {
  listMock.mockRejectedValueOnce(new Error("network error")).mockResolvedValueOnce([]);
  mockChannels();

  renderList();

  expect(await screen.findByText("Failed to load channels")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("No notification channels")).toBeInTheDocument();
});

test("masks webhook URLs with Reveal toggle and rejects invalid webhook URL schemes", async () => {
  listMock.mockResolvedValue([
    {
      channel_id: "chan-1",
      name: "Prod Webhook",
      channel_type: "webhook",
      config: { url: "https://hooks.example.com/services/secret-token-123" },
    } as unknown as NotificationChannelItem,
  ]);
  const createMock = vi.fn();
  vi.mocked(useRuntime).mockReturnValue({
    notificationChannels: { list: listMock, create: createMock, delete: vi.fn() },
  } as unknown as RuntimeApi);

  renderList();
  await screen.findByText("Prod Webhook");
  expect(screen.queryByText(/secret-token-123/)).not.toBeInTheDocument();
  expect(screen.getByText(/hooks\.example\.com\/••••/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
  expect(screen.getByText(/secret-token-123/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "New Channel" }));
  fireEvent.change(screen.getByLabelText("Channel name"), { target: { value: "Bad Hook" } });
  fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "ftp://bad.example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Add Channel" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/valid http\(s\) URL/i);
  expect(createMock).not.toHaveBeenCalled();
});

test("uses LoadingState while fetching, clears error on Cancel, and supports channel search", async () => {
  let resolveList!: (items: NotificationChannelItem[]) => void;
  listMock.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveList = resolve;
    }),
  );
  mockChannels();
  renderList();

  expect(screen.getByText("Loading channels…")).toBeInTheDocument();
  expect(screen.getByRole("status")).toBeInTheDocument();

  resolveList([
    {
      channel_id: "chan-1",
      name: "Prod Webhook",
      channel_type: "webhook",
      config: { url: "https://hooks.example.com/prod" },
    } as unknown as NotificationChannelItem,
    {
      channel_id: "chan-2",
      name: "Ops Slack",
      channel_type: "slack",
      config: { url: "https://slack.example.com/ops" },
    } as unknown as NotificationChannelItem,
  ]);

  expect(await screen.findByText("Prod Webhook")).toBeInTheDocument();

  // Search filters channels
  fireEvent.change(screen.getByLabelText("Search notification channels"), { target: { value: "Ops" } });
  expect(screen.queryByText("Prod Webhook")).not.toBeInTheDocument();
  expect(screen.getByText("Ops Slack")).toBeInTheDocument();

  // Cancel clears form error
  fireEvent.click(screen.getByRole("button", { name: "New Channel" }));
  fireEvent.change(screen.getByLabelText("Channel name"), { target: { value: "Bad" } });
  fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "ftp://bad" } });
  fireEvent.click(screen.getByRole("button", { name: "Add Channel" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();

  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
