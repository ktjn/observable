# UI/UX Review Findings — 2026-12-03

Live-browser audit (Playwright against the local Docker Compose stack, authenticated as
`admin@observable.localhost`) of the frontend across Service Health/Catalog, Alerts &
Incidents, Traces/Logs/Metrics/Workbench/NLQ, Dashboards/Admin/Onboarding, and a dedicated
accessibility/responsive pass. Severity: Critical/High/Medium/Low. Evidence: Verified (live
browser or direct backend query) unless noted Inferred/Unverified.

All 19 original findings are now resolved: fixed, retracted with evidence, or reframed into a
more precisely scoped follow-up. Status below; each row links the PR, or explains why no PR
exists.

## Fixed

| ID | Title | Severity | PR |
|---|---|---|---|
| F-01 | Breadcrumb ("Investigation path") never reset, double-pushed every route | Critical | #1044 |
| F-02 | Unauthenticated shell flash + 5 failed API calls before login redirect | High | #1044 |
| F-05 | Alert rule list rows look clickable but aren't | Medium | #1048 |
| F-06 | Alert rule detail page has no lifecycle actions | Medium | #1048 |
| F-08 | "New dashboard" primary CTA always 400s | Critical | #1043 |
| F-09 | `/admin` landing page permanent spinner on one failing dependency | Critical | #1043 |
| F-10 | `/workbench` and `/nlq` render the identical component with no distinct identity | High | #1050 — removed the dead `/nlq` route entirely rather than inventing a new identity for it; see finding detail below |
| F-11 | Scope bar "Filters" chip rendered raw base64 state blob (incl. OAuth CSRF token on `/auth/callback`) | High | #1044 |
| F-13 | No responsive collapse of sidebar/header chrome at ≤768px | High → partial | #1051 — fixed the one real regression (narrower viewports reverted to a *worse* single-column layout than 768px); see "Reframed" below for what wasn't done and why |
| F-14 | `prefers-reduced-motion` unhandled | Medium | #1047 — corrected: only 2 of many animated elements were actually unguarded (the shared `LoadingState` component already guarded itself) |
| F-15 | Empty-state body copy uses `<h2>`; panel titles don't | Medium | #1047 — covers all 6 affected panels on Home, not just the 4 originally spotted |
| F-16 | Trace list "Total Traces" stat is a 500-row page cap, unlabeled as such | Medium | #1047 — two review passes were needed to get the fix itself correct; see finding detail below |
| F-17 | Getting Started wizard shows no completion state for an established tenant | Low | #1047 |

## Retracted — investigated, not a bug

- **F-04** — "Histogram charts dump all data into the final bucket" (Traces/Logs/Metrics).
  Traced directly against ClickHouse: `GROUP BY bucket_idx` aggregation is correct. Root
  cause was reviewing the authenticated self-telemetry tenant, which at review time had
  only ~1.7 hours of real history, viewed over a 7-day window — zero-everywhere-but-recent
  is accurate, not a bug. No fix applied. If re-reviewing, switch to a tenant/time-range
  with real historical spread before judging chart behavior.
- **F-03** — "Sidebar nav has 5 entries resolving to 2 destinations, inconsistently named."
  This is not a bug: `OBS-20-01` (mandatory, P0, verified) explicitly requires "clearly
  distinguished entry points for service health, incidents, investigation, customer
  experience, and reporting," with a negative criterion that an entry point "labeled only
  with internal product terminology... fails acceptance." "Service Health," "Customer
  Experience," and "Reporting" are the required plain-language entry points; "Services" and
  "Catalog" are the internal-terminology equivalents for technical users. Both vocabularies
  pointing at the same underlying pages is the intended design, tested by
  `e2e/experience-shell-s1.spec.ts`'s `obs-20-01` test. No fix applied — almost made this
  change before finding the requirement; worth a reminder to check `spec/business/areas/`
  before treating nav duplication as a bug.
