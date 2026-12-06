import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { ConfirmDialog } from "../components/ui/confirm-dialog";
import { ErrorState } from "../components/ui/error-state";
import { Panel } from "../components/ui/panel";
import { CopyButton } from "../components/ui/copy-button";
import type { TokenRecord, CreateTokenRequest } from "../api/tokens";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

export default function SetupTokensPage() {
  const qc = useQueryClient();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["tokens", tenantId],
    queryFn: () => runtime.tokens.list(tenantId),
  });

  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState("");
  const [newPlaintext, setNewPlaintext] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    type: "revoke" | "delete" | "renew";
    token: TokenRecord;
  } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const knownEnvs = Array.from(
    new Set(
      (data?.tokens ?? [])
        .filter((t) => !t.revoked)
        .map((t) => t.environment)
        .filter(Boolean),
    ),
  ).sort();

  const createMutation = useMutation({
    mutationFn: (body: CreateTokenRequest) => runtime.tokens.create(tenantId, body),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["tokens", tenantId] });
      setNewPlaintext(res.plaintext);
      setShowForm(false);
      setName("");
      setEnvironment("");
      setFormError(null);
    },
    onError: () => setFormError("Failed to create token. Please try again."),
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => runtime.tokens.revoke(tenantId, id),
    onSuccess: () => {
      setActionError(null);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: ["tokens", tenantId] });
    },
    onError: (err) => {
      setConfirmAction(null);
      setActionError(err instanceof Error ? err.message : "Failed to revoke token.");
    },
  });

  const renewMutation = useMutation({
    mutationFn: (id: string) => runtime.tokens.renew(tenantId, id),
    onSuccess: (res) => {
      setActionError(null);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: ["tokens", tenantId] });
      setNewPlaintext(res.plaintext);
    },
    onError: (err) => {
      setConfirmAction(null);
      setActionError(err instanceof Error ? err.message : "Failed to renew token.");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (id: string) => runtime.tokens.restore(tenantId, id),
    onSuccess: () => {
      setActionError(null);
      void qc.invalidateQueries({ queryKey: ["tokens", tenantId] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Failed to restore token.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => runtime.tokens.delete(tenantId, id),
    onSuccess: () => {
      setActionError(null);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: ["tokens", tenantId] });
    },
    onError: (err) => {
      setConfirmAction(null);
      setActionError(err instanceof Error ? err.message : "Failed to delete token.");
    },
  });

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !environment.trim()) {
      setFormError("Name and environment are required.");
      return;
    }
    createMutation.mutate({ name: name.trim(), environment: environment.trim() });
  }

  function handleShowForm() {
    setShowForm(true);
    setFormError(null);
    setTimeout(() => nameRef.current?.focus(), 50);
  }

  return (
    <section className="page-stack" aria-labelledby="setup-tokens-heading">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Setup</div>
          <h1 id="setup-tokens-heading">Ingestion tokens</h1>
        </div>
      </div>

      <Panel eyebrow="Credentials" title="Ingestion tokens">
        <p className="mb-4 text-sm text-[var(--text-muted)]">
          Each token binds a client to a tenant and environment. The ingest gateway resolves the environment
          from the token — clients need no additional configuration.
        </p>

        {newPlaintext && (
          <div
            className="mb-4 rounded border border-[var(--border)] bg-[var(--surface-raised)] p-3"
            role="alert"
          >
            <p className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
              Token value — copy it now. It will not be shown again.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all text-xs">{newPlaintext}</code>
              <CopyButton value={newPlaintext} label="Copy token" visibility="always" size="sm" />
              <Button variant="ghost" onClick={() => setNewPlaintext(null)}>
                Dismiss
              </Button>
            </div>
          </div>
        )}

        {showForm && (
          <form onSubmit={handleCreate} className="mb-4 flex flex-wrap items-end gap-2">
            <datalist id="env-list">
              {knownEnvs.map((e) => (
                <option key={e} value={e} />
              ))}
            </datalist>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="token-name">
                Name
              </label>
              <input
                id="token-name"
                ref={nameRef}
                className="select-input"
                placeholder="e.g. shop-api staging"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium" htmlFor="token-env">
                Environment
              </label>
              <input
                id="token-env"
                className="select-input"
                list="env-list"
                placeholder="e.g. production"
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
                autoComplete="off"
              />
            </div>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Creating…" : "Create token"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setShowForm(false);
                setFormError(null);
              }}
            >
              Cancel
            </Button>
            {formError && <p className="w-full text-xs text-[var(--status-danger)]">{formError}</p>}
          </form>
        )}

        {!showForm && (
          <Button variant="secondary" className="mb-4" onClick={handleShowForm}>
            + New token
          </Button>
        )}

        {actionError && (
          <div role="alert" className="mb-4 text-sm font-semibold text-[var(--bad)]">
            {actionError}
          </div>
        )}

        {isLoading ? (
          <p className="text-sm text-[var(--text-muted)]">Loading tokens…</p>
        ) : isError ? (
          <ErrorState
            title="Failed to load tokens"
            description={error instanceof Error ? error.message : undefined}
            onRetry={() => refetch()}
          />
        ) : (
          <TokenTable
            tokens={data?.tokens ?? []}
            onRevoke={(token) => setConfirmAction({ type: "revoke", token })}
            revoking={revokeMutation.isPending ? revokeMutation.variables : undefined}
            onRenew={(token) => setConfirmAction({ type: "renew", token })}
            renewing={renewMutation.isPending ? renewMutation.variables : undefined}
            onRestore={(id) => restoreMutation.mutate(id)}
            restoring={restoreMutation.isPending ? restoreMutation.variables : undefined}
            onDelete={(token) => setConfirmAction({ type: "delete", token })}
            deleting={deleteMutation.isPending ? deleteMutation.variables : undefined}
          />
        )}
      </Panel>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.type === "delete"
            ? "Delete Token"
            : confirmAction?.type === "renew"
              ? "Renew Token"
              : "Revoke Token"
        }
        description={
          confirmAction?.type === "delete"
            ? `Permanently delete token "${confirmAction.token.name}"? This cannot be undone.`
            : confirmAction?.type === "renew"
              ? `Rotate token "${confirmAction.token.name}"? The current token will stop working immediately and a new secret will be generated.`
              : `Revoke token "${confirmAction?.token.name}"? You can restore it later from the token table.`
        }
        confirmLabel={
          confirmAction?.type === "delete"
            ? "Delete Token"
            : confirmAction?.type === "renew"
              ? "Renew Token"
              : "Revoke Token"
        }
        cancelLabel="Cancel"
        variant="destructive"
        isPending={
          confirmAction?.type === "delete"
            ? deleteMutation.isPending
            : confirmAction?.type === "renew"
              ? renewMutation.isPending
              : revokeMutation.isPending
        }
        onConfirm={() => {
          if (!confirmAction) return;
          if (confirmAction.type === "delete") {
            deleteMutation.mutate(confirmAction.token.id);
          } else if (confirmAction.type === "renew") {
            renewMutation.mutate(confirmAction.token.id);
          } else {
            revokeMutation.mutate(confirmAction.token.id);
          }
        }}
        onCancel={() => setConfirmAction(null)}
      />
    </section>
  );
}

