import { Outlet } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useTheme,
  type ThemePreference,
  type ContrastPreference,
  type PalettePreference,
} from "../lib/theme";
import { useTimeDisplay, TIME_FORMAT_OPTIONS } from "../lib/timeDisplay";
import { GlobalDateRangePicker } from "./GlobalDateRangePicker";
import { UserMenu } from "./UserMenu";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { LoadingState } from "./ui/loading-state";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";
import { useEffect, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useAuth } from "../hooks/useAuth";
import { initiateLogin } from "../api/auth";
import { useTenantSwitch } from "../hooks/useTenantSwitch";
import { TreeNav, type NavTreeItem } from "./TreeNav";
import { isOnboardingComplete } from "../features/onboarding/onboardingState";
import { CommandPalette } from "./ui/command-palette";
import { catalogModule } from "../features/catalog/module";
import { ScopeBar } from "./ScopeBar";
import {
  Home as HomeIcon,
  Database,
  Workflow,
  Network,
  LayoutDashboard,
  BellRing,
  Siren,
  Settings,
  Server,
  HeartPulse,
  Search,
  Users,
  FileBarChart2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "observable.sidebar-collapsed";

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function buildNavTree(showGettingStarted: boolean): NavTreeItem[] {
  const base: NavTreeItem[] = [
    { id: "home", label: "Home", to: "/", exact: true, icon: HomeIcon },
    { id: "service-health", label: "Service Health", to: "/catalog?view=overview", icon: HeartPulse },
    { id: "incidents", label: "Incidents", to: "/incidents", icon: Siren },
    { id: "investigation", label: "Investigation", to: "/traces", exact: true, icon: Search },
    {
      id: "customer-experience",
      label: "Customer Experience",
      to: "/services?focus=experience",
      icon: Users,
    },
    { id: "reporting", label: "Reporting", to: "/catalog?view=review", icon: FileBarChart2 },
    { id: "services", label: "Services", to: "/services", icon: Workflow },
    catalogModule.navigation,
    {
      id: "signals",
      label: "Signals",
      icon: Network,
      children: [
        { id: "traces", label: "Traces", to: "/traces" },
        { id: "logs", label: "Logs", to: "/logs" },
        { id: "metrics", label: "Metrics", to: "/metrics" },
        { id: "change-events", label: "Change Events", to: "/change-events" },
      ],
    },
    { id: "infrastructure", label: "Infrastructure", to: "/infrastructure", icon: Server },
    { id: "dashboards", label: "Dashboards", to: "/dashboards", icon: LayoutDashboard },
    { id: "alerts", label: "Alerts & SLOs", to: "/alerts", icon: BellRing },
    { id: "workbench", label: "Workbench", to: "/workbench", icon: Database },
    {
      id: "admin",
      label: "Administration",
      icon: Settings,
      children: [
        { id: "admin-overview", label: "Overview", to: "/admin", exact: true },
        { id: "admin-members", label: "Members", to: "/admin/members" },
        { id: "admin-fleet", label: "Fleet management", to: "/admin/fleet" },
        { id: "admin-identity", label: "Identity", to: "/admin/identity" },
        { id: "setup-ingest", label: "Ingest", to: "/setup", exact: true },
        { id: "setup-llm", label: "LLM", to: "/setup/llm" },
        { id: "setup-tokens", label: "Tokens", to: "/setup/tokens" },
      ],
    },
  ];
  if (showGettingStarted) {
    return [{ id: "getting-started", label: "Getting Started ✦", to: "/getting-started" }, ...base];
  }
  return base;
}

const themeOptions: { label: string; value: ThemePreference }[] = [
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
  { label: "Sys", value: "system" },
];

const contrastOptions: { label: string; value: ContrastPreference }[] = [
  { label: "Default", value: "default" },
  { label: "More", value: "more" },
];

const paletteOptions: { label: string; value: PalettePreference }[] = [
  { label: "Designed", value: "designed" },
  { label: "Slate Indigo", value: "slate-indigo" },
  { label: "Obsidian Blue", value: "obsidian-blue" },
  { label: "Deep Charcoal", value: "charcoal-primer" },
];

export function AppShell() {
  const {
    preference,
    setPreference,
    contrastPreference,
    setContrastPreference,
    palettePreference,
    setPalettePreference,
  } = useTheme();
  const { format, setFormat } = useTimeDisplay();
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

  if (isAuthRoute) {
    return (
      <main className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <Outlet />
      </main>
    );
  }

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

        <div className="sidebar-footer">
          <div className="field-label">Theme</div>
          <select
            aria-label="Theme preference"
            className="themed-select"
            value={preference}
            onChange={(e) => setPreference(e.target.value as ThemePreference)}
          >
            {themeOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="field-label">Contrast</div>
          <select
            aria-label="Contrast preference"
            className="themed-select"
            value={contrastPreference}
            onChange={(e) => setContrastPreference(e.target.value as ContrastPreference)}
          >
            {contrastOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="field-label">Palette</div>
          <select
            aria-label="Color palette"
            className="themed-select"
            value={palettePreference}
            onChange={(e) => setPalettePreference(e.target.value as PalettePreference)}
          >
            {paletteOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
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
            <div className="topbar-title">Platform</div>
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
                Ctrl+K
              </kbd>
            </button>
            <GlobalDateRangePicker />
            <select
              aria-label="Time display format"
              className="context-pill themed-select"
              value={format}
              onChange={(e) => setFormat(e.target.value as typeof format)}
            >
              {TIME_FORMAT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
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