- **F-12** — "Logs table `SERVICE.NAME` column blank for all rows." Verified live: the
  backend genuinely returns `service_name: ""` and `resource_attributes: {}` for certain
  self-telemetry `ingest-gateway` logs ("received gRPC log export"). The frontend already
  renders every other optional field (environment, host_id, trace_id, span_id) blank when
  absent — this is consistent, correct rendering of a real upstream data gap, not a
  frontend binding bug. If anyone wants `ingest-gateway`'s own transport-layer logs
  attributed, that's a backend self-observability instrumentation task, not a frontend fix.
- **F-18** — "Duplicate `Feature-Policy`/`Permissions-Policy` header." Confirmed via direct
  response-header inspection: Zitadel's own HTTP server emits both headers for defense in
  depth. Not configured anywhere in this repo (`nginx.conf`, `vite.config.ts`, or any
  frontend code) — a vendored third-party dependency's own behavior, not actionable here.

## Reframed — fixed differently than originally scoped

- **F-07** — "Alert create form has no severity field." Investigated and reframed rather
  than fixed as filed: the backend has no capacity to accept a client-supplied severity at
  all (`CreateRuleRequest` has no severity field; every `alert_type`'s INSERT hardcodes
  `'warning'`), so a form control for it would silently do nothing. More significantly,
  `classify_alert_severity` — business-impact/urgency-driven classification implementing
  the tested `OBS-07-03` requirement — exists in `services/alert-evaluator/src/alerts.rs`
  but is never called outside its own unit tests. **New finding, not yet fixed**: real
  severity classification is implemented but dead code; wiring it into rule creation/firing
  needs new inputs (business impact, urgency) that don't exist in the create form or
  request schema today. This is design work, not a UI fix — needs a FEATURE.md-flow pass
  with its own impact analysis before implementation.
- **F-13** (responsive collapse) — see "Fixed" above for what was done. What wasn't:
  a true collapsible/hamburger drawer. No `OBS-*` requirement mandates one; the existing
  2-column reflow (once the 560px regression was removed) already satisfies `OBS-25-01`'s
  "essential information remains usable on smaller-screen devices," and a full AppShell
  rework carries real regression risk against `OBS-20-01`/`OBS-25-01`'s own tested
  sidebar-visibility expectations for a marginal further space gain. Revisit only if a
  future request specifically wants the more compact pattern.
- **F-16** — the first fix attempt (comparing the trace list's row count against a
  separately-fetched histogram total) was itself wrong: the two queries use different
  filters (the list resets on a new search; the histogram doesn't, and lacks the list's
  root-span-only filter), so comparing their totals produced both false positives and false
  negatives. Corrected to use the one signal that's actually true when the backend's capped
  query hits its limit — the list's own row count reaching `ROW_LIMIT` — with the histogram
  total kept only as a secondary, explicitly approximate figure.

## Dev-tooling fix (not a UI finding, found while verifying the above)

- `vite.config.ts`'s dev-proxy map only ever grew ad hoc rules as specific routes happened
  to get noticed broken, leaving most of `nginx.conf`'s actual routing table unmirrored —
  `/v1/dashboards`, `/v1/tenants`, `/v1/alerts`, `/v1/slos`, `/v1/notifications`,
  `/v1/incidents`, `/v1/objectives`, and five more all 404'd in local `vite dev` sessions
  only (production/nginx routing was never affected). Fixed in #1049, rebuilt to mirror
  `nginx.conf` one-for-one.

## Known, tracked, not re-reported

- **F-19** — Alerts list polls every ~3s; no SSE despite ADR-046. Matches an
  already-tracked backlog item (`[[project_polling_pages_need_push_migration]]`); not a new
  finding, no action taken here.

## Not reached / explicitly unverified in this pass

- Incident investigation page content — no incident ever fired in the review environment
- Dashboard panel editing/templates/export — unblocked by #1043's fix to dashboard creation, but not yet exercised
- NLQ query execution quality via Workbench's embedded query blocks — Monaco editor not automatable via pointer events in this pass
- `/traces/compare`
- Member-invite submission outcome (`/admin/members`) — form inspected, not submitted
- Realistic multi-tenant/high-cardinality data-volume rendering performance
- Automated axe-core a11y scan — not run in this pass; run the repo's own `npm run test:a11y` (Playwright + `@axe-core/playwright`) separately
