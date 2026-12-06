import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "./ui/badge";
import { useRuntime } from "../hooks/useRuntime";
import { useAuth } from "../hooks/useAuth";
import { useAccessContext } from "../hooks/useAccessContext";
import { initiateLogin } from "../api/auth";
import { closeAllViewSubscriptions } from "../runtime/viewSubscriptionManager";

function formatElevationRemaining(expiresAt: string | undefined): string | null {
  if (!expiresAt) return null;
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  const remainingSec = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
  if (remainingSec <= 0) return null;
  if (remainingSec >= 60) {
    return `${Math.ceil(remainingSec / 60)}m left`;
  }
  return `${remainingSec}s left`;
}

export function UserMenu() {
  const queryClient = useQueryClient();
  const runtime = useRuntime();
  const { data: user, isLoading } = useAuth();
  const { tenantName, role, isElevated, elevation, impersonating } = useAccessContext();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const logoutMutation = useMutation({
    mutationFn: () => runtime.auth.logout(),
    onSuccess: () => {
      closeAllViewSubscriptions();
      queryClient.clear();
      initiateLogin();
    },
  });

  useEffect(() => {
    if (!menuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    function handlePointerDown(e: MouseEvent) {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [menuOpen]);

  if (isLoading) return null;
  if (!user) {
    return (
      <a href="/v1/auth/login" className="text-xs text-[var(--muted)] hover:text-[var(--text)]">
        Sign in
      </a>
    );
  }

  const remainingLabel = isElevated ? formatElevationRemaining(elevation?.expires_at) : null;

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span
        data-testid="active-org-context"
        className="text-xs text-[var(--muted)]"
        title={`Active organization: ${tenantName} (${role})`}
      >
        {tenantName} · {role}
      </span>
      {impersonating && (
        <Badge tone="warn" data-testid="impersonating-indicator">
          Impersonating: {impersonating}
        </Badge>
      )}
      {isElevated && (
        <span
          role="status"
          data-testid="elevated-access-indicator"
          className="inline-flex items-center gap-1 rounded border border-[var(--warn)] bg-[var(--warn-bg,transparent)] px-2 py-0.5 text-xs font-bold text-[var(--text)]"
        >
          <span>ELEVATED ACCESS</span>
          {elevation?.scope && <span> ({elevation.scope})</span>}
          {remainingLabel && <span className="font-normal"> · {remainingLabel}</span>}
        </span>
      )}
      <div className="relative" ref={menuContainerRef}>
        <button
          type="button"
          className="context-pill inline-flex items-center gap-1 text-xs text-[var(--text)]"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span>{user.email}</span>
          <span aria-hidden="true">▾</span>
        </button>
        {menuOpen && (
          <div
            role="menu"
            aria-label="Account menu"
            className="absolute right-0 top-full z-30 mt-1 min-w-[220px] rounded border border-[var(--border-strong)] bg-[var(--surface)] p-2 text-xs shadow-md"
          >
            <div className="border-b border-[var(--border)] pb-2 mb-2">
              <div className="font-semibold text-[var(--text-strong)]">{user.email}</div>
              <div className="text-[var(--muted)]">
                {tenantName} · {role}
              </div>
              {isElevated && (
                <div className="mt-1 text-[var(--warn)]">
                  Elevated{elevation?.scope ? ` (${elevation.scope})` : ""}
                  {remainingLabel ? ` · ${remainingLabel}` : ""}
                </div>
              )}
            </div>
            <button
              type="button"
              role="menuitem"
              className="w-full rounded px-2 py-1.5 text-left text-[var(--text)] hover:bg-[var(--surface-subtle)]"
              onClick={() => {
                setMenuOpen(false);
                logoutMutation.mutate();
              }}
              disabled={logoutMutation.isPending}
            >
              {logoutMutation.isPending ? "Signing out…" : "Sign out"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
