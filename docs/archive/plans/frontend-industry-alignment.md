# Frontend Page-by-Page Review & Industry Alignment Plan

**Status:** Completed (PRs #1073–#1078).

Benchmark: **New Relic**, **Datadog**, and **Dynatrace** alongside Observable's UX contracts ([`spec/05-frontend.md`](../../../spec/05-frontend.md), [`ux-workflows.yaml`](../../../spec/business/experience/ux-workflows.yaml), [ADR-016](../../../spec/adr/ADR-016-grafana-visualization-strategy.md), [ADR-026](../../../spec/adr/ADR-026-no-proprietary-query-dsl.md), [ADR-030](../../../spec/adr/ADR-030-timestamp-representation.md), [ADR-031](../../../spec/adr/ADR-031-global-tenant-environment-context.md), [ADR-042](../../../spec/adr/ADR-042-operational-domain-boundaries.md), [ADR-049](../../../spec/adr/ADR-049-designed-component-library-adoption.md)).

## Cross-Cutting Systemic Gaps

- **Fragmented navigation & split entity model** (`AppShell.tsx`, `TreeNav.tsx`, `router.ts`):
  - Sidebar duplicates destinations (`Customer Experience` and `Services` both target `/services`; `Investigation` and `Signals > Traces` both target `/traces`; 5 overlapping service/catalog links).
  - `/services` (telemetry, keyed by `service_name`) and `/catalog` (business governance, keyed by UUID) have no cross-links; `/service-overview` aliases `/services`.
  - `TreeNav` never highlights query-param routes (`/catalog?view=*`), double-highlights prefix/duplicate routes, omits auto-expand on deep links, lacks `overflow-y: auto`, and hides all child routes via `display: none` at `<= 860px`.
- **No graphical charts in Dashboards or Query Workbench** (`VisualizationPanel.tsx`):
  - All NLQ frames (`timeseries`, `topk`, `distribution`, `histogram`, `table`) render HTML `<table>` elements.
- **Broken chart primitives** (`time-series-graph.tsx`, `histogram.tsx`):
  - `TimeSeriesGraph`: UTC header vs local X-axis/tooltip (violates ADR-030), misleading Y-axis ticks when `sharedYAxis={false}`, Y labels overlap lines, single-point series invisible, misplaced deployment tooltips.
  - `Histogram`: `"Reset zoom"` passes current zoomed bounds (no-op), stacked min-height clamping overflows plot height, tooltip omits per-level counts and clips at edges.
- **Global context ignored or corrupted**:
  - `environment`, `fromMs`/`toMs`, or `useTimeDisplay()` ignored in `ServicesPage`, `ServiceDetailPage` graphs/deploys/changes, `InfrastructureDetailPage`, `BillingReportPage`, `Metrics` points, `LogSearch`, `CatalogPage`, `ServiceOverview`, `CatalogRecords`, `TraceDetail`, `DashboardsPage`, `SetupTokensPage`, `IncidentInvestigationP1Panel`.
  - `IncidentDetailPage` passes ISO strings into numeric `RootSearch` `from`/`to` params (`NaN` drop).
- **Truth & safety violations** (`OBS-21-01`, `OBS-21-08`, `OBS-24-*`):
  - `InfrastructureInventoryPage` and `InfrastructureDetailPage` coerce `"unknown"` health state to `"Healthy"`.
  - `DashboardDetailPage` spoofs `DataFreshness` with `Date.now()` and fabricates fallback `Owner`/`Purpose`.
  - `ServiceDetailPage` derives health from hardcoded telemetry thresholds and falls back to `Date.now()`.
- **Silent error swallowing & boundary bypasses**:
  - Multiple pages ignore query `isError` (rendering empty states on failure) and drop mutation `onError`.
  - Raw `<a href>` internal links cause full reloads and break playground hash history (`createHashHistory()`).
  - Direct API/`fetch` calls bypass `useRuntime()` in `IncidentDetailPage` (`escalate`), `ServiceDeploymentsTab`, `ServiceReliabilityTab`, and `ServiceDetailPage`.
- **Orphaned code & undefined CSS tokens**:
  - `ExplorerControlsBar.tsx` and `IncidentInvestigationP1Panel.tsx` are test-only; `LogContextView.tsx` is unwired from `/logs`.
  - Undefined classes/vars: `.input`, `.button-primary` (`MemberManagementPage`), `--bg-code`, `--bg-subtle` (`NotebookResults`), `--surface-muted` (`BillingReportPage`, `MemberManagementPage`), `--border-subtle` (`SetupTokensPage`), `text-muted-foreground` (`UserMenu`), `bg-background`/`text-destructive` (`LoginPage`).
- **Shell chrome polish**:
  - Topbar repeats `{tenantName}` 3x; no visible `Cmd+K` search trigger; full authenticated shell wraps `/login` and `/auth/callback`.
  - `GlobalDateRangePicker` lacks custom absolute date/time inputs; `UserMenu` is a flat strip; `CommandPalette` omits admin/setup/dashboards/alerts/hosts.

---

## Page-by-Page Review

### Core Entry, Onboarding & Auth

| Route | Files | Benchmark | Defects & Alignment Gaps |
| --- | --- | --- | --- |
| `/` | `pages/HomePage.tsx` | DD Home / NR Summary / DT Overview | `workspaceRole` switcher is near-no-op; journeys fabricated from `service.domain`; hardcodes `"production"` review query; `savedViews` fetches `"traces"` only; unweighted `avgP95` + unused `avgError`; missing error/loading states; raw `<a>` links; non-responsive 2-col grid; no pinned dashboards, KPI sparklines, deployment feed, or SLO burn summary. |
| `/getting-started` | `pages/OnboardingPage.tsx`, `features/onboarding/OnboardingWizard.tsx` | NR Guided Install / DD Integrations / DT OneAgent | Step 2 `onSuccess` immediately skips to Step 3 (hiding key copy box and populated SDK snippet); reload on `done` renders blank panel; no Back/Reset; hardcoded `localhost:4318`; Go snippet installs gRPC against HTTP port; snippets omit `OTEL_SERVICE_NAME` and `envName`; no K8s/Helm/Collector guides or curl verifier. |
| `/login`, `/auth/callback` | `pages/LoginPage.tsx`, `pages/AuthCallbackPage.tsx` | Auth Shell | Rendered inside authenticated `AppShell`; undefined Tailwind classes; auto-login loop risk; callback ignores IdP `?error=` and lacks `returnTo` preservation. |

### Services, Topology & Service Catalog

| Route | Files | Benchmark | Defects & Alignment Gaps |
| --- | --- | --- | --- |
| `/services`, `/service-overview` | `pages/ServicesPage.tsx`, `components/topology/TopologyMap.tsx` | DD Service Catalog + Map / NR APM + Maps / DT Services + Smartscape | Ignores global `environment` and `fromMs`/`toMs`; no URL state; KPIs computed on unfiltered list with hardcoded `warn`/`good` tones; drops `RootSearch` on drill-down; no error state; NLQ ignored in Topology. `TopologyMap`: broken drag scaling under zoom, hides single-service graphs, unclipped labels overflow nodes, uniform nodes (no health/type visuals), overlapping bidirectional edges, no zoom/fit toolbar or side inspector. |
| `/services/$serviceId` (+ 7 tabs) | `pages/ServiceDetailPage.tsx`, `features/services/*.tsx`, `components/ServiceInfraPanel.tsx` | DD APM Service / NR APM / DT Service Overview | Double `encodeURIComponent` on `serviceId`; `ServiceAlertsTab` unscoped (shows all tenant alerts); `ServiceReliabilityTab` formats ms latency SLOs as `%` (`25000.0%`); `localStorage` mutated in render; over-broad incident match (`!incService`); `environment` omitted on graphs/deploys/changes; missing Error Rate chart, P99, Top Endpoints, Upstream/Downstream summary, Error Tracking; tab #1 (`Reliability`) mismatches default route (`logs`). |
| `/catalog` (7 views), `/catalog/services/$serviceId`, `/catalog/providers/$providerId` | `features/catalog/CatalogPage.tsx`, `ServiceOverview.tsx`, `CatalogRecords.tsx` | DD Software Catalog / NR Service Levels | 100% read-only; no links to `/services/$serviceId`; `ServiceOverview` omits `<Pagination>` (services past page 1 unreachable); raw UUIDs shown; `CatalogResult` blanks tables on background refetch; `Reporting` hardcoded to 3 months without export; bottom inspection panel duplicates table row; ignores `useTimeDisplay()`. |

### Signal Explorers & Correlation

| Route | Files | Benchmark | Defects & Alignment Gaps |
| --- | --- | --- | --- |
| `/traces` | `pages/TraceSearch.tsx`, `features/signals/components/TraceResultsTable.tsx` | DD Trace Explorer / NR Distributed Tracing / DT Traces | `service`/`status`/`channel` filter only 500 client rows; `initialService` not synced; KPIs/facets ignore active filters; synthetic 1-span NLQ projection breaks `infraLinks` and child-span error detection; `FacetSidebar` stacked above table instead of left sidebar; single-color histogram ignores query/status; no sort, pagination, P50/P95/P99, or multi-select compare; locked-service tab hides search. |
| `/traces/$traceId` | `pages/TraceDetailPage.tsx`, `pages/TraceDetail.tsx`, `components/LogCorrelatedList.tsx` | DD Flamegraph & Waterfall / NR Waterfall / DT PurePath | Swallows fetch errors as `"Trace not found"`; waterfall not DFS tree-ordered; recursive `buildDepthMap` lacks cycle guard; empty-spans `Infinityms`; `TimeRuler` 60px misaligned; `status_message` and `parent_span_id` omitted; ignores OTel v1.21+ semconv; hardcoded `.toISOString()`; raw `<a>` infra links; no expand/collapse, in-trace search, critical path, flamegraph, or `?spanId=`; `LogCorrelatedList` omits `correlationLabel`. |
| `/traces/compare` | `pages/TraceComparePage.tsx`, `pages/TraceCompare.tsx` | DD Trace Compare / DT PurePath Compare | Metadata + 4-item strings only (no waterfall, call-tree, operation-delta, or attribute diff); fetches on every keystroke; duration uses root span only; no trace picker; error uses `EmptyState`. |
| `/logs` | `pages/LogSearch.tsx`, `features/signals/components/LogResultsTable.tsx`, `components/LogContextView.tsx` | DD Log Explorer / NR Logs / DT Logs | `service` filter does not filter log rows; `isCapped` uses `>` instead of `>=`; no `FacetSidebar`; `LogContextView` unwired; histogram ignores query/severity and freezes in Live Tail; raw `<a>` trace links; Live Tail drops query and lacks `debug`/pause UI; raw column keys; `break-all` wrapping; no patterns/clustering, JSON viewer, include/exclude pills, sort, pagination, or export. |
| `/metrics` | `pages/MetricsSearch.tsx`, `features/metrics/ServiceMetricsWorkspace.tsx` | DD Metrics Explorer / NR Metrics / DT Metrics | `points` query ignores `fromMs`/`toMs` and aggregation (30-bucket client-side cap); Saved View preset calls `clearCustomRange()`; no label inspection, attribute filter, `GROUP BY`, histogram percentiles, math formulas, chart types, or baseline overlay; series 2-6 errors hidden; duplicate search states; cramped 148px chart. |
| `/change-events` | `features/changeEvents/ChangeEventsPage.tsx` | DD Events Explorer / NR Change Tracking / DT Events | Barebones 200-row table: no timeline histogram, full-text search, env/source filters, detail drawer, unified deployments, or record modal; un-debounced keystroke query; ignores `useGlobalServiceFilter()`; plain-text service column; unmounts header on load. |
| Shared Controls | `components/shared/SignalExplorer.tsx`, `SignalQueryForm.tsx`, `SavedViewsControl.tsx`, `ColumnPickerControl.tsx` | DD/NR Explorer Toolbars | Mode badge overlaps input text; no syntax/autocomplete/history; popovers lack click-outside/Escape dismissal, error/loading states, update-in-place, delete confirm; `ExplorerControlsBar` orphaned. |

### Infrastructure, Dashboards & Query Workbench

| Route | Files | Benchmark | Defects & Alignment Gaps |
| --- | --- | --- | --- |
| `/infrastructure` | `pages/InfrastructureInventoryPage.tsx` | DD Infra List & Host Map / NR Infra / DT Hosts & K8s | `"unknown"` health coerced to `"Healthy"` and dropped from counts; inline `gridTemplateColumns` breaks responsive grid; NLQ non-frame responses hidden; `userQuery` not in URL; no sorting, pagination, K8s hierarchy (`parent_id`, `restart_count`, `network_io`), Host Map, aggregate charts, or `DataFreshness`. |
| `/infrastructure/$entityType/$entityId` | `pages/InfrastructureDetailPage.tsx` | DD Host/Pod Detail / NR Host & K8s / DT Host | `"unknown"` health coerced to `"Healthy"`; ignores global time range and live refresh; zero charts/sparklines; no tabs/metadata/children; non-clickable parent; raw `<a>` links; errors shown as 404; unguarded `decodeURIComponent`. |
| `/dashboards` | `pages/DashboardsPage.tsx` | DD Dashboards / NR Dashboards / DT Dashboards | Error rendered via `<LoadingState>`; silent export catch & missing delete `onError`; card body not clickable; dummy `"Notes"` panel on create; no search, filter, sort, folders, template gallery, clone, or `useTimeDisplay()`. |
| `/dashboards/$dashboardId` | `pages/DashboardDetailPage.tsx`, `features/dashboards/PanelTemplateLibrary.tsx` | DD Dashboards / NR Dashboards / DT Dashboards | HTML tables instead of charts; fabricated `Owner`/`Purpose` and spoofed `Date.now()` freshness; `QueryPanel` cache-key thrashing (`Date.now()`), drops `logs`/`traces` filters, omits `query_kind`/`filters` from key, bypasses `submitNlqWithProvider`, no live polling; `PanelTemplateLibrary` lacks Close/Cancel and uses emojis; unconfirmed `×` panel delete; inline `EditPanelForm` clipped; no variables, annotations, Markdown, compare mode, or drill-downs. |
| `/workbench` | `pages/QueryWorkbenchPage.tsx`, `features/workbench/*.tsx` | DD Notebooks / NR Query Builder / DT Notebooks | Raw IR overwrites user `operation`, `signals`, `time_range`; undefined `--bg-code`/`--bg-subtle`; light Monaco in dark mode; no `Cmd/Ctrl+Enter`; `"Try:"` inserts English into JSON mode; `<ShorthandHint>` covers `"Run"`; un-debounced URL sync; fixed 3-col layout instead of vertical notebook; no charts, add/reorder/Markdown blocks, save/load, Run All, promote-to-dashboard, create-alert, or export. |

### Alerts, SLOs & Incidents

| Route | Files | Benchmark | Defects & Alignment Gaps |
| --- | --- | --- | --- |
| `/alerts` | `features/alerts/AlertsPage.tsx`, `NotificationChannelsList.tsx` | DD Monitors + SLOs / NR Alerts & Service Levels / DT Alerting & SLOs | Ignores `isError` on all 3 queries; `service_name` dropped for `threshold`/`change_detection`; hardcoded form title; SLO progress bar plots configured `targetPct` and colors `<99.9`/`<95` red/amber regardless of health; reads non-schema attainment fields; hardcoded 30d/14.4/1.0; uncontrolled tabs/filters; no RBAC; no search/sort/edit/delete/mute-expiry, preview chart, latency SLOs, or SLO detail. `NotificationChannelsList`: webhook-only, no URL validation, plaintext webhook secrets exposed, no test-delivery or edit. |
| `/alerts/$ruleId` | `features/alerts/AlertRuleDetailPage.tsx` | DD Monitor Status / NR Condition Detail | Broken `buildAlertScopedTarget` reads nonexistent fields and uses raw `<a>`; `ConditionSummary` falls back to `JSON.stringify`; ignores `isError`; no back link, live polling, or RBAC; `toFixed(2)` truncates small rates; zero metric chart; cannot edit/delete/clone or view channels/owner. |
| `/incidents` | `features/incidents/IncidentsPage.tsx` | DD Incidents / NR Issues / DT Problems | Ignores `isError`; Owner hardcoded to `"Unassigned"`/`"Assigned"`; omits `"investigating"` status; ignores URL query params; naive client MTTR; no manual declare, search, multi-facet filter, sort, impacted services, age, or inline actions. |
| `/incidents/$incidentId` | `features/incidents/IncidentDetailPage.tsx`, `IncidentInvestigationP1Panel.tsx` | DD Incident Detail / NR Issue / DT Problem | Broken `/topology` link; ISO `from`/`to` params become `NaN`; `escalate` bypasses `useRuntime()` with raw `fetch` + hardcoded payload; `assign` calls `acknowledge`; unparseable `event_time` crashes; no-op `<TopologyMap>` callbacks; misleading `"Escalation route"`; no live polling, reopen/mitigate, severity/impact edit, embedded RED charts, clickable evidence, or postmortem export; `linkDeployment` and `IncidentInvestigationP1Panel` unwired. |

### Administration & Setup

| Route | Files | Benchmark | Defects & Alignment Gaps |
| --- | --- | --- | --- |
| `/admin` | `pages/AdminPage.tsx`, `features/admin/BillingReportPage.tsx`, `AdminSurfaceNav.tsx` | DD Plan & Usage / NR Manage Your Data / DT Consumption | Duplicate KPIs (`Query reads` 3x, `Cost index` 2x); `countTone` colors healthy traffic (`>1000`) red and `0` tenants green; unformatted numbers; fabricated default quotas; `usage.report` ignores `environment` and binds to 1h picker; duplicates `IdentitySettingsPage`; undefined `--surface-muted`; `AdminSurfaceNav` omits `/admin/identity` and `/setup/*`; no charts, cost attribution, quota bars, or export. |
| `/admin/members` | `pages/AdminMembersPage.tsx`, `features/admin/MemberManagementPage.tsx` | DD Users & Teams / NR Users / DT Access | Undefined `.input`/`.button-primary` leave `"Add"` unstyled; ignores query `isError`; no confirm on `Revoke sessions`; mutations disable all rows; `joined_at` unused; no email invites, search/filter/sort, teams, or audit log. |
| `/admin/fleet` | `pages/AdminFleetPage.tsx`, `features/admin/FleetManagementPage.tsx` | NR Fleet / DD Fleet / DT Deployment Status | Static `"Coming soon"` stub with zero data or links to `/setup` or `/infrastructure`. |
| `/admin/identity` | `pages/IdentitySettingsPage.tsx` | DD SAML/SSO / NR Auth Domains / DT Identity | Orphaned and duplicated in `BillingReportPage`; cross-tenant admin check checks `tenants.some(...)` instead of active `tenantId`; inline styles; hardcoded `"Zitadel 2.71.x"`, `localhost:8082`, `<org-id>`. |
| `/setup` | `pages/SetupPage.tsx`, `api/setup.ts` | NR Guided Install / DD Agent / DT OneAgent | Hardcoded `localhost:4317/4318` and `dev-api-key-0000`; no copy buttons; error badge uses `"warn"`; no auto-polling; no links to `/setup/tokens` or `/getting-started`; no SDK/Collector/Helm/curl snippets. |
| `/setup/llm` | `pages/SetupLlmPage.tsx` | AI Assistant Settings | Header badge reports `"Not configured"` for WebLLM and no-auth remote endpoints; `Test connection` hidden when URL blank; stale state across tenant switches; cannot clear API key; failed `getConfig` locks Save; stale `ConnectivityBadge`. |
| `/setup/tokens` | `pages/SetupTokensPage.tsx`, `api/tokens.ts` | DD API/App Keys / NR API Keys / DT Tokens | No confirmation on `Renew`; contradictory `"cannot be undone"` on Revoke despite `Restore`; silent errors on 4/5 mutations + list; undefined `--border-subtle`; hardcoded dev key; no masked prefix/last-4, scopes, TTL, `last_used_at`, or OTLP header snippet. |

---

## Phased Correction Roadmap

### Phase 0 — Critical Truth, Broken Flows & CSS/Routing Bugs
- Fix `"unknown"` health coercion (`InfrastructureInventoryPage`, `InfrastructureDetailPage`), spoofed freshness (`DashboardDetailPage`, `ServiceDetailPage`), fabricated dashboard governance fallbacks, and inverted `countTone` (`BillingReportPage`).
- Fix Onboarding Step 2 auto-skip, reload on `done`, Go HTTP snippet, and missing env/service resource attributes.
- Isolate `/login` and `/auth/callback` from `AppShell`; fix undefined Tailwind classes and IdP `?error=` handling.
- Fix `ServiceDetailPage` double-encoded `serviceId`, render-time `localStorage` write, `ServiceAlertsTab` scoping, `ServiceReliabilityTab` latency `%`, `AlertsPage` `service_name` & `SloHealthCard` bar, `AlertRuleDetailPage` `buildAlertScopedTarget` & conditions, `IncidentsPage` `"investigating"`, `IncidentDetailPage` `/topology` link & numeric `from`/`to`.
- Fix `LogSearch` `service` filtering & `isCapped`, `TraceDetail` DFS tree sort/cycle guard/`TimeRuler` alignment/`status_message`, `QueryWorkbench` Raw IR overwrite & Monaco dark theme, `NotebookResults` CSS vars.
- Fix `MemberManagementPage` broken button/input styles & revoke confirm, `IdentitySettingsPage` active-tenant RBAC check, `SetupTokensPage` renew confirm & revoke copy, raw `<a href>` → `<Link>`, and consistent `<ErrorState>`/`onError` surfacing.

### Phase 1 — Navigation IA, Shell Chrome & Shared Visualization Engine
- Deduplicate sidebar IA while keeping plain-language `OBS-20-01` entry points (`Service Health`, `Incidents`, `Investigation`, `Customer Experience`, `Reporting`); separate `Customer Experience` from `/services`; fix `TreeNav` active matching, auto-expand, scroll/collapse, and mobile drawer (`<= 860px`).
- Upgrade `AppShell` topbar (`Cmd+K` trigger, remove triple tenant repetition), `GlobalDateRangePicker` (absolute calendar/time + timezone + compare), `UserMenu` (real dropdown + theme/contrast/palette + elevation controls), and `CommandPalette` (grouped search across pages, services, incidents, dashboards, alerts, hosts).
- Fix `TimeSeriesGraph` (ADR-030 time formatting, Y-axis margins/scaling, single-point markers, reference lines, synchronized crosshairs) and `Histogram` (real reset zoom, proportional stacked bars, clamped per-level tooltips).
- Upgrade `VisualizationPanel` so `Dashboards` and `QueryWorkbench` render real charts (`TimeSeriesGraph`, `Histogram`, horizontal bars, KPI stats) with chart/table toggle.

### Phase 2 — Unified Entity Experience (Services, APM, Catalog, Topology, Infrastructure)
- Bridge `/services` and `/catalog` with bi-directional links, name resolution for UUIDs, pagination across all catalog tables, `keepPreviousData`, CSV export, and catalog CRUD workflows.
- Complete RED golden signals on `ServiceDetailPage` (Error Rate chart, P99, sparklines), pass `environment` everywhere, add Top Endpoints, Upstream/Downstream summary, Error Tracking, and clickable Alert/Incident/SLO rows.
- Upgrade `TopologyMap` (zoom-scaled drag, health rings, node types, curved bidirectional edges, zoom/fit toolbar, side inspector) and make it interactive in `IncidentDetailPage`.
- Upgrade Infrastructure Inventory & Detail with sorting, `restart_count`/`network_io`, K8s hierarchy grouping, Host Map, timeseries charts, and correlated tabs.

### Phase 3 — Signal Explorers & Deep Correlation
- Add left collapsible `FacetSidebar` slot to `SignalExplorer` for both `TraceSearch` and `LogSearch`; keep `QueryInput` visible on service tabs; add field/value autocomplete, history, CSV/JSON export, and dismissible `SavedViewsControl`/`ColumnPickerControl`.
- Push trace/log filters & sorting to backend queries, add span-level search & multi-select compare on `/traces`, full waterfall expand/collapse/search/critical-path/flamegraph/`?spanId=` on `/traces/$traceId`, and per-operation waterfall diff on `/traces/compare`.
- Wire `LogContextView` into `LogSearch`, add JSON tree viewer, attribute include/exclude pills, log pattern clustering (`fingerprint`), and Live Tail pause/jump controls.
- Pass `fromMs`/`toMs` + rollup aggregation to `Metrics` points, add label/`GROUP BY`/percentiles/formulas/compare overlay, and upgrade `ChangeEventsPage` with timeline, search, drawer, and unified deployments.

### Phase 4 — Dashboards, Notebooks, Alerts, SLOs & Incident Response
- Dashboards: list search/filter/sort/templates/clone; detail slide-over panel editor drawer, closeable `PanelTemplateLibrary` with SVG icons, confirm panel delete, template variables, annotations, Markdown panels, and fixed `QueryPanel` caching/live polling.
- Query Workbench: convert to vertical document notebook with add/reorder/Markdown cells, editable title, Run All, `Cmd/Ctrl+Enter`, debounced URL sync, `AbortController`, save/load, promote-to-dashboard, and create-alert.
- Alerts & SLOs: URL-synced tabs/filters, RBAC gating, edit/delete/clone/mute-with-expiry, evaluation preview charts, latency/custom SLOs, SLO detail burndown view, and masked/testable multi-provider notification channels.
- Incidents: real assignee/owner, manual declare, inline triage, dedicated assign/escalate/reopen/mitigate, embedded RED charts, clickable finding evidence, wired `linkDeployment` & `IncidentInvestigationP1Panel`, and postmortem export (honoring ADR-042).

### Phase 5 — Administration, Setup, Usage & Fleet Polish
- Unify `AdminSurfaceNav` across Admin + Setup + Identity; remove duplicated Identity panel from `BillingReportPage`; clean up `IdentitySettingsPage` layout and config sourcing.
- Deduplicate usage KPIs, format units (`1.2M`, `GB`), add dedicated billing period selector, daily usage chart, quota bars, and export.
- Add member search/invites/joined date, token prefix/TTL/usage/OTLP header snippets, Setup copy buttons/auto-polling/Collector+SDK snippets, LLM multi-provider config fixes, and bridge Fleet Management to active infrastructure collectors until OpAMP lands.

## Verification Strategy (Per Phase)

- `bash scripts/spec-gate.sh` (mandatory for every PR, especially Phase 1 IA updates to `OBS-20-01` and `ux-workflows.yaml`).
- `npm --workspace apps/frontend run typecheck`
- `npm --workspace apps/frontend run lint`
- `npm --workspace apps/frontend test -- --run` (TDD regression coverage for every fix)
- `npm --workspace apps/frontend run build`
- Playwright E2E + `axe` accessibility suites (`0` critical WCAG 2.2 AA violations across light/dark, default/more contrast, desktop + mobile viewports).
