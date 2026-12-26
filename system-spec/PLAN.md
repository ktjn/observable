# Roadmap: Greenfield & Brownfield System Specification

## 1. Goal & Scope

Lifecycle model, metamodel, and reference tooling supporting:

1. **Creating new systems (Greenfield)** — contract-first, phase-gated design, verification, and bounded implementation handoffs.
2. **Onboarding existing systems (Brownfield)** — incremental reverse-discovery, architectural debt waivers, characterization pinning, and safe strangler migration.

### 1.1 Document Structure
- [`CONSTITUTION.md`](CONSTITUTION.md): shared fundamentals, artifact rules, gate decision records, implementation handoffs, and change/reverification loop.
- [`GREENFIELD.md`](GREENFIELD.md): phase sequence, gates, implementation loop, AI Execution Rule, and prompts.
- [`BROWNFIELD.md`](BROWNFIELD.md): adoption levels, reverse discovery, waivers, characterization/migration loop, and prompts.
- [`spec.md`](spec.md): normative metamodel, stage invariant table (§ 11), and current reference format.
- [`MODEL-SCOPE.md`](MODEL-SCOPE.md): scope and authority boundaries (conceptual metamodel vs optional methodology, tooling and project policy).
- [`FEATURE.md`](FEATURE.md): changing an already-specified system (impact, compatibility, per-component handoff, re-verification).
- [`MODERNIZATION.md`](MODERNIZATION.md): questioning mechanisms of an onboarded system and deriving a next generation; [decision template](templates/MODERNIZATION-DECISION.md).
- [`WIRING.md`](WIRING.md) and [`templates/BROWNFIELD-INTAKE.md`](templates/BROWNFIELD-INTAKE.md): toolkit adoption guide and brownfield intake/gate template.
- [`.github/skills/<name>/SKILL.md`](.github/skills/): technique guides ([`tla`](.github/skills/tla/SKILL.md), [`alloy`](.github/skills/alloy/SKILL.md), [`quint`](.github/skills/quint/SKILL.md), [`lean`](.github/skills/lean/SKILL.md), [`modelable`](.github/skills/modelable/SKILL.md), [`ddd`](.github/skills/ddd/SKILL.md)).
- [`examples/`](examples/): end-to-end [greenfield](examples/greenfield/README.md) (incl. [`Inventory.tla`](examples/greenfield/Inventory.tla) and [`Inventory.als`](examples/greenfield/Inventory.als)) and [brownfield](examples/brownfield/README.md) walkthroughs.
- [`reference-implementation/`](reference-implementation/README.md): validator (`metamodel.py`), JSON Schema (`schema.json`), Alloy metamodel (`metamodel.als`), and invariant test corpus (`corpus.yaml`).
- [`archive/`](archive/README.md): historical [review log](archive/REVIEW.md) and [standards benchmark](archive/BENCHMARK.md).
- AI context per task: constitution + one track document + applicable skill + `--context <component-id>` slice.

---

## 2. Delivered Architecture & Metamodel (`spec.md`)

