# Plan: service catalog and dependency auto-discovery

> Scope: close the operational gap behind `manage-service-catalog` and
> `map-dependencies-and-impact` where catalog identity and dependency data require full manual
> entry today, despite telemetry-level discovery primitives already existing. Does not change
> ADR-038's ownership model: catalog service records remain human-owned; auto-discovery produces
> suggestions and unconfirmed-mapping evidence, never auto-created owned entities.

## 1. Current state (verified against code, 2026-12-10)

- **Telemetry-level discovery already exists and is unused by the catalog:**
  - `GET /v1/services` (`services/query-api/src/discovery.rs::list_services`) returns every
    distinct `service_name` seen across `observable.spans`/`logs`/`metric_series` per tenant.
  - `GET /v1/topology` (`discovery.rs::get_topology`, `query_core::plan_topology`) returns
    caller→callee edges with request count, error count and p95 latency, derived from span
    parent/child relationships.
  - Neither feed is consulted by `catalog-service` or by the dependency-impact path.
- **Catalog identity registration is manual, but discovery itself was already built (see Slice A
  below):** `catalog.service_bindings` (migration 053) maps a catalog `service_id` to telemetry
  `(service_name, environment)`; the only writer is `PUT /v1/catalog/services/{id}/bindings`
  (`services/catalog-service/src/coverage.rs`). Separately, `catalog.observed_unregistered`
  already tracks telemetry identities ingest-gateway has seen that match no registered service or
  alias — that data existed and was simply never rendered by the frontend (closed below).
- **`map-dependencies-and-impact` has tested logic but no real data source:**
  `services/query-api/src/impact.rs` implements `flag_undeclared_dependencies`,
  `discover_second_order_dependencies`, `identify_shared_service_consumers`, and the
  confirmed/unconfirmed `DependencyExposureResponse` shape, each with passing unit tests
  (OBS-10-03/04/08/09). But production wiring
  (`services/query-api/src/main.rs:115-116`) always constructs
  `InMemoryDependencyImpactSource::default()` — an empty store. `/v1/impact/dependencies` and
  `/v1/impact/assess` return empty/unknown for every real tenant today. No catalog table stores
  a declared service-to-service dependency; only third-party `manage-providers` dependencies
  exist (`catalog.service_bindings`-adjacent provider tables).
- **Spec status:** `docs/plans/business-spec-gap.yaml` already records OBS-10-01/02/03/04/07/08/09
  as `verified`, evidenced by `services/query-api/tests/it/impact_integration.rs` against the
  in-memory stub. That evidence is contract-level (shape and confirmed/unconfirmed semantics are
  correct) and remains valid; it does not claim a real data source. This plan is additive wiring,
  not a reopened requirement.
- **`spec/business/capabilities.yaml`'s `map-dependencies-and-impact` description** still reads
  "not yet built" — stale relative to `impact.rs`'s existence; update it alongside this work
  rather than as a separate cleanup PR, since this plan is the thing that makes it accurate.

## 2. Impact analysis (`system-spec spec/system.yaml --impact map-dependencies-and-impact`)

- Components touched: `observable-catalog`, `observable-query` (plus `observable-web`,
  `observable-health`, `observable-alerting`, `observable-response` as existing consumers of the
  same capability graph — not expected to change behavior).
- Capability: `map-dependencies-and-impact` only; `manage-service-catalog` is touched for the
  discovery-suggestion read, not its write contract.
- Data models: adds one new data model (declared dependency) under `service-model`; no change to
  `business-service`, `coverage-record`, or `provider-record`.
- No currently-passing evidence is invalidated by adding a new data source behind an existing
  trait (`DependencyImpactSource`) — the trait and HTTP contract are unchanged; only the
  production implementation changes from stub to real.

## 3. Design (two independent slices — separate PRs, separate FEATURE.md impact runs)

### Slice A — discovered-services assist (`manage-service-catalog`) — done

