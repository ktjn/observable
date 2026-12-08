import { Outlet, useLocation } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GlobalDateRangePicker } from "./GlobalDateRangePicker";
import { UserMenu } from "./UserMenu";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { LoadingState } from "./ui/loading-state";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";
import { useEffect, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { initiateLogin } from "../api/auth";
import { useTenantSwitch } from "../hooks/useTenantSwitch";
import { TreeNav, type NavTreeItem } from "./TreeNav";
import { isOnboardingComplete } from "../features/onboarding/onboardingState";
import { CommandPalette } from "./ui/command-palette";
import { ScopeBar, describeRouteLabel } from "./ScopeBar";
import { buildNavTree } from "../runtime/navRegistry";
import { Search, Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "observable.sidebar-collapsed";

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function AppShell() {
  const { tenantId, environment, setTenant, setEnvironment } = useTenantContext();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const switchToTenant = useTenantSwitch();
  const isPlayground = import.meta.env.VITE_OBSERVABLE_RUNTIME === "playground";

  async function handleResetPlayground() {
    setResetting(true);
    try {
      // Dynamically imported (not a static import): engineClient statically
      // references a Worker URL, which Vite's dep scanner eagerly resolves
      // at import time — see the identical reasoning in playgroundRuntime.ts.
      const { resetPlayground } = await import("../playground/engineClient");
      await resetPlayground();
      await queryClient.invalidateQueries();
    } finally {
      setResetting(false);
      setConfirmResetOpen(false);
    }
  }

  const { data: tenantsData } = useQuery({
    queryKey: ["tenants"],
    queryFn: runtime.tenants.list,
  });

  const { data: environmentsData } = useQuery({
    queryKey: ["environments", tenantId],
    queryFn: () => runtime.tenants.listEnvironments(tenantId),
    enabled: !!tenantId,
  });

  const tenants = tenantsData?.tenants ?? [];
  const environments = environmentsData?.environments ?? [];

  const { data: user, isLoading: authLoading } = useAuth();
  const location = useLocation();

  const [navTree, setNavTree] = useState<NavTreeItem[]>(() => buildNavTree(!isOnboardingComplete()));

  // biome-ignore lint/correctness/useExhaustiveDependencies: location.pathname is the trigger, not a capture: isOnboardingComplete() reads storage, so the tree must rebuild on navigation
  useEffect(() => {
    setNavTree(buildNavTree(!isOnboardingComplete()));
  }, [location.pathname]);

  const isAuthRoute = /^\/(login|auth\/callback)$/.test(location.pathname);

  useEffect(() => {
    if (!authLoading && !user && !isAuthRoute) {
      initiateLogin();
    }
  }, [authLoading, user, isAuthRoute]);

  // After login, sync the UI tenant context with the server-authoritative active
  // tenant on the session (if valid), or fall back to the first available tenant.
  useEffect(() => {
    const available = tenantsData?.tenants;
    if (!user || !available || available.length === 0) return;
    const serverTenant = user.active_tenant_id
      ? available.find((t) => t.id === user.active_tenant_id)
      : undefined;
    if (serverTenant && serverTenant.id !== tenantId) {
      setTenant({ id: serverTenant.id, name: serverTenant.name });
      return;
    }
    const isValid = available.some((t) => t.id === tenantId);
    if (!isValid) {
      setTenant({ id: available[0].id, name: available[0].name });
    }
  }, [user, tenantsData, tenantId, setTenant]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (e.key === "Escape" && mobileNavOpen) {
        setMobileNavOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [mobileNavOpen]);

  function toggleSidebarCollapse() {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
      } catch {
        return next;
      }
      return next;
    });
  }

  if (isAuthRoute) {
    return (
      <main className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <Outlet />
      </main>
    );
  }

  const rawSearch =
    typeof (location as { searchStr?: unknown }).searchStr === "string"
      ? (location as { searchStr: string }).searchStr
      : "";
  const searchParams = new URLSearchParams(rawSearch);
  const serviceMatch = (location.pathname || "/").match(/^\/(?:services|catalog\/services)\/([^/]+)/);
  const activeService =
    searchParams.get("service")?.trim() ||
    searchParams.get("selected")?.trim() ||
    (serviceMatch ? decodeURIComponent(serviceMatch[1]) : null);
  const pageTitle = describeRouteLabel(location.pathname || "/", activeService);
  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

  return (
    <div className={`app-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      {mobileNavOpen && (
        <button
          type="button"
          className="mobile-nav-backdrop"
          aria-label="Close navigation menu"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      <aside className={`sidebar${mobileNavOpen ? " mobile-open" : ""}`} aria-label="Application sidebar">
        <div className="brand-lockup">
          <div className="brand-mark">OBSERVABLE</div>
        </div>

        <TreeNav items={navTree} onNavigate={() => setMobileNavOpen(false)} />
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="context-pill sidebar-collapse-toggle"
              aria-label="Toggle navigation sidebar"
              aria-expanded={!sidebarCollapsed}
              onClick={toggleSidebarCollapse}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen size={14} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={14} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="context-pill mobile-nav-toggle"
              aria-label="Toggle navigation menu"
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              <Menu size={14} aria-hidden="true" />
            </button>
            <div className="topbar-title">{pageTitle}</div>
          </div>
          <fieldset className="m-0 min-w-0 border-0 p-0 topbar-controls" aria-label="Global context">
            <button
              type="button"
              className="context-pill inline-flex items-center gap-1.5"
              aria-label="Open command palette"
              onClick={() => setPaletteOpen(true)}
            >
              <Search size={12} aria-hidden="true" />
              <span>Search…</span>
              <kbd className="rounded border border-[var(--border)] px-1 font-mono text-[9px] text-[var(--muted)]">
                {isMac ? "⌘K" : "Ctrl+K"}
              </kbd>
            </button>
            <GlobalDateRangePicker />
            <select
              aria-label="Tenant"
              className="context-pill themed-select"
              value={tenantId}
              onChange={async (e) => {
                const selected = tenants.find((t) => t.id === e.target.value);
                if (!selected) return;
                await switchToTenant({ id: selected.id, name: selected.name });
              }}
            >
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Environment"
              className="context-pill themed-select"
              value={environment ?? ""}
              onChange={(e) => {
                setEnvironment(e.target.value === "" ? null : e.target.value);
              }}
            >
              <option value="">All envs</option>
              {environments.map((env) => (
                <option key={env.environment} value={env.environment}>
                  {env.environment}
                </option>
              ))}
            </select>
            {isPlayground && (
              <Button
                variant="secondary"
                className="context-pill"
                onClick={() => setConfirmResetOpen(true)}
                disabled={resetting}
              >
                {resetting ? "Resetting…" : "Reset playground"}
              </Button>
            )}
            <UserMenu />
          </fieldset>
        </header>

        <ConfirmDialog
          open={confirmResetOpen}
          title="Reset Playground"
          description="Reset the playground? All local data will be wiped and regenerated."
          confirmLabel="Reset Playground"
          cancelLabel="Cancel"
          variant="destructive"
          isPending={resetting}
          onConfirm={handleResetPlayground}
          onCancel={() => setConfirmResetOpen(false)}
        />

        {isPlayground && (
          <div className="playground-banner" role="note">
            Playground mode — all data is synthetic and generated locally in your browser. This is not
            connected to any backend and does not reflect production behavior.
          </div>
        )}

        <ScopeBar />

        <main className="content-shell">
          {isAuthRoute || user ? <Outlet /> : <LoadingState>Checking session…</LoadingState>}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        tenantId={tenantId}
        runtime={runtime}
      />
    </div>
  );
}