- **Lifecycle, Adoption & Stages** ([`spec.md` §§ 10–11](spec.md#10-lifecycle-and-evolution))
  - Entity `status` (`capabilities`, `components`, `requirements`, `system`): `draft` → `specified` → `verified` → `deprecated`.
  - Validation `--stage` (`inventory` → `discovery` → `architecture` → `verification` → `release`): 91 stage invariants + 10 `--compat` invariants (`REF`, `DATA`, `EV`, `RISK`, `STAT`, `CAP`, `COMP`, `DOM`, `REQ`, `COMPAT`), drift-tested against [`README.md`](README.md) and [`spec.md`](spec.md).
  - Brownfield adoption levels map to stages: Level 0 (`inventory`) → Level 1 (`architecture`, skipping standalone `discovery` because `architecture` enforces `CAP-01`) → Level 2 (`verification`) → Level 3 (`release`).
- **Explicit Interface & Data Contracts** ([`spec.md` §§ 4–5](spec.md#4-capabilities))
  - Cross-component capabilities declare `Capability.interface` (`operation`, `mode`, `request`, `response`, `idempotent`, `auth`, `errors` matching `failure_modes`).
  - Data models enforce single ownership (`DATA-02`, `DATA-03`), lineage classification propagation (`DATA-04`), and verified declassification (`declassified_by`).
- **Context Budgets & Artifact Bindings** ([`spec.md` §§ 3, 5, 8](spec.md#3-components))
  - Configurable system context budget (`max_provides: 5`, `max_requires: 8`, `max_owns_data: 4`) and `--context <component-id>` bounded slice export.
  - Physical bindings (`Component.source_paths`, `DataModel.schema_path`, `Evidence.subject_revision` / `timestamp` / `verifier`).
- **Architectural Waivers & Evidence Supersession** ([`spec.md` §§ 7–8](spec.md#7-risks))
  - Known violations (`layer-violation`, `domain-violation`, `dependency-cycle`, `shared-data-ownership`, `shared-storage`, `layer-policy`, `neutral-layer`, `hidden-channel`, `context-budget`, `verification-category`) allowed below `release` via `Risk.waives` with `mitigated_by` and `expires` (ISO date or stage); zero waivers permitted at `release` (`RISK-08`).
  - Evidence supports `model-check` (mandatory `bounds`) and explicit failure supersession (`supersedes`, `supersession_reason`).
- **Single Source of Truth & Formalization** ([`reference-implementation/`](reference-implementation/README.md))
  - Committed [`schema.json`](reference-implementation/schema.json) (`--schema`), drift-tested against `spec.md` format blocks.
  - `INVARIANTS` table in `metamodel.py`, drift-tested against `spec.md` § 11 and covered by [`corpus.yaml`](reference-implementation/corpus.yaml).
  - Alloy metamodel specification ([`metamodel.als`](reference-implementation/metamodel.als)).

---

## 3. Completed Roadmap

### Usable Development Process
- [x] Define gate inputs, review decisions, implementation handoffs and the change/reverification loop ([`CONSTITUTION.md`](CONSTITUTION.md), [`GREENFIELD.md`](GREENFIELD.md), [`BROWNFIELD.md`](BROWNFIELD.md)).
- [x] Walk a greenfield feature through discovery, design, verification, implementation and acceptance ([`examples/greenfield/README.md`](examples/greenfield/README.md)).
- [x] Walk a brownfield change through observed baseline, discrepancy review, characterization, failed-gate recovery, migration and acceptance ([`examples/brownfield/README.md`](examples/brownfield/README.md)).
- [x] Distinguish illustrative walkthrough decisions from actual execution evidence.

### Milestone 1: Normative Hardening & CI
- [x] Harden validator (`mitigated_by` references, unknown `--impact` IDs, requirement cycles, `avoidance`/`transfer` treatments and residual risk tracking).
- [x] Add sample `old.yaml` for `--compat`.
- [x] Enable `push`/`pull_request` triggers in `.github/workflows/metamodel.yml`.

### Milestone 2: Lifecycle, Exceptions & Binding Model
- [x] Specify and implement `status`, `--stage`, requirement `category`/`resolved_by`, evidence `model-check`/`bounds`/`supersedes`, `Capability.interface`, context budgets, and risk waivers (`waives`, `expires`).

### Milestone 3: Greenfield Workflow & Tooling
- [x] Split docs into `CONSTITUTION.md` + `GREENFIELD.md` with schema/invariant-citing prompts.
- [x] Implement `--context` slice export in `metamodel.py`.
- [x] Add traced end-to-end greenfield example and sample TLA+/Alloy models (`examples/greenfield/`).

### Milestone 4: Brownfield Onboarding Workflow & Tooling
- [x] Create `BROWNFIELD.md` defining the 4 adoption levels, 5-step reverse-discovery protocol, waivers and prompts.
- [x] Extend `--compat` with data contract compatibility for strangler migrations.
- [x] Add brownfield onboarding progression (`level0.yaml` → `level1.yaml` → `old.yaml` → `spec.yaml`).

### Milestone 5: Formalization
- [x] Commit `schema.json` with field descriptions and reference it from specs (step 1).
- [x] Assign stable invariant IDs in `spec.md` § 11 and cite them in validator errors and prompts (step 2).
- [x] Express stage-tagged checks as invariant data (`INVARIANTS`) driving `--stage` (step 3).
- [x] Drift-check `spec.md` format blocks against `schema.json` (step 4).
- [x] Add Alloy model of the metamodel (`reference-implementation/metamodel.als`) (step 5).
- [x] Add invalid spec corpus covering every invariant ID (`reference-implementation/corpus.yaml`) (step 6).

### Milestone 6: Onboarding Feedback
- [x] Diagram readability (`DIAG-FB-01`–`03`, [`archive/feedback/diagram-feedback.md`](archive/feedback/diagram-feedback.md)): persisted vs logical data models, models inside owner layer, per-kind node ID prefixes.
- [x] Scalable (Rust) onboarding (`SCL-FB-01`–`04`, `06`, [`archive/feedback/scalable-onboarding.md`](archive/feedback/scalable-onboarding.md)): selector `test_paths`/`fakes`, Cargo drift, `Evidence.environment`, domains orthogonal to layers (`DOM-01`–`03`).
- [x] Marketplace model (`MKT-FB-01`–`03`, [`archive/feedback/marketplace-model.md`](archive/feedback/marketplace-model.md)): `external` components (`COMP-11`), runtime-mediated `via`, `test_scope`, unbound components listed as unchecked.
- [x] Observable 2.0 adoption (`OBS2-FB-01`–`05`, `12`–`13`, [`archive/feedback/observable-2.0-adoption.md`](archive/feedback/observable-2.0-adoption.md)): `EXP-09`–`EXP-12`, check flags honour explicit `--stage`/`--compat`, planned-component domains, upstream baseline adoption; then (`OBS2-FB-07`–`11`) `--evidence-report`, `release_scope`, `holder`, criterion IDs, baseline imports (#113–#117).

---

## Verified development — new proposed track

The separately scoped [verified-development specification](VERIFIED-DEVELOPMENT.md) and [implementation plan](VERIFIED-DEVELOPMENT-PLAN.md) describe the next research-backed evolution. Sequence: **M0 baseline, benchmark and pilot (Observable) → M1 trusted evidence and per-requirement mutation score → M2 agent work packets and documents → M3 independent replacement experiment → M4 reviewable change sets → M5 executable contract adapters → M6 trust/verification adequacy reports → M7 cross-project adoption**. None of these milestones is marked complete. Existing metamodel invariants and project acceptance authority remain unchanged. The experiment comes before expanding the universal schema.

## Modelable v1.16.0 feedback

Baseline reported by the review: Modelable `70ea1f1f62aa194051772e01be1cad436c9b55f9`, toolkit `0.17.5`.

- [x] **2.1 — Modelable skill.** Make structural compatibility checks advisory. Require direction-specific contract validation, generated-schema validation with boundary payloads, privacy allowlists and executable verification for each required target. Exit when all passing evidence guidance requires checks beyond advisory output, Markdown links resolve and toolkit packaging tests pass.
- [x] **2.2.2–3 — Verification gates.** Update [CONSTITUTION.md](CONSTITUTION.md) and its gate walkthroughs to bind formal evidence to its abstract properties and require concrete negative tests at trust boundaries. Distinguish golden inspection from executable cross-runtime serialization evidence. Exit when synthetic gate examples show both missing-evidence rework and sufficient evidence to resume review.
- [x] **2.2.5 — Compatibility and reverification.** Define request, reply and symmetric event compatibility from the deployed consumers’ perspective. Record semantic changes and affected consumers in the [change workflow](FEATURE.md), with structural `--compat` as a pre-check. Exit when examples cover both directions and a semantic change invisible to structural comparison. Evaluate any new CLI contract separately after approving the workflow.
- [x] **2.2.4 — Lineage.** Check [spec.md](spec.md) and existing lineage enforcement before changing the format. Specify dependency capture for filters and derived values, multi-hop classification and verified declassification. Exit when examples trace a classified predicate across two hops and demonstrate the explicit declassification gate. Approve any invariant or schema change before adding failing corpus cases and implementation.
- [x] **2.2.1 — Visible gate limits.** Use existing validation findings to show active waiver IDs, targets, expiry and relevant scope limits in human-readable stage output. Define the output contract before implementation. Exit when CLI tests cover scoped and unwaived success, expired waivers, release rejection, JSON compatibility and exit codes.
- [x] **2.2.6 — Portable artifact pins.** Document checkout byte handling in [WIRING.md](WIRING.md). Preserve exact-byte SHA-256 verification and diagnose an LF-equivalent mismatch while retaining the failure. Exit when tests cover exact matches, CRLF-only drift, binary artifacts and unrelated mismatches.
- [x] **Section 1 — Modelable maintainer handoff.** [Record open gates](archive/feedback/modelable-onboarding.md#modelable-1160-verification-handoff) for workspace confinement, quantitative performance budgets, inventory and target parity, wire conformance, privacy and parser behavior, and portable evidence pins. Maintainers own adoption changes and acceptance. Close each gate against evidence from the affected checkout.

Complete the skill guidance first. Approve the verification, compatibility and lineage rules before introducing dependent checks. Review the waiver and artifact CLI contracts independently before implementation. Validate behavioral changes with failing-then-passing regressions, the reference suite and affected toolkit CLI tests.

## 4. Optional Next Horizons

- **Toolkit Distribution**: specified in [`PACKAGING.md`](PACKAGING.md) and [`packaging.yaml`](packaging.yaml); wheel/source distribution, installed CLI (`system-spec`), test suite in `tests/`, and safe offline resource export implemented and verified.
- **Codebase & Schema Drift Verification**: `--check-drift --root` covers Python and JS/TS imports, `Cargo.toml` path/workspace dependencies, tests (fakes or `test_scope: integration`) and schema field names (JSON Schema `properties`, also under a `#/$defs/…` pointer; Modelable `.mdl` types), listing what it cannot check as `unchecked`; next: other languages (Go, Java, tsconfig path aliases), schema formats (SQL DDL), field-type comparison.
- **Standards Crosswalk & Exporters** (see [`archive/BENCHMARK.md`](archive/BENCHMARK.md)): Mermaid diagram export implemented (`metamodel.py --diagram`); Backstage catalog and Structurizr DSL exports implemented (`--export`).
- **Cross-spec references & Hierarchy**: `system.imports` pins (`MKT-FB-01`), `system.exports`, subsystem realization (`Component.realized_by`), cross-level requirements (`<import-id>:<req-id>`), and `Member.stage` workspace overrides (#124) implemented; next: surfacing imported interfaces/data models in `--context`, and transitive pin/impact checks across more than one level.
