import { createRouter, createRoute, createRootRoute, createHashHistory } from "@tanstack/react-router";
import { AppShell } from "./components/AppShell";
import HomePage from "./pages/HomePage";
import AdminPage from "./pages/AdminPage";
import AdminFleetPage from "./pages/AdminFleetPage";
import AdminMembersPage from "./pages/AdminMembersPage";
import InfrastructureDetailPage from "./pages/InfrastructureDetailPage";
import InfrastructureInventoryPage from "./pages/InfrastructureInventoryPage";
import { AlertsPage } from "./features/alerts/AlertsPage";
import { AlertRuleDetailPage } from "./features/alerts/AlertRuleDetailPage";
import { IncidentsPage } from "./features/incidents/IncidentsPage";
import { IncidentDetailPage } from "./features/incidents/IncidentDetailPage";
import ServiceDetailPage from "./pages/ServiceDetailPage";
import ServicesPage from "./pages/ServicesPage";
import SetupPage from "./pages/SetupPage";
import SetupLlmPage from "./pages/SetupLlmPage";
import SetupTokensPage from "./pages/SetupTokensPage";
import TraceSearch from "./pages/TraceSearch";
import TraceComparePage from "./pages/TraceComparePage";
import TraceDetailPage from "./pages/TraceDetailPage";
import LogSearch from "./pages/LogSearch";
import MetricsSearch from "./pages/MetricsSearch";
import DashboardsPage from "./pages/DashboardsPage";
import DashboardDetailPage from "./pages/DashboardDetailPage";
import QueryWorkbenchPage from "./pages/QueryWorkbenchPage";
import LoginPage from "./pages/LoginPage";
import AuthCallbackPage from "./pages/AuthCallbackPage";
import IdentitySettingsPage from "./pages/IdentitySettingsPage";
import OnboardingPage from "./pages/OnboardingPage";
import ChangeEventsPage from "./features/changeEvents/ChangeEventsPage";
import { lazy } from "react";
import { catalogModule } from "./features/catalog/module";

const IS_PLAYGROUND = import.meta.env.VITE_OBSERVABLE_RUNTIME === "playground";
// Lazy-loaded (not a static import): PlaygroundSpike pulls in the playground
// worker, which statically references @duckdb/duckdb-wasm. A static import
// here would drag that whole module graph into every test/page that imports
// this router file, including production (non-playground) ones.
const PlaygroundSpike = lazy(() => import("./pages/PlaygroundSpike"));
// Lazy for the same reason: the read-only view-subscription harness pulls in the
// playground SSE fake, which production builds have no use for.
const PlaygroundViewSubscriptions = lazy(() => import("./pages/PlaygroundViewSubscriptions"));
// Lazy for the same reason: the self-telemetry harness pulls in the
// playground engine worker, which production builds have no use for.
const PlaygroundSelfTelemetry = lazy(() => import("./pages/PlaygroundSelfTelemetry"));

export type Preset = "5m" | "15m" | "30m" | "1h" | "3h" | "12h" | "24h" | "7d" | "30d";
export const DEFAULT_PRESET: Preset = "1h";

export type CompareMode = "prev" | "prev_day" | "prev_week" | "custom";

export type RootSearch = {
  preset?: Preset;
  from?: number;
  to?: number;
  service?: string;
  compare?: CompareMode;
  compareFrom?: number;
  compareTo?: number;
};

const VALID_PRESETS = new Set<string>(["5m", "15m", "30m", "1h", "3h", "12h", "24h", "7d", "30d"]);
const VALID_COMPARE = new Set<string>(["prev", "prev_day", "prev_week", "custom"]);