interface TokenTableProps {
  tokens: TokenRecord[];
  onRevoke: (token: TokenRecord) => void;
  revoking?: string;
  onRenew: (token: TokenRecord) => void;
  renewing?: string;
  onRestore: (id: string) => void;
  restoring?: string;
  onDelete: (token: TokenRecord) => void;
  deleting?: string;
}

function TokenTable({
  tokens,
  onRevoke,
  revoking,
  onRenew,
  renewing,
  onRestore,
  restoring,
  onDelete,
  deleting,
}: TokenTableProps) {
  if (tokens.length === 0) {
    return <p className="text-sm text-[var(--text-muted)]">No tokens registered.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--border)] text-left text-xs font-medium text-[var(--text-muted)]">
            <th className="py-2 pr-4">Name</th>
            <th className="py-2 pr-4">Environment</th>
            <th className="py-2 pr-4">Created</th>
            <th className="py-2 pr-4">Status</th>
            <th className="py-2" />
          </tr>
        </thead>
        <tbody>
          {tokens.map((t) => (
            <tr key={t.id} className="border-b border-[var(--border)]">
              <td className="py-2 pr-4 font-medium">{t.name}</td>
              <td className="py-2 pr-4">
                <code className="text-xs">
                  {t.environment || <em className="text-[var(--text-muted)]">—</em>}
                </code>
              </td>
              <td className="py-2 pr-4 text-xs text-[var(--text-muted)]">
                {new Date(t.created_at).toLocaleDateString()}
              </td>
              <td className="py-2 pr-4">
                <Badge tone={t.revoked ? "neutral" : "good"}>{t.revoked ? "Revoked" : "Active"}</Badge>
              </td>
              <td className="py-2">
                {!t.revoked ? (
                  <div className="flex gap-1">
                    <Button variant="ghost" disabled={renewing === t.id} onClick={() => onRenew(t)}>
                      {renewing === t.id ? "Renewing…" : "Renew"}
                    </Button>
                    <Button variant="ghost" disabled={revoking === t.id} onClick={() => onRevoke(t)}>
                      {revoking === t.id ? "Revoking…" : "Revoke"}
                    </Button>
                  </div>
                ) : (
                  <div className="flex gap-1">
                    <Button variant="ghost" disabled={restoring === t.id} onClick={() => onRestore(t.id)}>
                      {restoring === t.id ? "Restoring…" : "Restore"}
                    </Button>
                    <Button variant="ghost" disabled={deleting === t.id} onClick={() => onDelete(t)}>
                      {deleting === t.id ? "Deleting…" : "Delete"}
                    </Button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
