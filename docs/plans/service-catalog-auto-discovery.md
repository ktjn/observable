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

**Not built, deliberately out of scope for this slice:** a "register and bind" action. No
create-service UI form exists anywhere in the frontend today (service creation is API-only,
`POST /v1/catalog/services`); building that form, with its own owner/criticality picker, is a
separate feature and would need its own scoping — adding it here would have exceeded "surface the
existing discovery data" into "build service registration UI," a materially larger change.

### Slice B — dependency graph wiring (`map-dependencies-and-impact`)

- Add `catalog.declared_dependencies` (new migration): `(tenant_id, service_id,
  depends_on_service_id, declared_by, declared_at)` — an explicit owner-asserted dependency,
  separate from the provider-dependency tables already present.
- Add a real `DependencyImpactSource` implementation (new type, e.g.
  `CatalogBackedDependencyImpactSource`) in query-api that:
  1. Calls `plan_topology`'s existing ClickHouse query to get observed `(caller, callee)` edges.
  2. Resolves each side through the catalog's bindings (internal read, same pattern as
     `fetch_service_catalog_enrichment`) to a `business_service_name` + criticality + journeys.
  3. Calls the new `declared_dependencies` read to get the declared edge set.
  4. Feeds both sets into the already-tested `flag_undeclared_dependencies`: edges present in
     observed but absent from declared get `mapping_confirmed: false, mapping_source:
     "observed_unconfirmed"`; edges present in both get `mapping_confirmed: true, mapping_source:
     "declared"`.
- Replace `InMemoryDependencyImpactSource::default()` in `main.rs` production wiring with this
  implementation; keep `InMemoryDependencyImpactSource` for unit/integration tests only (it
  already has `#[allow(dead_code)] pub fn new(...)` for that purpose).
- Web: surface `mapping_status: "unconfirmed"` edges in the dependency/impact view with an
  owner-confirmation action that writes to `declared_dependencies` (the only mutation this slice
  adds) — this is the OBS-10-09 "flagged for owner confirmation" UX, not currently wired to any
  screen.

## 4. What this plan deliberately does not do

- No automatic creation of a catalog `business-service` record from a discovered telemetry name.
- No automatic promotion of an observed dependency edge to "declared" — confirmation is always an
  explicit owner action, matching OBS-10-01's negative criterion ("unconfirmed mapping shown as
  unconfirmed, not omitted").
- No change to `manage-providers` (third-party dependency tracking) — that is a separate
  capability with its own gap table already tracked in `docs/plans/competitive-gap-analysis-2026.md`.

## 5. Sequencing and prerequisites

1. **Slice A — done** (frontend-only; no spec, data model, or backend contract change was
   needed, so no FEATURE.md impact/spec-edit cycle applied — only an existing read endpoint
   gained a frontend consumer).
2. **Slice B — spec first:** update `spec/business/capabilities.yaml`'s
   `map-dependencies-and-impact` description (remove "not yet built"), add the
   `catalog.declared_dependencies` data model to `spec/system.yaml`, and get explicit
   requirement/test approval per `system-spec/FEATURE.md` before touching code (AGENTS.md
   "Before Starting Any Implementation Task") — this slice does add a new table and a new
   production data-source implementation, so the full flow applies.
3. One component per PR (catalog changes separate from query-api changes), with its own
   Testcontainers integration test (catalog-service touches Postgres; query-api touches
   ClickHouse — both are real-dependency boundaries under the Testcontainers mandate).
4. Run `bash scripts/check-breaking-changes.sh` if `DependencyImpactSource`'s trait signature
   changes (it should not need to — only the implementation changes).

## 6. Open decisions (need an answer before implementation starts)

- **Confirmation authority:** who may confirm/reject an unconfirmed dependency edge — the
  dependent service's owner, the depended-on service's owner, or either? Affects the
  `declared_dependencies` write-authorization rule in catalog-service.
- **Retention of resolved-unconfirmed edges:** when an observed edge disappears from telemetry
  (traffic stopped), does the suggestion expire automatically or require explicit dismissal?
  Mirrors the already-settled "estimated_impact_labeled_as_estimate" pattern but needs its own
  decision for discovery staleness.
- **Cross-tenant/external callees:** `plan_topology` edges where the callee is outside any bound
  service (e.g., third-party API) should route to `manage-providers`, not
  `declared_dependencies` — needs a disambiguation rule (likely: unresolvable callee falls back to
  "external, unmapped" rather than silently entering the service-dependency suggestion list).