const rootRoute = createRootRoute({
  component: AppShell,
  validateSearch: (search: Record<string, unknown>): RootSearch => {
    const raw = search.preset;
    const preset = typeof raw === "string" && VALID_PRESETS.has(raw) ? (raw as Preset) : undefined;
    const from =
      typeof search.from === "number"
        ? search.from
        : typeof search.from === "string"
          ? Number(search.from) || undefined
          : undefined;
    const to =
      typeof search.to === "number"
        ? search.to
        : typeof search.to === "string"
          ? Number(search.to) || undefined
          : undefined;
    const service =
      typeof search.service === "string" && search.service.trim() ? search.service.trim() : undefined;
    const compare =
      typeof search.compare === "string" && VALID_COMPARE.has(search.compare)
        ? (search.compare as CompareMode)
        : undefined;
    const compareFrom =
      typeof search.compareFrom === "number"
        ? search.compareFrom
        : typeof search.compareFrom === "string"
          ? Number(search.compareFrom) || undefined
          : undefined;
    const compareTo =
      typeof search.compareTo === "number"
        ? search.compareTo
        : typeof search.compareTo === "string"
          ? Number(search.compareTo) || undefined
          : undefined;
    return { preset, from, to, service, compare, compareFrom, compareTo };
  },
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
});
const gettingStartedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/getting-started",
  component: OnboardingPage,
});
const VALID_SERVICE_SORTS = new Set([
  "service_name",
  "request_rate",
  "error_rate",
  "p95_latency_ms",
  "active_alert_count",
  "latest_deployment",
]);

function validateServicesSearch(search: Record<string, unknown>) {
  return {
    focus: search.focus === "experience" ? ("experience" as const) : undefined,
    view:
      search.view === "list" || search.view === "topology" ? (search.view as "list" | "topology") : undefined,
    sort:
      typeof search.sort === "string" && VALID_SERVICE_SORTS.has(search.sort)
        ? (search.sort as
            | "service_name"
            | "request_rate"
            | "error_rate"
            | "p95_latency_ms"
            | "active_alert_count"
            | "latest_deployment")
        : undefined,
    order: search.order === "asc" || search.order === "desc" ? (search.order as "asc" | "desc") : undefined,
    q: typeof search.q === "string" && search.q.trim() ? search.q.trim() : undefined,
    focusService:
      typeof search.focusService === "string" && search.focusService.trim()
        ? search.focusService.trim()
        : undefined,
  };
}

const servicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services",
  component: ServicesPage,
  validateSearch: validateServicesSearch,
});
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});
const setupLlmRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup/llm",
  component: SetupLlmPage,
});
const setupTokensRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup/tokens",
  component: SetupTokensPage,
});
const serviceDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId",
  component: ServiceDetailPage,
});
const serviceLogsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/logs",
  component: ServiceDetailPage,
});
const serviceMetricsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/metrics",
  component: ServiceDetailPage,
});
const serviceTracesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/traces",
  component: ServiceDetailPage,
});
const serviceDeploymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/deployments",
  component: ServiceDetailPage,
});
const serviceAlertsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/alerts",
  component: ServiceDetailPage,
});
const serviceReliabilityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/reliability",
  component: ServiceDetailPage,
});
const serviceInfrastructureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/services/$serviceId/infrastructure",
  component: ServiceDetailPage,
});
const VALID_INFRA_SORTS = new Set([
  "display_name",
  "entity_type",
  "health_state",
  "cpu_usage",
  "memory_usage",
  "disk_usage",
  "restart_count",
  "error_rate",
  "network_io",
  "last_seen_unix_nano",
]);

const infrastructureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/infrastructure",
  component: InfrastructureInventoryPage,
  validateSearch: (search: Record<string, unknown>) => ({
    search: typeof search.search === "string" && search.search ? search.search : undefined,
    health: typeof search.health === "string" && search.health ? search.health : undefined,
    type: typeof search.type === "string" && search.type ? search.type : undefined,
    view:
      search.view === "list" || search.view === "hierarchy" || search.view === "map"
        ? (search.view as "list" | "hierarchy" | "map")
        : undefined,
    sort: typeof search.sort === "string" && VALID_INFRA_SORTS.has(search.sort) ? search.sort : undefined,
    order: search.order === "asc" || search.order === "desc" ? (search.order as "asc" | "desc") : undefined,
  }),
});
const infrastructureDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/infrastructure/$entityType/$entityId",
  component: InfrastructureDetailPage,
});
const serviceOverviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/service-overview",
  component: ServicesPage,
  validateSearch: validateServicesSearch,
});
const dashboardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dashboards",
  component: DashboardsPage,
});
const dashboardDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dashboards/$dashboardId",
  component: DashboardDetailPage,
});
const alertsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/alerts",
  component: AlertsPage,
  validateSearch: (search: Record<string, unknown>) => ({
    tab:
      search.tab === "rules" || search.tab === "slos" || search.tab === "channels" ? search.tab : undefined,
    filter: typeof search.filter === "string" && search.filter ? search.filter : undefined,
    q: typeof search.q === "string" && search.q ? search.q : undefined,
  }),
});
const alertRuleDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/alerts/$ruleId",
  component: AlertRuleDetailPage,
});
const incidentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/incidents",
  component: IncidentsPage,
});
const incidentDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/incidents/$incidentId",
  component: IncidentDetailPage,
});
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: AdminPage,
});
const identitySettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/identity",
  component: IdentitySettingsPage,
});
const adminFleetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/fleet",
  component: AdminFleetPage,
});
const adminMembersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/members",
  component: AdminMembersPage,
});
const workbenchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workbench",
  component: QueryWorkbenchPage,
  validateSearch: (search: Record<string, unknown>) => ({
    state: typeof search.state === "string" && search.state.trim() ? search.state.trim() : undefined,
  }),
});
const traceSearchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/traces",
  component: TraceSearch,
});
const traceCompareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/traces/compare",
  component: TraceComparePage,
  validateSearch: (search: Record<string, unknown>) => ({
    left: typeof search.left === "string" && search.left.trim() ? search.left.trim() : undefined,
    right: typeof search.right === "string" && search.right.trim() ? search.right.trim() : undefined,
  }),
});
const traceDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/traces/$traceId",
  component: TraceDetailPage,
  validateSearch: (search: Record<string, unknown>) => ({
    spanId: typeof search.spanId === "string" && search.spanId.trim() ? search.spanId.trim() : undefined,
  }),
});
const logSearchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/logs",
  component: LogSearch,
});
const metricsSearchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/metrics",
  component: MetricsSearch,
});
const changeEventsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/change-events",
  component: ChangeEventsPage,
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
  validateSearch: (s: Record<string, unknown>) => ({
    error: typeof s.error === "string" ? s.error : undefined,
  }),
});

const authCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/callback",
  component: AuthCallbackPage,
});

// Phase 0 spike route — not linked from nav, only registered in playground
// builds so it never ships in the production bundle's route tree.
const playgroundSpikeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/playground-spike",
  component: PlaygroundSpike,
});

// Programmable read-only view-subscription harness (PUSH-010) — playground only,
// not linked from nav.
const playgroundViewSubscriptionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/playground-view-subscriptions",
  component: PlaygroundViewSubscriptions,
});

// Dev-only self-telemetry harness (ADR-047 §4) — playground only, not
// linked from nav, not exposed through the tenant switcher.
const playgroundSelfTelemetryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/playground-self-telemetry",
  component: PlaygroundSelfTelemetry,
});

export const router = createRouter({
  history: IS_PLAYGROUND ? createHashHistory() : undefined,
  routeTree: rootRoute.addChildren([
    homeRoute,
    ...(IS_PLAYGROUND
      ? [playgroundSpikeRoute, playgroundViewSubscriptionsRoute, playgroundSelfTelemetryRoute]
      : []),
    gettingStartedRoute,
    setupRoute,
    setupLlmRoute,
    setupTokensRoute,
    loginRoute,
    authCallbackRoute,
    servicesRoute,
    createRoute({ getParentRoute: () => rootRoute, ...catalogModule.workspace }),
    createRoute({ getParentRoute: () => rootRoute, ...catalogModule.service }),
    createRoute({ getParentRoute: () => rootRoute, ...catalogModule.provider }),
    serviceDetailRoute,
    serviceLogsRoute,
    serviceMetricsRoute,
    serviceTracesRoute,
    serviceDeploymentsRoute,
    serviceAlertsRoute,
    serviceReliabilityRoute,
    serviceInfrastructureRoute,
    infrastructureRoute,
    infrastructureDetailRoute,
    serviceOverviewRoute,
    dashboardsRoute,
    dashboardDetailRoute,
    alertsRoute,
    alertRuleDetailRoute,
    incidentsRoute,
    incidentDetailRoute,
    adminRoute,
    identitySettingsRoute,
    adminFleetRoute,
    adminMembersRoute,
    workbenchRoute,
    traceSearchRoute,
    traceCompareRoute,
    traceDetailRoute,
    logSearchRoute,
    metricsSearchRoute,
    changeEventsRoute,
  ]),
});