Correction from the original plan: the backend for this slice already existed and was unused by
the frontend. `services/ingest-gateway/src/observed_services.rs` already calls
`POST /internal/catalog/observed` when a new `service.name` is seen in ingestion;
`catalog-service` already stores it in `catalog.observed_unregistered` (OBS-02-07,
`governance.rs`) and excludes names that match a registered service or active alias
(`load_unregistered_observed`); `GET /v1/catalog/exceptions` already returns this as
`unregistered_observed`, with integration coverage in `catalog_p1_governance_integration.rs`.
No new backend endpoint, data model, or spec change was needed — confirmed via
`system-spec spec/system.yaml --impact map-dependencies-and-impact` and a direct grep of the
capability's call graph before writing any code.

The only real gap was that `apps/frontend/src` never called `/v1/catalog/exceptions` or rendered
`unregistered_observed` — verified by a full-tree grep before implementing. Shipped:

- `CatalogRuntime.unregisteredObserved()` (`apps/frontend/src/runtime/catalogContract.ts`), backed
  by `GET /v1/catalog/exceptions` in `httpCatalog` (`apps/frontend/src/api/catalog.ts`) and a
  playground fixture (`playgroundCatalog.ts`).
- A new "Discovered services" catalog view (`module.ts` + `CatalogPage.tsx`), read-only, listing
  operational name, kind, proposed owner and last-observed time — matching the existing
  `Gaps`/`OwnerlessAssets` list pattern.
- Unit coverage in `CatalogPage.test.tsx`; e2e fixture route added in `catalogFixtures.ts` for
  parity with sibling views (no dedicated e2e/visual spec added, matching that gaps/providers/
  assets/coverage views also have none beyond the unit-test level).

**Fast-follow — done.** Added a "Register" action per discovered-service row, opening a
`RegisterServiceDialog` (business name pre-filled from the operational name, criticality select,
optional domain) that calls the already-existing `POST /v1/catalog/services` and then
`PUT /v1/catalog/services/{id}/bindings` with the discovered telemetry identity. No owner picker:
ownership is assigned afterward through the existing service record's Ownership panel, matching
`create_service`'s own contract (only `business_name`/`operational_name`/`criticality` are
required; owner assignment is a separate call). Added `createService`/`putBindings` to
`CatalogRuntime` (both transports) and documented both operations in `manage-service-catalog`'s
spec interface (they already existed in the backend, just undocumented and frontend-unused).

### Slice B — dependency graph wiring (`map-dependencies-and-impact`) — backend done

Two corrections from the original plan, found before writing code:

