import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "../../../components/ui/button";
import { CopyableText } from "../../../components/ui/copy-button";
import type { AnyViewConfig, SavedView, SignalKind } from "../../../api/savedViews";
import { useRuntime } from "../../../hooks/useRuntime";

export interface SavedViewsControlProps<T extends AnyViewConfig = AnyViewConfig> {
  tenantId: string;
  signalKind?: SignalKind;
  currentConfig: T;
  onLoad: (config: T) => void;
}

export function SavedViewsControl<T extends AnyViewConfig = AnyViewConfig>({
  tenantId,
  signalKind = "logs",
  currentConfig,
  onLoad,
}: SavedViewsControlProps<T>) {
  const runtime = useRuntime();
  const [isOpen, setIsOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const [isSaving, setIsSaving] = useState(false);
  const [newViewName, setNewViewName] = useState("");
  const [managingViewId, setManagingViewId] = useState<string | null>(null);
  const [newGrantUserId, setNewGrantUserId] = useState("");
  const [newGrantRelation, setNewGrantRelation] = useState<"owner" | "editor" | "viewer">("viewer");
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
        setManagingViewId(null);
        setConfirmDeleteId(null);
      }
    }
    function handleMouseDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setManagingViewId(null);
        setConfirmDeleteId(null);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [isOpen]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["saved-views", tenantId, signalKind],
    queryFn: () => runtime.savedViews.list(tenantId, signalKind),
    enabled: isOpen,
  });
  const views = (data?.items ?? []) as SavedView<T>[];
  const managingView = views.find((v) => v.saved_view_id === managingViewId) ?? null;

  const { data: grantsData } = useQuery({
    queryKey: ["saved-view-grants", tenantId, managingViewId],
    queryFn: () => runtime.savedViews.listGrants(tenantId, managingViewId as string),
    enabled: managingViewId !== null,
  });
  const grants = grantsData?.grants ?? [];

  const createMutation = useMutation({
    mutationFn: (name: string) =>
      runtime.savedViews.create(tenantId, { name, signal_kind: signalKind, config: currentConfig }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["saved-views", tenantId, signalKind] });
      setIsSaving(false);
      setNewViewName("");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (savedViewId: string) => runtime.savedViews.delete(tenantId, savedViewId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["saved-views", tenantId, signalKind] });
    },
  });

  const visibilityMutation = useMutation({
    mutationFn: (view: SavedView<T>) =>
      runtime.savedViews.update(tenantId, view.saved_view_id, {
        name: view.name,
        config: view.config,
        visibility: view.visibility === "private" ? "public" : "private",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["saved-views", tenantId, signalKind] });
    },
  });

  const addGrantMutation = useMutation({
    mutationFn: () =>
      runtime.savedViews.addGrant(
        tenantId,
        managingViewId as string,
        newGrantUserId.trim(),
        newGrantRelation,
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["saved-view-grants", tenantId, managingViewId] });
      setNewGrantUserId("");
    },
  });

  const revokeGrantMutation = useMutation({
    mutationFn: (userId: string) =>
      runtime.savedViews.revokeGrant(tenantId, managingViewId as string, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["saved-view-grants", tenantId, managingViewId] });
    },
  });

  const mutationError =
    createMutation.error ??
    deleteMutation.error ??
    visibilityMutation.error ??
    addGrantMutation.error ??
    revokeGrantMutation.error;

  return (
    <div ref={containerRef} className="relative">
      <Button
        variant="secondary"
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-controls={listId}
        onClick={() => {
          if (isOpen) {
            setManagingViewId(null);
            setConfirmDeleteId(null);
          }
          setIsOpen((v) => !v);
        }}
      >
        Saved Views
      </Button>
      {isOpen && (
        <div
          id={listId}
          className="absolute right-0 z-10 mt-1 w-80 border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg"
        >
          {isError && (
            <div role="alert" className="mb-2 text-xs text-[var(--bad)]">
              {error instanceof Error ? error.message : "Failed to load saved views."}
            </div>
          )}
          {mutationError && (
            <div role="alert" className="mb-2 text-xs text-[var(--bad)]">
              {mutationError instanceof Error ? mutationError.message : "Saved view update failed."}
            </div>
          )}
          <ul className="max-h-72 overflow-y-auto">
            {views.map((view) => (
              <li
                key={view.saved_view_id}
                className="flex flex-col gap-1 border-b border-[var(--border)] py-1 last:border-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    className="flex-1 text-left text-sm hover:text-[var(--brand)]"
                    onClick={() => {
                      onLoad(view.config);
                      setIsOpen(false);
                      setManagingViewId(null);
                    }}
                  >
                    {view.name}
                  </button>
                  <span className="text-[10px] uppercase text-[var(--muted)]">{view.visibility}</span>
                  <button
                    type="button"
                    aria-label={`Manage ${view.name}`}
                    className="text-xs text-[var(--muted)] hover:text-[var(--brand)]"
                    onClick={() =>
                      setManagingViewId(managingViewId === view.saved_view_id ? null : view.saved_view_id)
                    }
                  >
                    Manage
                  </button>
                  {confirmDeleteId === view.saved_view_id ? (
                    <>
                      <button
                        type="button"
                        aria-label={`Confirm delete ${view.name}`}
                        className="text-xs font-semibold text-[var(--bad)] hover:underline"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          deleteMutation.mutate(view.saved_view_id);
                        }}
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        aria-label={`Cancel delete ${view.name}`}
                        className="text-xs text-[var(--muted)] hover:underline"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      aria-label={`Delete ${view.name}`}
                      className="text-xs text-[var(--muted)] hover:text-[var(--bad)]"
                      onClick={() => setConfirmDeleteId(view.saved_view_id)}
                    >
                      Delete
                    </button>
                  )}
                </div>
                {managingViewId === view.saved_view_id && managingView && (
                  <div className="ml-2 flex flex-col gap-2 border-l border-[var(--border)] py-1 pl-2">
                    <Button
                      variant="secondary"
                      disabled={visibilityMutation.isPending}
                      onClick={() => visibilityMutation.mutate(managingView)}
                    >
                      Make {managingView.visibility === "private" ? "Public" : "Private"}
                    </Button>
                    <ul className="flex flex-col gap-1">
                      {grants.map((grant) => (
                        <li key={grant.user_id} className="flex items-center justify-between gap-2 text-xs">
                          <span>
                            <CopyableText value={grant.user_id} label="Copy user id" mono /> ({grant.relation}
                            )
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${grant.user_id}`}
                            className="text-[var(--muted)] hover:text-[var(--bad)]"
                            onClick={() => revokeGrantMutation.mutate(grant.user_id)}
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        placeholder="User ID"
                        aria-label="User ID"
                        value={newGrantUserId}
                        onChange={(e) => setNewGrantUserId(e.target.value)}
                        className="min-w-0 flex-1 border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      />
                      <select
                        aria-label="Relation"
                        value={newGrantRelation}
                        onChange={(e) => setNewGrantRelation(e.target.value as "owner" | "editor" | "viewer")}
                        className="border border-[var(--border)] bg-[var(--surface)] px-1 py-1 text-xs"
                      >
                        <option value="viewer">Viewer</option>
                        <option value="editor">Editor</option>
                        <option value="owner">Owner</option>
                      </select>
                      <Button
                        variant="primary"
                        disabled={!newGrantUserId.trim() || addGrantMutation.isPending}
                        onClick={() => addGrantMutation.mutate()}
                      >
                        Add
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
            {isLoading && <li className="py-1 text-xs text-[var(--muted)]">Loading saved views…</li>}
            {!isLoading && !isError && views.length === 0 && (
              <li className="py-1 text-xs text-[var(--muted)]">No saved views yet.</li>
            )}
          </ul>
          <div className="mt-2 border-t border-[var(--border)] pt-2">
            {isSaving ? (
              <div className="flex flex-col gap-2">
                <label className="text-xs text-[var(--muted)]" htmlFor="saved-view-name">
                  View name
                </label>
                <input
                  id="saved-view-name"
                  type="text"
                  value={newViewName}
                  onChange={(e) => setNewViewName(e.target.value)}
                  className="border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs"
                />
                <Button
                  variant="primary"
                  disabled={!newViewName.trim() || createMutation.isPending}
                  onClick={() => createMutation.mutate(newViewName.trim())}
                >
                  Save
                </Button>
              </div>
            ) : (
              <Button variant="secondary" onClick={() => setIsSaving(true)}>
                Save current view
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
