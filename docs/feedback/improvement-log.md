# Improvement log

Records for the Framework Improvement Loop (`system-spec/CONSTITUTION.md` § Framework Improvement Loop; AGENTS.md § Self-Improvement). One record per recurring signal. Observations are facts with a source; hypotheses are marked as such. Upstream reports (public) carry no Observable names, URLs or requirement text.

Record fields: concern and sources, class, owner, baseline/candidates, measures/thresholds, trial results, decision, follow-up.

Class values ([MODEL-SCOPE.md](../../system-spec/MODEL-SCOPE.md)): project intent, conceptual semantics, optional policy, reference-tool behaviour.

## IMP-001: Data model fields were never compared with their schemas

- **Source:** toolkit upgrade 0.16.0 → 0.17.5, 2026-11-27. 0.17.0 made `--check-drift` compare `.mdl` `schema_path` types with data model fields.
- **Observed:** 24 drift errors across 12 data models. Causes: snake_case vs camelCase names (all), `schema_path` without `#Type` (the first type in the file was compared), invented fields (`metric-point.labels`, `metric-point.value`, `*.timestamp_ns`), and five control models pointing at `models/admin.mdl`, which holds only `Member`.
- **Class:** project intent (spec was wrong), not a toolkit defect.
- **Fix applied:** `system.field_naming: normalized`; `#SpanRow`, `#LogRow`, `#MetricPoint` anchors; those three models now equal their `.mdl` projections (breaking, versions 1.0.0; storage unchanged). Nine Postgres storage models point at their creating migration.
- **Measures:** drift errors 24 → 0; unchecked items 46 → 55 (the nine SQL schemas are listed, not compared).
- **Open (hypothesis):** Postgres storage models stay unchecked because no `.mdl` row projection exists for them. Candidates: (a) no change, (b) add `.mdl` row projections and anchor them, (c) generate a field list from `information_schema` in a test. Measure: drift-detected mismatches per change, regeneration effort.
- **Decision:** defer (b)/(c). **Owner:** Tommy. **Review:** next slice that touches a Postgres data model.

## IMP-002: Requirements verified by unit tests of unrouted code

- **Source:** design-gap review 2026-11-23; plan `docs/plans/wire-unrouted-capabilities.md` (W0–W5c).
- **Observed:** 88 P1/P2 requirements were `verified` by unit tests in modules with no route or caller. Found by review and `cargo build` dead-code warnings, not by any gate.
- **Class:** optional policy (evidence admissibility).
- **Fix applied:** slices W0–W5c rewired the capabilities and moved evidence to `tests/*_integration.rs` through real routes.
- **Open (hypothesis):** a readiness check that rejects `method: test` evidence for platform requirements unless the provenance file is an integration test, or the tested module is reachable from a binary. Candidates: (a) no change (review only), (b) provenance-path rule in `spec-readiness.py --strict`, (c) dead-code warning count as a gate. Measure: unrouted-but-verified requirements found per review; false positives on legitimate unit-level obligations.
- **Decision:** defer until W6 completes, then trial (b) on the current spec and count false positives. **Owner:** Tommy.

## IMP-003: Tautological evidence tests

