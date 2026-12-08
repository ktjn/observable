import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "./ui/badge";
import { useRuntime } from "../hooks/useRuntime";
import { useAuth } from "../hooks/useAuth";
import { useAccessContext } from "../hooks/useAccessContext";
import { initiateLogin } from "../api/auth";
import { closeAllViewSubscriptions } from "../runtime/viewSubscriptionManager";
import {
  useTheme,
  type ThemePreference,
  type ContrastPreference,
  type PalettePreference,
} from "../lib/theme";
import { useTimeDisplay, TIME_FORMAT_OPTIONS, type TimeFormat } from "../lib/timeDisplay";

const THEME_OPTIONS: { label: string; value: ThemePreference }[] = [
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
  { label: "Sys", value: "system" },
];

const CONTRAST_OPTIONS: { label: string; value: ContrastPreference }[] = [
  { label: "Default", value: "default" },
  { label: "More", value: "more" },
];

const PALETTE_OPTIONS: { label: string; value: PalettePreference }[] = [
  { label: "Designed", value: "designed" },
  { label: "Slate Indigo", value: "slate-indigo" },
  { label: "Obsidian Blue", value: "obsidian-blue" },
  { label: "Deep Charcoal", value: "charcoal-primer" },
];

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
  const {
    preference,
    setPreference,
    contrastPreference,
    setContrastPreference,
    palettePreference,
    setPalettePreference,
  } = useTheme();
  const { format, setFormat } = useTimeDisplay();
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [, setElevationTick] = useState(0);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const logoutMutation = useMutation({
    mutationFn: () => runtime.auth.logout(),
    onSuccess: () => {
      setLogoutError(null);
      closeAllViewSubscriptions();
      queryClient.clear();
      initiateLogin();
    },
    onError: (err) => {
      setLogoutError(err instanceof Error ? err.message : "Failed to sign out. Please try again.");
    },
  });

  useEffect(() => {
    if (!isElevated || !elevation?.expires_at) return;
    const expiresMs = Date.parse(elevation.expires_at);
    if (!Number.isFinite(expiresMs)) return;
    const remainingMs = expiresMs - Date.now();
    if (remainingMs <= 0) return;
    const intervalMs = remainingMs < 60_000 ? 1000 : 15_000;
    const timer = window.setInterval(() => {
      setElevationTick((t) => t + 1);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isElevated, elevation?.expires_at]);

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
          aria-label={user.email ? `Account menu for ${user.email}` : "Account menu"}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span>{user.email || "Account"}</span>
          <span aria-hidden="true">▾</span>
        </button>
        {menuOpen && (
          <div
            role="menu"
            aria-label="Account menu"
            className="absolute right-0 top-full z-30 mt-1 min-w-[240px] rounded border border-[var(--border-strong)] bg-[var(--surface)] p-2.5 text-xs shadow-md"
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
            <div className="grid gap-1.5 border-b border-[var(--border)] pb-2 mb-2">
              <div className="field-label">Preferences</div>
              <label className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted)]">Theme</span>
                <select
                  aria-label="Theme preference"
                  className="themed-select w-32"
                  value={preference}
                  onChange={(e) => setPreference(e.target.value as ThemePreference)}
                >
                  {THEME_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted)]">Contrast</span>
                <select
                  aria-label="Contrast preference"
                  className="themed-select w-32"
                  value={contrastPreference}
                  onChange={(e) => setContrastPreference(e.target.value as ContrastPreference)}
                >
                  {CONTRAST_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted)]">Palette</span>
                <select
                  aria-label="Color palette"
                  className="themed-select w-32"
                  value={palettePreference}
                  onChange={(e) => setPalettePreference(e.target.value as PalettePreference)}
                >
                  {PALETTE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted)]">Time</span>
                <select
                  aria-label="Time display format"
                  className="themed-select w-32"
                  value={format}
                  onChange={(e) => setFormat(e.target.value as TimeFormat)}
                >
                  {TIME_FORMAT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {logoutError && (
              <div role="alert" className="mb-2 text-[var(--bad)]">
                {logoutError}
              </div>
            )}
            <button
              type="button"
              role="menuitem"
              className="w-full rounded px-2 py-1.5 text-left text-[var(--text)] hover:bg-[var(--surface-subtle)]"
              onClick={() => {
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