1. **COMP-03 budget.** `observable-catalog`'s migration-053 comment records a deliberate
   four-data-model discipline ("coverage-record... folded in... so the catalog stays within four
   owned data models"). A fifth top-level `declared-dependency` data model would contradict that,
   even though no `context_budget.max_owns_data` is numerically set for this component in
   `spec/system.yaml` (so nothing would have mechanically failed). Folded the new fields into the
   existing `coverage-record` data model instead (`spec/system.yaml`, `models/catalog.mdl`
   `ServiceDependency` entity) — same precedent as assets being folded into coverage-record in S7.
2. **No persisted "observed" edges, so no expiry job needed.** Rather than storing observed edges
   and sweeping stale ones, `ClickHouseDependencyImpactSource::observed_callers_of`
   (`services/query-api/src/impact.rs`) recomputes them live from the ClickHouse topology lookback
   window (24h, reusing `query_core::planner::QueryPlanner::plan_topology`, the same two-branch
   query as `GET /v1/topology`) on every read. This satisfies the "auto-expire" decision for free:
   an edge that stops appearing in telemetry simply stops being returned, with no cleanup job,
   no staleness threshold to tune, and no risk of a stale suggestion surviving past its relevance.

Shipped:

- `catalog.service_dependencies` (migration 096): stores only **confirmed** edges —
  `(tenant_id, dependent_service_id, depends_on_service_id, confirmed_by, confirmed_at)`.
- `POST /v1/catalog/services/{id}/dependencies/{depends_on_id}/confirm` and
  `DELETE /v1/catalog/services/{id}/dependencies/{depends_on_id}` (`catalog-service/src/dependencies.rs`):
  either side's owner may confirm or withdraw (per your "either side" decision); both services
  must be readable by the caller (existence-hiding applies to both ends); self-dependency rejected.
- `GET /internal/catalog/dependency-exposure` (internal token): resolves observed telemetry
  caller names to catalog business identity (name, criticality, critical journeys) and reports
  confirmed/unconfirmed for a given `depends_on` name. A caller name with no catalog binding is
  omitted, never fabricated (OBS-10-01 negative).
- `ClickHouseDependencyImpactSource` (`query-api/src/impact.rs`) replaces the always-empty
  `InMemoryDependencyImpactSource::default()` production wiring in `main.rs` (gated on
  `CATALOG_URL` being set, same pattern as `review::ReviewProviders`/`investigation::InvestigationProviders`).
  `service_exposure` reuses the same catalog endpoint self-paired to read the subject's own
  identity; `critical_processes` stays empty (`track-business-processes` is not built — never
  fabricated).
- Tests: 6 catalog-service Testcontainers-Postgres integration tests
  (`catalog_service_dependencies_integration.rs`) and 4 query-api tests against real
  Testcontainers-ClickHouse plus a `wiremock` catalog double
  (`dependency_impact_integration.rs`), including a test proving the catalog is never called when
  nothing is observed.

**Fast-follow — done.** Added `business_service_id` to the HTTP response chain (catalog's
`DependencyExposureItem` → query-api's `CatalogDependencyExposureItem`/`DependentServiceEdge` →
public `GET /v1/impact/dependencies` response) so the frontend has a target id to confirm against
— the original response shape had no id, only a name, which wasn't enough to call
`POST .../confirm`. A new "Services depending on this service" panel on the catalog service
detail page (`CatalogRecords.tsx`) calls `GET /v1/impact/dependencies?dependency=<operational_name>`
and offers a Confirm/Withdraw action per row (`useMutation` + query invalidation, same pattern as
`IncidentDetailPage`'s acknowledge/status actions). Playwright e2e (`catalog.spec.ts`,
`visual.spec.ts`) and a new Vitest unit test both pass.

## 4. What this plan deliberately does not do

- No automatic creation of a catalog `business-service` record from a discovered telemetry name.
- No automatic promotion of an observed dependency edge to "declared" — confirmation is always an
  explicit owner action, matching OBS-10-01's negative criterion ("unconfirmed mapping shown as
  unconfirmed, not omitted").
- No change to `manage-providers` (third-party dependency tracking) — that is a separate
  capability with its own gap table already tracked in `docs/plans/competitive-gap-analysis-2026.md`.

## 5. Sequencing and prerequisites

1. **Slice A — done.**
2. **Slice B backend — done.** Spec updated first (`spec/business/capabilities.yaml`,
   `spec/system.yaml`, `models/catalog.mdl`) and `bash scripts/spec-gate.sh` passed before
   implementation; `bash scripts/check-breaking-changes.sh origin/main HEAD` passed (no existing
   model/projection version was retyped). No new ADR: this implements a capability already
   listed under `observable-catalog`'s `provides` in `spec/system.yaml`, with no new component,
   ownership change, or authorization-model change.
3. **Slice B frontend — not started** (fast-follow, see above).

## 6. Decisions

Resolved before implementation:

- **Confirmation authority: either side's owner.** Both services must be readable by the caller;
  write access to either is sufficient (`require_write_on_either_service`,
  `catalog-service/src/dependencies.rs`).
- **Staleness: auto-expire — solved structurally, not with a timer.** No "observed" edge is ever
  persisted, so there is nothing to expire. See the design note under Slice B above.
- **External/unresolvable callees: route to `manage-providers`.** Not yet implemented — the
  endpoints shipped in this slice (`GET /v1/impact/dependencies?dependency=`,
  `POST /v1/impact/assess`) already accepted a provider name in `dependency`/`affected_service`
  before this change (per `impact.rs`'s original module doc comment), so no new routing code was
  needed to satisfy existing calls. A *dedicated discovery sweep* that walks all topology edges
  tenant-wide and classifies each unresolved callee as a `manage-providers` gap is a separate,
  larger feature (iterating the full topology rather than one named dependency at a time) and is
  not part of this slice's scope — it was the one piece of the original three-decision set that
  turned out not to be needed for the bug this slice fixes.
