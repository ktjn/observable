# UI/UX Review Findings — 2026-12-03

Live-browser audit (Playwright against the local Docker Compose stack, authenticated as
`admin@observable.localhost`) of the frontend across Service Health/Catalog, Alerts &
Incidents, Traces/Logs/Metrics/Workbench/NLQ, Dashboards/Admin/Onboarding, and a dedicated
accessibility/responsive pass. Severity: Critical/High/Medium/Low. Evidence: Verified (live
browser or direct backend query) unless noted Inferred/Unverified.

## Fixed

| ID | Title | Severity | PR |
|---|---|---|---|
| F-01 | Breadcrumb ("Investigation path") never reset, double-pushed every route | Critical | #1044 |
| F-02 | Unauthenticated shell flash + 5 failed API calls before login redirect | High | #1044 |
| F-08 | "New dashboard" primary CTA always 400s | Critical | #1043 |
| F-09 | `/admin` landing page permanent spinner on one failing dependency | Critical | #1043 |
| F-11 | Scope bar "Filters" chip rendered raw base64 state blob (incl. OAuth CSRF token on `/auth/callback`) | High | #1044 |

## Retracted

- **F-04** — "Histogram charts dump all data into the final bucket" (Traces/Logs/Metrics).
  Traced directly against ClickHouse: `GROUP BY bucket_idx` aggregation is correct. Root
  cause was reviewing the authenticated self-telemetry tenant, which at review time had
  only ~1.7 hours of real history, viewed over a 7-day window — zero-everywhere-but-recent
  is accurate, not a bug. No fix applied. If re-reviewing, switch to a tenant/time-range
  with real historical spread before judging chart behavior.

## Deferred — design/IA decisions, not bug fixes

Require scoping (and, per `AGENTS.md`'s FEATURE.md flow, a spec change) before touching, not a mechanical fix.

- **F-03** — Sidebar nav has 5 entries resolving to 2 destinations, inconsistently named
  ("Customer Experience"/"Services" → same `/services` link; "Service Health"/"Catalog"/bare
  `/catalog` all → `/catalog`'s "Service overview" tab; "Reporting" → that page's "Service
  review" tab). High. Needs an IA decision on which names/entries to keep, not a code fix.
- **F-10** — `/workbench` and `/nlq` render the identical component/state with no distinct
  identity; `/nlq` isn't linked from nav. High. Needs a product decision: dedicated NLQ
  feature, or remove the unlinked alias.
- **F-13** — No responsive collapse of sidebar/header chrome at ≤768px (confirmed at 768px
  and 480px: ~700px of chrome before any page content). High. Design-system-level change
  (drawer/hamburger pattern for `AppShell`), not a page-level fix.

## Not yet fixed — in scope for a future fix run

| ID | Title | Severity | Notes |
|---|---|---|---|
| F-05 | Alert rule list rows look clickable but aren't | Medium | Only reachable via manual URL |
| F-06 | Alert rule detail page has no lifecycle actions (silence/edit/delete) | Medium | Those live only on the list page |
| F-07 | Alert create form has no severity field despite rules table showing severity | Medium | Severity apparently set out-of-band (API/seed only); unverified whether a silent default applies server-side |
| F-12 | Logs table `SERVICE.NAME` column blank for all rows | Medium | Not confirmed: real data gap vs. column-binding bug |
| F-14 | `prefers-reduced-motion` unhandled | Medium | **Correction**: original finding overstated — the shared `LoadingState` component already guards via Tailwind's `motion-safe:` variant. Real, narrower gap: `LogSearch.tsx:448` and `OnboardingWizard.tsx:259` use unguarded `animate-pulse` directly |
| F-15 | Empty-state body copy uses `<h2>`; panel titles don't | Medium | Inverted heading landmark structure for screen readers |
| F-16 | Trace list "Total Traces" stat is a 500-row page cap, unlabeled as such | Medium | Histogram total (correct) vs. stat (capped) disagree with no "of N" qualifier |
| F-17 | Getting Started wizard shows no completion state for an established tenant | Low | Only "Skip," no "mark done" memory |
| F-18 | Duplicate `Feature-Policy`/`Permissions-Policy` header declaring `payment` | Low | Config hygiene |
| F-19 | Alerts list polls every ~3s; no SSE despite ADR-046 | Low (known) | Matches existing tracked backlog item, not a new finding |

## Not reached / explicitly unverified in this pass

- Incident investigation page content — no incident ever fired in the review environment (one alert rule has `auto_trigger_incident: true` but never triggered)
- Dashboard panel editing/templates/export — blocked by F-08 at review time (now fixed; unverified since)
- NLQ query execution quality — Monaco editor not automatable via pointer events in this pass
- `/traces/compare`
- Member-invite submission outcome (`/admin/members`) — form inspected, not submitted
- Realistic multi-tenant/high-cardinality data-volume rendering performance
- Automated axe-core a11y scan — not run in this pass; run the repo's own `npm run test:a11y` (Playwright + `@axe-core/playwright`) separately