- **Source:** W5c (#1027); `services/admin-service/tests/resilience_drills_integration.rs`.
- **Observed:** evidence for OBS-19-04/05/08/09 asserted fixtures rather than behaviour; stays recorded until Playwright and `local-ci.sh --containers --exercises` run for real.
- **Class:** optional policy.
- **Decision:** observation only; track recurrence. **Owner:** Tommy.

## IMP-004: Storage grants hidden by owner-pool tests

- **Source:** W-slices, 2026-11-24.
- **Observed:** tables created after migration 041 lacked component role grants; tests running as the owner pool passed. Also: unqualified `CREATE` landed in `public` because migrations run with `search_path public,auth,control,alerting`.
- **Class:** project intent (test harness).
- **Rule in force:** test as `scoped_pool(owner, "observable_<component>")`; schema-qualify new tables.
- **Open (hypothesis):** a migration lint for unqualified `CREATE TABLE` and missing `GRANT`. Measure: grant/schema defects reaching review.
- **Decision:** defer. **Owner:** Tommy.

## IMP-005: Pre-existing SSRF and spoofable actor

- **Source:** W-slices, 2026-11-24.
- **Observed:** alert notification webhooks post to channel URLs without `TargetPolicy`; incident comment/link handlers accept `actor` from the request body.
- **Class:** project intent (security defect). A framework experiment does not excuse it.
- **Decision:** pending Tommy (separate PR question from 2026-11-24 is unanswered).

## IMP-006: Separate stage run in `spec-gate.sh`

- **Source:** 2026-11-06 finding: a check run skipped stage invariants. Upstream fixed this in 0.15.1; 0.17.5 `main()` runs `validate_spec(spec, stage)` in check mode whenever `--stage` is given (code inspection, `system-spec/reference-implementation/metamodel.py`).
- **Class:** reference-tool behaviour (resolved upstream).
- **Baseline:** keep the separate run (one extra validation, seconds). **Alternative:** drop it.
- **Decision:** keep as a cheap cross-check; comments and AGENTS.md no longer claim the skip. **Review:** next toolkit upgrade.

## IMP-007: Business baseline v2.7.4

- **Source:** `observability-spec` CHANGELOG 2.7.4 (2026-11-16).
- **Observed:** validator pin only; `spec/catalog.yaml` `as_of` differs; no requirement, criterion, risk or experience change.
- **Decision:** reject a `v2.7.4/` snapshot (churn without obligations); baseline stays `v2.7.3`. Snapshot again on the next content change.

## IMP-008: Agents skip the spec process on bounded fixes

- **Source:** agent benchmark baseline 2026-12-01, `bench/tasks/README.md` § Baseline (18 runs, repository at `d57c1bc`).
- **Observed:** in all 9 `docs` runs (repository with `AGENTS.md`, `spec/`, `system-spec/`) the agent fixed or rebuilt `decide-access` correctly, but none ran `scripts/spec-gate.sh` or `system-spec`, edited the spec or recorded evidence. `code-only` runs (spec, docs and instructions removed) were equally correct: 9/9 in both, 0 escaped defects.
- **Class:** optional policy (agent workflow); the tasks themselves are a measurement limit, not a spec defect.
- **Open (hypothesis):** the mandated workflow is not followed without enforcement, and the spec adds no correctness on tasks whose intent the code already encodes. Candidates: (a) no change; (b) a pre-push hook or CI check that runs the gate and `--check-scope`; (c) shorter, task-sized instructions (toolkit M2 work packet). Measure on the benchmark: gate runs per task, evidence updated, escaped defects, tokens. Needs tasks whose intent exists only in the spec before (c) can show an effect.
- **Decision:** defer until the task set discriminates. **Owner:** to assign.

## IMP-009: Drift parser read Modelable constraint keys as fields

- **Source:** modelable upgrade 2.2.0 → 2.3.2 (#1140), toolkit 0.17.5, 2026-12-26.
- **Observed:** `--check-drift` reported `properties of schema 'models/metrics.mdl#MetricPoint' undeclared in model 'metric-point': min`. The toolkit's `.mdl` field parser strips strings and parentheses from a type body but not nested brace blocks, so each `key: value` pair inside one is read as a field. Modelable 2.3.0's losslessness rule forces a `constraint { min, max }` wherever a narrowing `@wire(rust.type: ...)` override exists, so the construct went from unused to unavoidable. `reserved protobuf { numbers: [...] names: [...] }` has the same shape; `access { ... }` does not.
- **Class:** reference-tool behaviour (toolkit defect), not spec intent.
- **Fix applied:** reported upstream (`ktjn/system-specification#340`, fixed in 0.18.0, which ignores nested blocks); `metric-point` was pointed at the generated JSON Schema for one commit as a stopgap and returned to `models/metrics.mdl#MetricPoint` on the 0.18.0 vendor.
- **Measures:** drift errors 1 → 0 with the `.mdl` anchor restored; unchecked items unchanged at 64.
- **Open:** nothing in Observable. The stopgap is worth remembering: a data model may point at a generated contract schema, which is compared with a real JSON Schema parser, when the IDL parser is the thing at fault.
- **Decision:** closed. **Owner:** Tommy.
