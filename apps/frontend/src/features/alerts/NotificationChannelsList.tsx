import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateChannelRequest,
  NotificationChannelConfig,
  NotificationChannelItem,
} from "../../api/notifications";
import { Button } from "../../components/ui/button";
import { ConfirmDialog } from "../../components/ui/confirm-dialog";
import { CopyableText } from "../../components/ui/copy-button";
import { Input } from "../../components/ui/input";
import { Panel } from "../../components/ui/panel";
import { Toolbar } from "../../components/ui/toolbar";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useRuntime } from "../../hooks/useRuntime";

export function maskWebhookUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}/••••`;
  } catch {
    return "••••";
  }
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function NotificationChannelsList() {
  const queryClient = useQueryClient();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const [isCreating, setIsCreating] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NotificationChannelItem | null>(null);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["notification-channels", tenantId],
    queryFn: () => runtime.notificationChannels.list(tenantId),
  });

  const createMutation = useMutation({
    mutationFn: (req: CreateChannelRequest) => runtime.notificationChannels.create(tenantId, req),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notification-channels", tenantId] });
      setIsCreating(false);
      setName("");
      setUrl("");
      setError(null);
    },
    onError: (e: Error) => setError(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (channelId: string) => runtime.notificationChannels.delete(tenantId, channelId),
    onSuccess: () => {
      setDeleteTarget(null);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ["notification-channels", tenantId] });
    },
    onError: (e: Error) => {
      setDeleteTarget(null);
      setError(e.message);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) {
      setError("Name and URL are required");
      return;
    }
    if (!isValidHttpUrl(url.trim())) {
      setError("Enter a valid http(s) URL");
      return;
    }
    createMutation.mutate({
      name: name.trim(),
      channel_type: "webhook",
      config: { url: url.trim() },
    });
  };

  function toggleReveal(channelId: string) {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(channelId)) next.delete(channelId);
      else next.add(channelId);
      return next;
    });
  }

  const channels = data ?? [];

  return (
    <div className="space-y-4">
      <Toolbar aria-label="Notification actions" className="justify-end">
        <Button onClick={() => setIsCreating((v) => !v)}>{isCreating ? "Cancel" : "New Channel"}</Button>
      </Toolbar>

      {error && !isCreating && (
        <div role="alert" className="text-sm font-bold text-[var(--bad)]">
          {error}
        </div>
      )}

      {isCreating && (
        <Panel title="Add Webhook Channel" eyebrow="Outgoing notification">
          <form onSubmit={handleSubmit} className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="chan-name">
                  Channel name
                </label>
                <Input
                  id="chan-name"
                  placeholder="e.g. Production Webhook"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold uppercase text-[var(--muted)]" htmlFor="chan-url">
                  Webhook URL
                </label>
                <Input
                  id="chan-url"
                  placeholder="https://..."
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  required
                />
              </div>
            </div>

            {error && (
              <div role="alert" className="text-sm font-bold text-[var(--bad)]">
                {error}
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Adding…" : "Add Channel"}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setIsCreating(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Panel>
      )}

      {isError ? (
        <ErrorState
          title="Failed to load channels"
          description="Something went wrong while loading notification channels."
          actions={<Button onClick={() => refetch()}>Retry</Button>}
        />
      ) : isLoading ? (
        <div className="py-8 text-center text-[var(--muted)]">Loading channels…</div>
      ) : channels.length === 0 ? (
        <EmptyState
          title="No notification channels"
          description="Add a webhook to receive alerts in your external tools."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {channels.map((channel) => {
            const rawUrl = (channel.config as NotificationChannelConfig).url ?? "";
            const isRevealed = revealedIds.has(channel.channel_id);
            const shownUrl = isRevealed ? rawUrl : maskWebhookUrl(rawUrl);
            return (
              <Panel key={channel.channel_id} title={channel.name} eyebrow={channel.channel_type}>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <CopyableText
                      value={rawUrl}
                      label="Copy webhook URL"
                      className="text-xs text-[var(--muted)] min-w-0"
                    >
                      <span className="truncate font-mono">{shownUrl}</span>
                    </CopyableText>
                    <Button
                      variant="ghost"
                      className="min-h-6 px-2 text-xs shrink-0"
                      onClick={() => toggleReveal(channel.channel_id)}
                    >
                      {isRevealed ? "Hide" : "Reveal"}
                    </Button>
                  </div>
                  <div className="flex justify-end pt-2">
                    <Button
                      variant="ghost"
                      className="text-[var(--bad)]"
                      onClick={() => setDeleteTarget(channel)}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Channel"
        description={`Delete "${deleteTarget?.name}"? This channel will stop receiving alerts.`}
        confirmLabel="Delete Channel"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.channel_id)}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
