# Observable Roadmap (2.0 line)

> **Status:** The 2.0 line is merged into `main`. The specification records `102/102` P0,
> `208/208` P1, and `41/41` P2 as verified. The P0-scoped release validator returned
> `VALID` locally and reported P1/P2 as `deferred`. Runtime evidence follow-up remains open.
>
> Outcome-based sequence for aligning Observable with the observability business specification
> (`spec/business/`, merged into [spec/system.yaml](spec/system.yaml)). Detail, decisions and risks:
> [docs/plans/business-spec-adoption.md](docs/plans/business-spec-adoption.md). Per-requirement
> status: [docs/plans/business-spec-gap.yaml](docs/plans/business-spec-gap.yaml).

## Open verification and decisions

- **W2b cost governance (deferred to 2.x):** `OBS-17-03/04/05/08` have unit-test evidence and
  await a cost data source for runtime coverage. Not a 2.0.0 blocker; see
  [cost governance](docs/cost-governance.md#not-covered).
- **W5c platform exercises:** Six Chromium cases passed for `OBS-19-04/05` with mocked APIs.
  The live 200-user load passed for `OBS-19-08` with zero errors and a 48.2 ms maximum
  per-view p95. For `OBS-19-09`, the default-profile run with a 500 ms writer flush
  originally missed all ten canaries; root cause was `storage-writer`'s consumer loop
  blocking on the flush timer instead of flushing durable sends immediately. The fix
  (`services/storage-writer/src/buffer.rs`) is merged (`f6de5c1a`); a 2026-12-11 rerun at the
  unmodified 500 ms default passed cleanly (zero spans unaccounted, ten firings, ten
  receipts, max 32 s detection). Default-profile acceptance is no longer open. The watchdog
  passed loss and recovery for all five targets (`OBS-29-06`). The harness branch is
  unpublished, and formal evidence replacement and obsolete-test retirement remain open.
  See [exercise results and profiles](docs/assurance-relocations.md#48-platform-exercises-w5c).
- **W6 operations assistant:** Owner decisions approved 2026-12-11 (query owns a dedicated
  Postgres schema; silence-alert-rule as the ordinary action, incident-escalate as the
  high-impact action with per-proposal catalog-owner approval; placeholder test-value
  policy limits; health-service recovery check). See
  [W6 plan](docs/plans/w6-operational-assistance.md#decisions-for-the-requester). Split into
  W6a (investigations, hypotheses, bounded evidence reads)/W6b (proposals, approval,
  execution, recovery, review)/W6c (platform onboarding). W6a's behavioral contract was
  approved 2026-12-11: [docs/w6a-investigation-contract.md](docs/w6a-investigation-contract.md).
  Implementation is underway in `services/query-api/src/assist/` (migration 097; investigation
  creation/dedup, pause/resume/cancel/takeover, budget enforcement, hypotheses and evidence
  citations with significance ranking, and the investigation-level service access check --
  all with real-Postgres integration tests). The D1/D2 incident-discovery worker is done
  (2026-12-19): `manage-incidents@^0.1` dependency and `context_budget.max_requires: 11 -> 12`
  bump on `observable-query`; `services/query-api/src/assist/discovery.rs` (migration 098,
  `assist.discovery_checkpoints`) consumes alerting's `alerting.state.v1` stream (fast path) and
  reconciles against two new internal routes on `observable-alerting`
  (`GET /internal/incidents?tenant_id=&since=`, `GET /internal/incidents/{incident_id}`) plus
  one new internal route on `observable-catalog` (`GET /internal/catalog/service-id`, resolving
  an incident's telemetry service name to a catalog service id) to start/link assist
  investigations automatically, with real-Postgres + wiremock integration evidence
  (`services/query-api/tests/it/assist_discovery_integration.rs`) recorded against
  OBS-38-01/08/09/10. Deviations from the original D1/D2 table are recorded in
  [docs/w6a-investigation-contract.md section 6](docs/w6a-investigation-contract.md#6-contract-changes-outside-query).
  The `/v1/assist/*` HTTP routes are done (2026-12-19):
  `services/query-api/src/assist/{reads,routes}.rs`, mounted in `main.rs` via
  `Extension<PgPool>` and a new `AssistAccessConfig` (not `AppState`, to avoid touching every
  unrelated `AppState{...}` test construction site). List/detail/pause/resume/cancel/takeover/
  audit per [docs/w6a-investigation-contract.md section 4.5](docs/w6a-investigation-contract.md#45-reads-and-actions-routes);
  `POST /v1/assist/investigations` always `409 worker_only`; every read/action checks the
  investigation's `scope_service_id` via `assist::access` first, so a restricted or nonexistent
  investigation both answer `404` identically. Added to `contracts/openapi/query-v1.yaml` and
  `spec/business/capabilities.yaml`'s `assist-operations` interface (three new failure modes:
  `manual_creation_rejected`, `inconsistent_investigation_state`, `accountability_unassigned`).
  Real-Postgres + wiremock evidence in
  `services/query-api/tests/it/assist_routes_integration.rs`, recorded against
  OBS-18-01/03, OBS-38-11/12/13/14/15/16 in `spec/system.yaml`. The `spec/system.yaml` data
  models (`assist-investigation`, `assist-action-audit`) are declared. The `--impact`/`--compat`
  comparison is done (2026-12-19): `--impact assist-operations` confirms the expected
  `observable-query`/`observable-web` surface; `--compat git:ccbb1e3f` reports the three new
  failure modes as an expected breaking change, resolved by bumping `assist-operations` to
  `1.0.0` (`COMPAT-08`) and refreshing all 50 of its evidence records' `subject_revision` after
  re-running the underlying tests -- see
  [docs/w6a-investigation-contract.md section 6](docs/w6a-investigation-contract.md#6-contract-changes-outside-query)
  for the full report. **Still not implemented, and blocked on a scoping decision**: the
  per-citation `decide-access` re-check (section 4.4's second bullet, OBS-18-07's other half) --
  citations are returned as recorded, without a second per-row grant check. This needs a new
  `decide-access` dependency on `observable-query` (another `context_budget.max_requires` bump,
  now from 12) with its own owner-approved decision before implementation, the same way D1/D2
  went through an explicit approval step -- unlike D1/D2, this one has not been scoped or
  approved yet.

## Direction

- Target: observability-spec **v2.7.3** (`a064fe2`): 348 active `OBS-*` requirements across 39 areas (99 P0, 208 P1, 41 P2; 6 superseded IDs retained), 21 business risks and workflows `UX-01`–`UX-15` (68 interactions, 137 scenarios). Preserve the established 99 P0 + 3 gating refinements for 2.0.0.
- Refactor the existing Rust/React platform. Breaking changes are allowed: no migrations, data
  preservation or compatibility with 0.x.
- Every change, including spec- and docs-only changes, passes `bash scripts/spec-gate.sh`
  (verification stage with `system-spec-ref 0.17.5`, baseline integrity, UX contracts UXC-01..09, strict readiness evidence policy).
  Track progress with `uv run --project models python scripts/spec-readiness.py --priority P0`.
- The 2.0.0 release requires a clean `--stage release` with `system.release_scope: [P0]`,
  including `EXP-07` and risks mitigated by P0. P1/P2 are reported as `deferred`. Expand the scope deliberately for 2.x.

## Preconditions and cross-cutting obligations

- **Phase 0 verification baseline:** Use `REQ-10`, `EV-07/08`, `EXP-09..12`, `--evidence-report`, and P0 release scope. Keep the immutable v2.7.3 business snapshot in `spec/business/baseline/v2.7.3/` (preserving `v2.5/`/`v2.6/`). Run `bash scripts/spec-gate.sh` and verify UX in the browser.
- **Authorization prerequisite:** Phases 1–3 and 6–7 must define tenant, role, purpose, evidence visibility, existence-hiding and elevation behavior before exposing new catalog, health, investigation or transaction capabilities. Phase 1 and 2 carry this as P0 exit requirements (`req-decide-access-fail-closed`, `req-catalog-access-control`, `req-health-access-control`) and negative scenarios in UX-01 and UX-07; phases 3, 6 and 7 carry it through OBS-25-02/25-03, OBS-23-05 and OBS-31-01..03. Phase 8 completes platform-wide governance; it must not defer security for earlier functionality.
- **Component isolation prerequisite:** Every new provider (`observable-catalog`, `observable-health`, `observable-response`) publishes injectable capability contracts, programmable mocks for success/failure/delay and state transitions, and real/mock contract tests. Independent execution is separate from the integrated release gate.
- **Experience completeness:** UX-01–UX-10 (2.0.0) and UX-11–UX-15 (2.x) are multi-step contracts; their declared interactions and negative paths are maintained in `spec/business/experience/ux-workflows.yaml`, with v2.7 reference acceptance cases in `spec/business/verification/acceptance-tests.yaml`. Structural validation alone does not prove usability.
- **Business intent preservation:** The upstream v2.7.3 baseline is vendored byte-identically with a SHA-256 manifest; prior snapshots (`v2.5/`, `v2.6/`) are retained. Derived requirements preserve accepted target, version and status, and adopt upstream holder and stable criterion IDs. Any future semantic deviation requires a recorded refinement, source impact and accountable decision.

Detailed acceptance and handoff rules: [phase-0 assurance plan](docs/plans/phase0-assurance-hardening.md). Domains: [ADR-042](spec/adr/ADR-042-operational-domain-boundaries.md).

## Specification alignment

- **Current authority:** `spec/system.yaml` plus included `spec/business/`, derived from `observability-spec` v2.7.3 (`a064fe2`). Prior snapshots (`v2.5/`, `v2.6/`) are retained for provenance.
- **Validation authority:** `system-spec-ref>=0.17.5` in `models/pyproject.toml` and the synced [System Specification 0.17.5 toolkit](system-spec/CHANGELOG.md#0175), the latest released version as of 2026-12-12.
- **Evidence:** enforce criterion IDs, holder-specific methods and explicit criterion coverage (`REQ-10`, `EV-07`, `EV-08`); use the validator's `--evidence-report` rather than interpreting unrelated passing tests as verified business obligations.
- **UX:** 68 interactions, 137 scenarios, 15 workflows (`UX-01`–`UX-10` for `2.0.0`, `UX-11`–`UX-15` for `2.x`); `EXP-09..12` and `scripts/check-ux-contracts.py` validate action coverage, reachable states and one-interaction negative failure scenarios. Browser and accessibility execution evidence remains a separate obligation.
- **Historical proof debt:** `req-ingest-delivery`, `req-component-compat`, `req-query-latency` and `req-ingest-throughput` are `specified` pending complete criterion coverage or a representative benchmark. Original records and provenance remain available; no new result is manufactured.
- **Readiness:** align `scripts/spec-readiness.py` with holder-specific `evidence_methods`; check P0 release scope only after all P0 obligations have evidence. See [archived v2.6 alignment plan](docs/archive/plans/spec-alignment-v2.6.md) for the historical proof-debt breakdown.

## Technology decisions and measured alternatives

- **Default query path:** Rust semantic query facade → scoped ClickHouse queries. Apache Arrow optional; DataFusion deferred until federation/custom execution shows an independently verified benefit ([ADR-005](spec/adr/ADR-005-arrow-datafusion.md)).
- **Frontend:** React/TanStack/Base UI retained; Observable-owned visualization contracts and adapters replace the old mandatory Grafana library assumption. Grafana integration remains optional ([ADR-016](spec/adr/ADR-016-grafana-visualization-strategy.md)). Proposed evaluation: [Designed adoption pilot](docs/plans/designed-adoption.md).
- **Authorization:** Zitadel/OIDC integration retained; purpose-bound, tenant-scoped and existence-hiding enforcement are required independent of whether OpenFGA is adopted. Prototype ReBAC requirements before committing to additional operations ([ADR-008](spec/adr/ADR-008-authorization-model.md)).
- **Storage experiment:** ClickHouse remains authoritative. Benchmark VictoriaMetrics for metrics first, VictoriaLogs for logs second; consider hybrid only after contract parity, security, correctness, storage/latency and recovery evidence ([ADR-045](spec/adr/ADR-045-victoria-storage-evaluation.md)).
- **Evaluation deployment:** Compose/single-node operation is a supported test profile. Kubernetes remains the production orchestration target, not a prerequisite for agent development or demos.

Do not declare technology replacements based only on vendor numbers or passing synthetic happy paths.

## Release model

- Each phase has an outcome, dependencies, the P0 requirements it must verify, and exit evidence.
- A phase is complete only when its P0 requirements are `verified` with `path::test_name` evidence,
  the listed workflows pass, and the listed risks have verified mitigations.
- Each phase starts with its own detailed plan (one run), then FEATURE.md slices, one component per PR,
  into `2.0`.

## Phases

| Phase | Outcome | Depends on | P0 to verify | Exit evidence |
|---|---|---|---|---|
| 0 | Business spec v2.7.3 imported with aligned validator, UX and evidence policy | — | — | `scripts/spec-gate.sh`: verification, reference/artifact integrity, UX contracts and explicit evidence report; immutable v2.7.3 provenance verified |
| 1 | Service model: business services, owners, criticality, coverage obligations (`observable-catalog`, domain `service-model`); policy decision point; authorize catalog reads before exposing them | 0 | OBS-01-01..04, 02-01..04, 27-01, 27-02, 27-04, 34-01, 36-01; `req-decide-access-fail-closed`, `req-catalog-access-control` | catalog maps OTel services; coverage status visible |
| 2 | Evidence trust: five-state health, last evidence, data quality, self-degradation (`observable-health`, domain `service-assessment`); authorized health reads | 1 | OBS-03-01..04, 13-03, 24-01, 24-02, 26-01, 26-02, 26-04, 29-03; `req-health-access-control` | UX-07; `risk-false-healthy` mitigated |
| 3 | Experience shell: complete multi-step UX paths, scope bar, baseline states, navigation, overview, a11y and restricted-access tests | 2 | OBS-13-01, 13-02, 20-01..04, 20-08, 21-01, 21-03, 21-08, 22-01..03, 22-05, 22-11, 24-03..05, 24-09, 25-01..03 | UX-01, UX-02, UX-09, UX-10 |
| 4 | Reliability objectives and performance expectations | 1, 2 | OBS-04-01..03, 06-01..04 | SLIs/SLOs per business service with approval and history |
| 5 | Alerting and response routing | 1, 4 | OBS-07-01..04, 07-08, 33-01 | `risk-missed-escalation` mitigated |
| 6 | Incidents and investigation (`observable-response`) | 3, 5 | OBS-08-01..03, 09-01..03, 09-08, 11-01, 23-01..05, 23-11 | UX-04, UX-06; `risk-misattributed-cause`, `risk-inconsistent-incident-state` mitigated |
| 7 | Dependencies, impact, journeys, business processes, transactions, batch; purpose-bound authorized transaction lookup | 1, 6 | OBS-05-01, 05-02, 10-01, 10-02, 10-07, 12-01, 12-02, 31-01..03, 32-01, 32-02 | UX-03, UX-05, UX-08; impact, customer and cut-off risks mitigated |
| 8 | Governance: access, PII, retention, audit, interoperability, cost | 1 | OBS-14-01..04, 14-08, 15-01, 15-02, 16-01, 16-02, 17-01, 17-02 | disclosure and audit-evidence risks mitigated |
| 9 | Platform trust and resilience | 2, 5 | OBS-19-03, 29-01, 29-02 | monitoring-outage and overload risks mitigated |
| 2.0.0 | P0 release | 1-9 | all 102 P0 (99 OBS + 3 gating refinements) | `spec-gate.sh` passes; strict readiness reaches 102; P0-scoped `--stage release` passes with no in-scope uncovered criteria or critical UX gaps; P1/P2 explicitly `deferred` |
| 2.x | Expand validated release scope to P1/P2: providers, synthetics, communication, on-call, AI services, autonomous operational workflows (area 38, UX-11/12/15), operational context and knowledge (area 39, UX-13/14), v2.7 refinements (`OBS-05-10`, `11-10`, `16-10`, `17-08`, `18-10`, `26-07`, `35-08`), and further UX requirements | per area | per-phase | Scoped release gate widened only after criteria and risk evidence (including v2.7 acceptance cases `V27-T01`..`T19`); no silent promotion from deferred to verified |

Detailed phase plan: [phase 1](docs/plans/phase1-service-catalog.md). Completed phase 2 and 3 plans and exit reviews were removed after closing; see git history (removed in the 2026-12 cleanup).

Strict P0 readiness reports 15/15 verified for Phase 1, including inspections recorded in
the [service catalog and asset governance record](docs/governance/service-catalog-and-asset-governance.md).
The [deployment inspection workbook](docs/plans/phase1-inspections.yaml) remains unsigned.
The [closure slices](docs/plans/phase1-service-catalog.md#11-phase-1-closure-slices) and
[S9 exit review](docs/plans/phase1-exit-review.md) document the earlier audit and the health,
reporting and objectives work for `OBS-01-03`, `OBS-01-04` and `OBS-02-04`.

Phase 8 can run in parallel with 2-7 once phase 1 lands. Its cross-cutting access and audit primitives required in earlier phases are prerequisites, not deferred phase-8 deliverables.

## Technology evaluation (non-blocking until an affected capability requires it)

- Define reproducible telemetry workloads, retention and cardinality distributions; record comparable ClickHouse and VictoriaMetrics ingestion, metric query and resource results.
- Separately exercise VictoriaLogs against real log UX-02/04 scenarios: faceting, search, tail, drill-down, and restricted-tenant security.
- Keep all experiments behind versioned storage capability adapters and real/mock contract tests; no backend swap without a separate ADR and rollback plan.
- Verify optional Grafana connectors only after the owned visualization model is functional.
- Benchmark single-node Compose and full Kubernetes topology separately; record the required operational burden.

## Cross-cutting tracks carried over from 0.x

These 0.x outcomes stay valid and are verified alongside the phases, not as separate releases:

- **Component independence** (ADR-035, [docs/component-decomposition.md](docs/component-decomposition.md)):
  new components (`observable-catalog`, `observable-health`, `observable-response`) follow the same
  isolation, contract and build rules.
- **Self-hosted distribution:** Compose evaluation, doctor, backup/restore drills and pinned install keep
  passing for the 2.0 topology (`scripts/release-candidate-suites.sh`).
- **Kubernetes operations:** Helm chart, runbooks, capacity guidance and failure drills are updated per
  phase; phase 9 owns their verification against OBS-29.
- **Governed adoption:** ingest limits, retention and purge, credential lifecycle and usage reporting
  feed phase 8 (OBS-14, OBS-17).

## System-specification alignment and change protocol (from `observability-spec` v2.7.3)

Merged from `observability-spec/docs/system-specification-alignment.md` and `CHANGELOG.md` (v2.7):

- **Toolkit & metamodel alignment:** The original 0.7.0 adoption introduced criterion IDs
  (`REQ-10`), obligation `holder`, `EXP-09`–`EXP-12`, and
  `VERIFIED-DEVELOPMENT.md` / `MODERNIZATION.md`.
- **Per-feature specification approval before implementation:**
  1. Capture the request and identify affected capabilities, risks, and experiences (`--impact`).
  2. Decompose into requirement and subrequirement obligations for each affected component (`spec/system.yaml`, `FEATURE.md`).
  3. Design positive, negative, boundary, and failure verification scenarios (including UI/UX where applicable).
  4. Iterate and obtain explicit approval of requirements and tests **before** implementation.
  5. Implement scoped by component and contract (`--check-scope`, `COMPONENT-ISOLATION.md`).
  6. Independently run tests, collect criterion-level evidence, separate coverage from confidence, and accept or reject the change.
  7. For rewrites, verify the replacement against the same approved obligations; never use old source code as the behavioral oracle (`system-spec/REPLACEMENT.md`).
- **Open owner decisions for `2.x` (areas 38–39, v2.7):**
  - ~~Autonomous actions permitted without human approval (`OBS-38-04`, `OBS-38-05`).~~
    Decided 2026-12-11: none -- every remediation requires per-proposal catalog-owner
    approval; only bounded evidence reads run automatically. See
    [W6 plan](docs/plans/w6-operational-assistance.md#decisions-for-the-requester).
  - ~~Remediation success evidence sufficiency (`OBS-38-06`).~~ Decided 2026-12-11:
    an independent post-dispatch health-service read, not the provider's own receipt
    (placeholder window/pass-rule values, see W6 plan).
  - Whether any agent or telemetry-policy objectives should be promoted to `P0`.
  - Regulated data classes permitted in operational context (`OBS-39-03`, `OBS-39-04`).
  - Child requirement numeric thresholds (`OBS-38-08`..`28`, `OBS-39-06`..`20`) --
    placeholder test values set for the first W6 slice only (cost = 20 provider calls,
    elapsed = 1h, retries = 3); production thresholds remain open.

## Independent verification and future modernization (parallel, not implicit release blockers)

- Select a bounded but meaningful capability (catalog authorization or five-state health) for an **independent replacement experiment** using the accepted contract and provider mock without prior implementation source. Record divergent behavior as spec gaps, not auto-changes to tests.
- Reuse current `--context`, `--check-isolation` and `--evidence-report`; evaluate future change-set and contract-adapter features from [VERIFIED-DEVELOPMENT.md](system-spec/VERIFIED-DEVELOPMENT.md) only after the pilot demonstrates a real need.
- Apply [MODERNIZATION.md](system-spec/MODERNIZATION.md) when comparing ClickHouse, VictoriaMetrics, VictoriaLogs and authorization technologies: requirement/risk traceability, measurable alternatives, parity, and new evidence determine replacement, not technological preference.
- Consider a native `SpecImport.mode: baseline` migration once tooling support and equivalent evidence are verified. Keep the SHA-256-checked baseline and refinement guard until then.
- Treat cross-repo `--workspace` as optional only if specifications become independently owned and deployed; avoid creating duplicate authoritative copies.

## Session-scoped push updates for read-only views (ADR-046)

- **Design:** [push-based read-only views](docs/plans/push-based-readonly-views.md) and [ADR-046](spec/adr/ADR-046-readonly-ui-push.md), revised after removal of `X-Tenant-ID` (PRs #945/#946) and simplified by design review on 2026-11-15.
- **MVP (Waves 0–5 verified):** same-origin cookie-authenticated native `EventSource` at `GET /v1/ui/subscriptions/events`, with view definitions carried on that same call (no separate registration lifecycle or subscription ID). Per-connection in-memory context only — no durable registry or lease. Query-backed snapshots and SSE delta/replace data (delta is a pass-through of an already-known op, never a server-computed diff), control/health/alerting publishers, one browser stream per tab, a fixed-size per-connection queue with disconnect-on-overflow, a small in-memory replay buffer for `Last-Event-ID` resume (falling back to reset), and invalidation fallback, tenant-switch/session-revocation safety and bounded recovery. Production service status (`/services`) and catalog service health (`/catalog/services/$serviceId`) views are migrated off fixed polling onto `useReadonlyViewSubscription`.
- **Wave 6 (P2 flow control and telemetry watermarks verified):** `storage-writer` coalesces committed ClickHouse span/log/metric batches into tenant-keyed `telemetry.watermarks.v1` visibility watermarks (`PUSH-016`); `query-api` conflates lagging replaceable view updates into a single authoritative `replace` carrying `supersedesThrough` (while resetting non-replaceable `log-tail` views rather than dropping history, `PUSH-021`) and validates session-bound batched applied-revision ACKs at `POST /v1/ui/subscriptions/{id}/ack` (`PUSH-022`); `observable-web` resumes deltas beyond `supersedesThrough` and batches applied-revision ACKs asynchronously without blocking rendering (`PUSH-023`).
- **Requirements:** `PUSH-001`–`PUSH-015`, `PUSH-017`–`PUSH-020` (P1, **verified**); `PUSH-016`, `PUSH-021`–`PUSH-023` (P2, **verified**). Preserves all existing `OBS-*` evidence and release-scoped obligations.
- **Non-goal:** authentication or tenant contract redesign. `X-Tenant-ID` is already removed; current `POST /v1/auth/switch-tenant` is reused.

## Non-goals for 2.0.0

- P1/P2 requirements (scheduled for 2.x, including areas 38–39, UX-11–UX-15, and the 7 v2.7 refinements).
- Data or configuration migration from 0.x.
- Replacing SIEM, financial transaction processing or automated remediation internals (spec boundaries).
