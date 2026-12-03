import { useEffect, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useGlobalDateRange, PRESET_OPTIONS } from "../hooks/useGlobalDateRange";
import { useTenantContext } from "../hooks/useTenantContext";

const RETURN_TO_KEY = "observable.returnTo";
const TRAIL_KEY = "observable.investigationTrail";
const RECENT_KEY = "observable.recentEntries";
const MAX_TRAIL_STEPS = 8;
const MAX_RECENT_ENTRIES = 8;

export interface InvestigationStep {
  pathAndSearch: string;
  label: string;
  service?: string | null;
  environment?: string | null;
  preset?: string | null;
}

export interface RecentEntry {
  pathAndSearch: string;
  label: string;
  kind: "service" | "incident" | "investigation" | "dashboard";
  updatedAt: number;
}

export function saveReturnContext(pathAndSearch: string) {
  try {
    sessionStorage.setItem(RETURN_TO_KEY, pathAndSearch);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function readReturnContext(): string | null {
  try {
    return sessionStorage.getItem(RETURN_TO_KEY);
  } catch {
    return null;
  }
}

export function readInvestigationTrail(): InvestigationStep[] {
  try {
    const raw = sessionStorage.getItem(TRAIL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function pushInvestigationStep(step: InvestigationStep): InvestigationStep[] {
  const existing = readInvestigationTrail();
  const last = existing[existing.length - 1];
  if (last && last.pathAndSearch === step.pathAndSearch) {
    return existing;
  }

  const stepPathname = step.pathAndSearch.split("?")[0];
  const existingIdx = existing.findIndex((s) => s.pathAndSearch === step.pathAndSearch);

  let next: InvestigationStep[];
  if (existingIdx >= 0) {
    // Navigating back to an earlier step already in the trail: drop
    // everything recorded after it rather than appending a duplicate.
    next = existing.slice(0, existingIdx + 1);
  } else if (last && last.pathAndSearch.split("?")[0] === stepPathname) {
    // A route transition can re-render the scope bar more than once before
    // the URL settles (e.g. query params getting normalized), producing the
    // same destination with a slightly different search string across
    // renders. Matching on pathname rather than label keeps this from
    // collapsing genuinely distinct visits that happen to share a label
    // (e.g. two different dashboards both labeled "Dashboards").
    next = [...existing.slice(0, -1), step];
  } else {
    next = [...existing, step].slice(-MAX_TRAIL_STEPS);
  }

  try {
    sessionStorage.setItem(TRAIL_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return next;
}

export function clearInvestigationTrail() {
  try {
    sessionStorage.removeItem(TRAIL_KEY);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function readRecentEntries(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordRecentEntry(entry: Omit<RecentEntry, "updatedAt">): RecentEntry[] {
  const next: RecentEntry[] = [
    { ...entry, updatedAt: Date.now() },
    ...readRecentEntries().filter((e) => e.pathAndSearch !== entry.pathAndSearch),
  ].slice(0, MAX_RECENT_ENTRIES);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return next;
}

export function describeRouteLabel(pathname: string, activeService: string | null): string {
  if (pathname === "/" || pathname === "") return "Overview";
  if (pathname.startsWith("/services/")) {
    return activeService ? `Service: ${activeService}` : "Service Detail";
  }
  if (pathname.startsWith("/services")) return "Services";
  if (pathname.startsWith("/incidents/")) {
    const id = decodeURIComponent(pathname.replace("/incidents/", "").split("/")[0] || "");
    return id ? `Incident: ${id}` : "Incident";
  }
  if (pathname.startsWith("/incidents")) return "Incidents";
  if (pathname.startsWith("/traces/")) return "Trace Detail";
  if (pathname.startsWith("/traces")) return "Traces";
  if (pathname.startsWith("/logs")) return "Logs";
  if (pathname.startsWith("/metrics")) return "Metrics";
  if (pathname.startsWith("/dashboards/")) return "Dashboard Detail";
  if (pathname.startsWith("/dashboards")) return "Dashboards";
  if (pathname.startsWith("/alerts/")) return "Alert Rule Detail";
  if (pathname.startsWith("/alerts")) return "Alerts";
  if (pathname.startsWith("/catalog")) return "Service Catalog";
  if (pathname.startsWith("/workbench")) return "Workbench";
  if (pathname.startsWith("/nlq")) return "NLQ";
  if (pathname.startsWith("/getting-started")) return "Getting Started";
  if (pathname.startsWith("/change-events")) return "Change Events";
  if (pathname.startsWith("/infrastructure/")) return "Infrastructure Detail";
  if (pathname.startsWith("/infrastructure")) return "Infrastructure";
  if (pathname.startsWith("/service-overview")) return "Services";
  if (pathname.startsWith("/setup/llm")) return "Setup: LLM";
  if (pathname.startsWith("/setup/tokens")) return "Setup: Tokens";
  if (pathname.startsWith("/setup")) return "Setup";
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    const section = pathname.replace("/admin", "").replace(/^\//, "").split("/")[0];
    if (!section) return "Admin";
    return `Admin: ${section.charAt(0).toUpperCase()}${section.slice(1)}`;
  }
  return pathname.replace(/^\//, "") || "Overview";
}

function formatTimePeriod(preset: string, fromMs: number, toMs: number, hasCustomRange: boolean): string {
  if (!hasCustomRange) {
    const opt = PRESET_OPTIONS.find((p) => p.value === preset);
    if (opt) return opt.label;
  }
  const from = new Date(fromMs).toISOString().slice(11, 16);
  const to = new Date(toMs).toISOString().slice(11, 16);
  return `${from}–${to} UTC`;
}

function activeServiceFromPath(pathname: string, params: URLSearchParams): string | null {
  const fromParam = params.get("service")?.trim() || params.get("selected")?.trim();
  if (fromParam) return fromParam;
  const match = pathname.match(/^\/(?:services|catalog\/services)\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function activeFiltersFromParams(params: URLSearchParams): Array<[string, string]> {
  // "state" is deliberately excluded: on /workbench it carries an opaque
  // base64-encoded notebook payload, and on /auth/callback it's the OAuth
  // CSRF token -- neither is a human-readable filter, and the scope bar has
  // no per-route way to tell those apart from a semantic filter value
  // another page might use the same key for.
  const keys = ["status", "q", "scope", "sort", "severity", "env"] as const;
  const out: Array<[string, string]> = [];
  for (const key of keys) {
    const val = params.get(key)?.trim();
    if (val) out.push([key, val]);
  }
  return out;
}

export function ScopeBar() {
  const location = useLocation();
  const { tenantName, environment } = useTenantContext();
  const { preset, fromMs, toMs } = useGlobalDateRange();

  const rawSearch =
    typeof (location as { searchStr?: unknown }).searchStr === "string"
      ? ((location as { searchStr: string }).searchStr)
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  const params = new URLSearchParams(rawSearch);
  const hasCustomRange = params.has("from") && params.has("to");
  const periodLabel = formatTimePeriod(preset ?? "1h", fromMs, toMs, hasCustomRange);
  const activeService = activeServiceFromPath(location.pathname || "/", params);
  const envLabel = params.get("env")?.trim() || environment || "All envs";
  const filters = activeFiltersFromParams(params).filter(([k]) => k !== "env");

  const currentPathAndSearch = `${location.pathname || "/"}${rawSearch.startsWith("?") || !rawSearch ? rawSearch : `?${rawSearch}`}`;
  const currentLabel = describeRouteLabel(location.pathname || "/", activeService);

  const [trail, setTrail] = useState<InvestigationStep[]>(() => readInvestigationTrail());
  useEffect(() => {
    setTrail(
      pushInvestigationStep({
        pathAndSearch: currentPathAndSearch,
        label: currentLabel,
        service: activeService,
        environment: envLabel,
        preset: periodLabel,
      }),
    );
  }, [currentPathAndSearch, currentLabel, activeService, envLabel, periodLabel]);

  const previousStep = trail.length > 1 ? trail[trail.length - 2] : null;

  return (
    <div
      role="region"
      aria-label="Active scope"
      data-testid="global-scope-bar"
      className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface-1)] px-4 py-1.5 text-xs text-[var(--muted)]"
    >
      <span className="font-semibold uppercase tracking-wider text-[10px]">Scope</span>
      <span className="rounded border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
        Tenant: <strong>{tenantName}</strong>
      </span>
      <span className="rounded border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
        Environment: <strong>{envLabel}</strong>
      </span>
      <span className="rounded border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
        Period: <strong>{periodLabel}</strong>
      </span>
      {activeService && (
        <span className="rounded border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
          Service: <strong>{activeService}</strong>
        </span>
      )}
      <span className="rounded border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
        Filters:{" "}
        <strong>
          {filters.length > 0 ? filters.map(([k, v]) => `${k}=${v}`).join(", ") : "None"}
        </strong>
      </span>
      {trail.length > 0 && (
        <nav
          aria-label="Investigation path"
          data-testid="investigation-trail"
          className="ml-auto flex flex-wrap items-center gap-1.5"
        >
          {previousStep && (
            <a
              href={previousStep.pathAndSearch}
              data-testid="investigation-back-link"
              className="rounded border border-[var(--border)] px-2 py-0.5 font-medium text-[var(--brand)] hover:underline"
            >
              ← Back to {previousStep.label}
            </a>
          )}
          <ol className="flex flex-wrap items-center gap-1 text-[11px]">
            {trail.map((step, idx) => {
              const isCurrent = idx === trail.length - 1;
              return (
                <li key={step.pathAndSearch} className="flex items-center gap-1">
                  {idx > 0 && <span aria-hidden="true">/</span>}
                  {isCurrent ? (
                    <span aria-current="page" className="font-semibold text-[var(--text)]">
                      {step.label}
                    </span>
                  ) : (
                    <a
                      href={step.pathAndSearch}
                      className="text-[var(--brand)] hover:underline"
                    >
                      {step.label}
                    </a>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      )}
    </div>
  );
}
