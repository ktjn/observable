# Agent Instructions

These instructions are foundational mandates for any AI agent interacting with this repository.

## Core Mandates

- **No Unreviewed Merges:** Nothing can be merged or committed to the main branch without a human review.
- **Branch and PR Every Iteration:** Before changing files, create or switch to a dedicated short-lived branch for the current task. Commit work only to that branch, push it to GitHub, and open a pull request for every iteration.
- **Verification & Testing:** Every change must be thoroughly tested and verified before being considered complete.
- **Reusable UI Components:** The UI must be built using reusable components with minimal duplication. Always check for existing components in `apps/frontend/src/components/` and `apps/frontend/src/features/**/components/` before creating new ones. Shared logic should be extracted into hooks or utilities.
- **Testcontainers for Real Dependencies:** Backend changes that touch PostgreSQL, ClickHouse, Apache Iggy, object storage, OpenFGA, or another real containerized dependency boundary must add or update the narrowest applicable Testcontainers integration test unless the slice explicitly requires Docker Compose, kind, browser, or external-provider verification instead. If Testcontainers is not applicable, state why in the PR and name the replacement signal.
- **HTTP Integration Tests for Handler Changes:** Any change that adds a new code path to an existing HTTP handler — new routing logic, a new early-return branch, a fallback, or changed response shape — must include an HTTP integration test in `services/query-api/tests/it/http_api_integration.rs` (or a focused sibling file) that exercises the new path end-to-end via `tower::ServiceExt::oneshot`. Unit tests for pure functions are not sufficient on their own; the handler path itself must be covered so that refactoring or reordering handler logic is caught by the test suite. Use `mode: "interpret"` to avoid needing ClickHouse when the new path exits before query execution.
- **Specification Alignment:** All changes must align with the core architectural principles and specifications defined in the `spec/` directory, including the machine-checkable specification in `spec/system.yaml` (see `spec/22-system-specification.md`).
- **ADR and Spec Synchronization:** Any change to architecture, technology choices, deployment model, data model, security model, or roadmap scope must update both the relevant ADRs and the affected specs (including `spec/system.yaml`) in the same iteration. If no ADR change is needed, state why in the PR.

Refer to `spec/10-process.md` for the official development process and AI agent guidance.

## System Specification & Architecture Boundaries

The machine-checkable platform specification lives in `spec/system.yaml` and is governed by the toolkit in `system-spec/` ([CONSTITUTION.md](system-spec/CONSTITUTION.md), [BROWNFIELD.md](system-spec/BROWNFIELD.md), [DOMAIN-AGENTS.md](system-spec/DOMAIN-AGENTS.md), [spec/22-system-specification.md](spec/22-system-specification.md)):

* **Validation Gate (2.0 line):** `spec/system.yaml` includes the business specification (`spec/business/`, 354 `OBS-*` requirements). Until the target release, specifications must validate cleanly at **verification** stage; release stage is the exit check for that release ([docs/plans/business-spec-adoption.md](docs/plans/business-spec-adoption.md), Q7). Since toolkit 0.15.1 a check run with `--stage` also validates stage invariants; the gate still runs the stage on its own as a cheap cross-check:
  ```bash
  bash scripts/spec-gate.sh
  ```
  The gate runs the verification stage on its own and with `--check-artifacts --check-drift`, the business baseline check, the UX contract check, the strict readiness evidence policy and its regression tests. It is mandatory for every change, including spec- and docs-only changes. P0 progress per plan phase: `uv run --project models python scripts/spec-readiness.py --priority P0`.
  When a slice verifies an `OBS-*` requirement, set its status to `verified`, add one evidence record per criterion group with `criteria` naming the exact criterion strings, `requirement_version`, a `path::test_name` provenance and a `verifier`, and update its entry in `docs/plans/business-spec-gap.yaml`.
* **Bounded Context Slicing:** Before implementing or modifying a component, inspect its bounded spec slice:
  ```bash
  system-spec spec/system.yaml --context <component-id>
  ```
* **Mermaid Architecture Graph:** View current component hierarchy, capability dependencies, and data ownership:
  ```bash
  system-spec spec/system.yaml --diagram
  ```
* **Change Impact Analysis:** Determine all transitive dependees before changing a capability or data model:
  ```bash
  system-spec spec/system.yaml --impact <id>
  ```
* **Change Flow (contract-first):** For a change to capabilities, contracts, data models, or component boundaries, follow [FEATURE.md](system-spec/FEATURE.md) in this order. CI runs `scripts/spec-gate.sh` on every PR and push to `main` (`.github/workflows/specification.yml`); the steps below run locally, so record their results in the PR:
  1. `system-spec spec/system.yaml --impact <id>` before editing; list affected components, requirements, and `invalidated_evidence` in the PR.
  2. Edit `spec/system.yaml` (contract, versions, requirements) before the implementation; bump versions per the compatibility result.
  3. `git show main:spec/system.yaml > /tmp/old.yaml && system-spec spec/system.yaml --compat /tmp/old.yaml` must be `VALID`; a break needs a major bump, consumer migration, and prior `deprecated` status for removals.
  4. Implement, then rerun invalidated evidence and update the affected `evidence` records.
  5. When a change targets a single component, `git diff --name-only main | system-spec spec/system.yaml --check-scope <component-id> --changed -` must report nothing outside its paths (`--allow <path>` for lockfiles, docs, `spec/system.yaml`).
  6. Finish with the Validation Gate above.
* **Multi-Domain Coordination:** `spec/system.yaml`'s `system.domains` declares 10 logical domains (`identity`, `ingestion`, `processing`, `telemetry-storage`, `service-control`, `service-model`, `service-assessment`, `incident-response`, `investigation`, `operational-experience`), orthogonal to layers. When a feature, greenfield build, or brownfield discovery scope spans more than one of these domains, follow [DOMAIN-AGENTS.md](system-spec/DOMAIN-AGENTS.md): assign one coordinator and one accountable agent per affected domain before implementation starts, resolve shared schema/contract changes as predecessor tasks, and require requirement-linked evidence from each domain before the coordinator accepts cross-domain integration. A single-domain scope stays optional (see Role-Based Guidance below). Map DOMAIN-AGENTS.md's Coordinator role onto this repo's existing Coordinator role; a Domain agent is a Worker scoped to one domain.
* **Model Feedback:** Report any model gaps, hidden coupling, or adapter issues as feedback per `system-spec/CONSTITUTION.md` (Self-Improvement and Model Feedback). Correct the affected system artifacts (`spec/system.yaml`, `spec/business/`, ADRs) in the same iteration; never mask a gap with a code workaround.
* **Self-Improvement (Framework Improvement Loop):** At every task completion, gate review and incident review, inspect failed checks, waivers, repeated rework, ambiguous rules and manual workarounds per `system-spec/CONSTITUTION.md` § Framework Improvement Loop.
  1. Record each recurring signal in [docs/feedback/improvement-log.md](docs/feedback/improvement-log.md) (source, revision, observed behaviour, frequency, impact). Keep observations apart from hypotheses.
  2. Classify it: project intent, conceptual semantics, optional policy or reference-tool behaviour ([MODEL-SCOPE.md](system-spec/MODEL-SCOPE.md)). A local preference is not a universal rule.
  3. Before changing a gate, script, rule or process, declare baseline, alternatives (including no change), measures and thresholds; compare with reproducible commands and pinned revisions. Do not invent results.
  4. Decide adopt / reject / defer with the evidence; insufficient evidence means defer. Name a follow-up owner and review date, then re-measure after rollout.
  5. Upstream reports to `ktjn/system-specification` are public: metamodel and tool terms plus a synthetic example only, no Observable names, URLs or requirement text.
* **Before reporting:** Re-check the work against the original goal; fix in-scope gaps yourself (stale references, docs the change made inaccurate); report only what needs a decision or could not be verified, batched into one question.
* **Model Scope:** Treat [MODEL-SCOPE.md](system-spec/MODEL-SCOPE.md) as the architectural authority boundary: the metamodel is conceptual; methodology and validator are optional aids, and acceptance policy is this project's.

## Upstream specification alignment (v2.7.3 / 0.18.0)

- `spec/business/baseline/v2.7.3/` is an immutable source snapshot from `observability-spec` commit `a064fe2`, with SHA-256 manifest (prior `v2.5/` and `v2.6/` snapshots are retained). `spec/business/refinements.yaml` authorizes only recorded derived differences (currently implementation target, version and status); never silently rewrite business criteria.
- Upstream `observability-spec` v2.7.4 changes only its validator pin (no requirement, criterion, risk or experience content), so the baseline stays `v2.7.3`; a new baseline directory is added only for content changes.
- `system-spec-ref` `0.18.0` (`models/pyproject.toml`; `system-spec/` vendored from the `ktjn/system-specification` `v0.18.0` export, which releases the Framework Improvement Loop the previous vendor carried unreleased) is the validator baseline; always use `bash scripts/spec-gate.sh`. Re-vendor with `uv run --project models system-spec export <new-dir>` and replace `system-spec/` wholesale; the export is the contract, local edits to it are not.
- `system.field_naming: normalized` lets `--check-drift` compare snake_case data model fields with camelCase `.mdl` properties. A `.mdl` `schema_path` must name its type (`models/tracing.mdl#SpanRow`), and the data model fields must equal that type's fields; since 0.18.0 the field parser ignores nested blocks such as `constraint { min: 0 }` and `reserved protobuf { ... }` instead of reading their keys as fields. Postgres storage models point at their creating migration; SQL is not compared (`unchecked`), see IMP-001 in the improvement log.
- Preserve `holder` and criterion IDs in requirements and evidence. `EV-07` enforces allowed evidence methods, `EV-08` rejects blanket evidence, and `REQ-10` requires unique criterion IDs. P0 release scope never treats deferred P1/P2 as verified.
- All UX changes must pass `EXP-09..12`, in addition to browser-level behavioral and accessibility acceptance. Independent replacement and modernization flows remain opt-in until scoped and approved.
- Historical performance and formal evidence gaps are explicit in `docs/archive/plans/spec-alignment-v2.6.md`; do not upgrade their status without fresh proof.

## Technology substitution policy (2.0)

- Query and storage: ClickHouse SQL is the default execution path; DataFusion, VictoriaMetrics and VictoriaLogs require the benchmark and approval gates in ADR-005 and ADR-045. Do not introduce an alternate store without the accepted capability contract and authorization tests.
- UI: own visualization contracts and UX verification independent of rendering libraries. Grafana internal packages are optional adapters, not default dependencies (ADR-016).
- Authorization: apply tenant, purpose, action and resource checks server-side, including search, exports, existence-hiding and query access. Never rely on UI controls, or adopt OpenFGA as a substitute for application-level authorization (ADR-008).
- Do not rewrite business requirements or acceptance thresholds to justify new technology; attach comparable test evidence, negative security cases and an explicit decision for technology replacement.

## Business and UX verification obligations (2.0)

- Treat `spec/business/` and its baseline `spec/business/baseline/v2.7.3/` as authoritative business intent. Never edit the baseline. Do not edit business requirements to make generated implementation pass; apply approved changes through FEATURE.md with explicit impact and reviewer decision, and declare every changed or removed baseline element in `spec/business/refinements.yaml` (`scripts/check-business-baseline.py`).
- `scripts/check-ux-contracts.py` (part of `spec-gate.sh`) checks interaction completeness, failure-mode coverage, state reachability and scenario links; it is **not** browser verification and cannot prove a requirement link is semantically right.
- Before marking an OBS requirement `verified`, run every declared acceptance and negative criterion and attach current passing evidence **per criterion** (`Evidence.criteria` with stable provenance, `verifier` and `requirement_version`). `scripts/spec-readiness.py --strict` rejects blanket records without `criteria`, skipped or unsuperseded failing records, missing verifiers, and methods that do not fit the holder (platform: test/analysis/model-check/proof; organization/process: inspection/analysis).
- For each changed capability or UI experience, record linked `OBS-*` requirements, failure risks, affected UX interactions, invalidated evidence, scenario tests and independent verifier. Run negative tests for unknown/stale health, unauthorized access and action failure.
- New internal provider components must provide dependency injection, an independently runnable harness, a versioned programmable mock and a shared real/mock contract suite. Default-deny access and purpose-based authorization apply from initial implementation through `decide-access` (ADR-041), not only governance phase 8.
- Domain boundaries in `spec/system.yaml` reflect logical responsibility, orthogonal to layers; any new cross-domain dependency requires an explicit `uses` relationship and architectural review. `incident-response` must never use `investigation` (ADR-042).

See [Phase 0 assurance hardening](docs/plans/phase0-assurance-hardening.md), [UX contracts](spec/business/experience/ux-workflows.yaml) and [ADR-042](spec/adr/ADR-042-operational-domain-boundaries.md).

## Modelable Emitter Limitations (Manual Patches Required)

**Never hand-edit a file under a `generated/` directory.** Files generated from `.mdl` sources (e.g. `apps/frontend/src/api/generated/`, `libs/observable-storage-contracts/src/generated/`) are overwritten by `scripts/regenerate-models.sh` and must never be edited directly to add or change fields — doing so silently drifts the generated code from its `.mdl` source of truth, and the next regeneration silently reverts the hand-edit, breaking anything that depended on it. To add or change a field, edit the relevant `models/*.mdl` file and run `scripts/regenerate-models.sh`; the only edits allowed directly in a `generated/` file are the documented manual patches listed below, which the script is not yet able to apply automatically.

The modelable codegen emitter (PyPI 2.3.2, pinned in `models/pyproject.toml` and `models/uv.lock`) has known limitations that require manual post-processing after regeneration. Modelable 1.8.0 supports shared binding declarations across the workspace: declare the `ch-observable` adapter once in `models/tracing.mdl` and reference it from the logs binding; do not reintroduce duplicate adapter declarations.

- **`tracing.mdl`'s regeneration freeze is lifted.** Modelable 1.10.0–1.13.1's Rust emitter emitted an orphaned `impl From<TracingSpanV1SpanKind> for TracingSpanRowV1SpanKind` (and the `StatusCode` equivalent) for `SpanRow`/`SpanEventRow`'s ClickHouse-forced-`String` enum fields, referencing a projection enum type that was never actually defined — the generated Rust did not compile. Fixed upstream in [ktjn/modelable#710](https://github.com/ktjn/modelable/pull/710) (root cause: `_lineage_enum_from_impl_lines` in `rust.py` didn't check the same `clickhouse_row` condition the struct-field renderer uses to force `String`), shipped in modelable 1.13.2. `models/tracing.mdl` now declares its own `@wire(json.fieldCase: "snake_case")` hint and its generated artifacts are regenerated normally like every other domain — there is no longer a frozen-file allowlist in `scripts/check-generated-drift.sh`/`scripts/local-ci.sh`.

- **Row/event projections need their own `@wire(json.fieldCase: "snake_case")`.** As of 1.13.0, a projection no longer inherits `@wire(json.fieldCase: ...)` from its source entity — omitting it makes the Rust emitter add explicit camelCase `#[serde(rename = ...)]` attributes to ClickHouse-bound row structs, which breaks column-name matching against the actual (snake_case) ClickHouse schema. `logs.LogRow` and `tracing.SpanRow`/`SpanEventRow` all declare this hint explicitly now; do the same for any new ClickHouse-bound projection.

- **Rust ClickHouse enum serialization** (issue #119, partially fixed): clickhouse-rs 0.15 panics on `serialize_unit_variant` for String columns — typed enums cannot be used directly as `String` ClickHouse column fields. `TracingSpanRowV1.span_kind` and `.status_code` are kept as `String` (SCREAMING\_SNAKE\_CASE values) rather than the typed enums that modelable generates. The `From<TracingSpanV1>` impl in `tracing_span_row_v1.rs` converts enum values to strings via explicit match. This is now the emitter's default behavior for ClickHouse-bound enum fields (no manual patch needed as of 1.13.0), except for the orphaned-impl bug noted above.

- **A narrowing `@wire(rust.type: ...)` needs a `constraint`, and `EMIT008` is expected.** Modelable 2.3.0+ rejects a `rust.type` override that narrows an unsized `int` (`int` -> `u64`/`u32`/`i32`) unless the field carries a `constraint { min, max }` proving the declared domain fits. All 13 such fields in `logs`/`metrics`/`slos`/`tracing` carry one. The `rust` and `typescript` emitters cannot represent a value constraint, so since 2.3.2 they drop the annotation and report `WARN [EMIT008] ... does not represent value constraints` per declaration -- expected, non-blocking, and the reason `scripts/regenerate-models.sh` prints ten of them. Only `json-schema` consumes the constraint, as `minimum`/`maximum`. Do not remove a constraint to silence `EMIT008`; that reintroduces the C09 error.

- **Rust enum variant casing**: The emitter emits enum variants verbatim from `.mdl` source (SCREAMING\_SNAKE\_CASE), which triggers `clippy::upper_case_acronyms`. Suppressed via `#![allow(clippy::upper_case_acronyms)]` in `libs/observable-storage-contracts/src/generated/tracing.rs`. Do not remove that allow — re-add it after any regeneration that touches the tracing module file.

- **Rust NamedType warnings** (issue #120, partially fixed): The Rust emitter emits `WARN [EMIT003]` for NamedType field references lacking `rust.type` adapter annotations. The warning fires even for models not targeting Rust (e.g., `nlq`, `dashboards`). The underlying field is still emitted as a bare Pascal-cased type name without an import — see the warning output when running `scripts/regenerate-models.sh`.

- **JSON Schema emitter does not honor `@wire(json.fieldCase: ...)`**: only the Rust and TypeScript emitters read that hint (`grep -rl fieldCase models/.venv/Lib/site-packages/modelable/emitters/` shows just `rust.py`/`typescript.py`). `contracts/schemas/<domain>/*.json` therefore uses the IDL's native camelCase property names even though the real wire JSON (Rust-serialized, matching TypeScript) is snake_case. `libs/domain/src/contract_schema_test.rs` converts field names to camelCase before validating against these schemas — that conversion exists only to work around this gap and should be deleted once modelable's json-schema emitter respects the hint.

Modelable 1.8.0 writes the canonical `registry-ids.lock` at the repository root when invoked with `modelable compile --registry-ids` (as both model scripts do), allocating stable small-integer ids for any `.mdl` semantic type declared `registry: true`. It is a tracked file, not gitignored — commit it alongside `.mdl` changes so ids are never silently reassigned. It is currently empty (`{}`) since no domain declares a `registry: true` type.

The `scripts/regenerate-models.sh` script runs both target compilations with the root registry lock, copies committed TypeScript/Rust artifacts, and applies the repository's documented TS import and Rust `From<&str>` patches automatically where required. Modelable remains a dev-time-only dependency; generated artifacts remain committed and are not produced by CI. After changing `.mdl` files:
1. Run `bash scripts/regenerate-models.sh` from the repository root.
2. Run `cargo fmt --all` to fix generated Rust formatting (also invoked by the script).
3. Run `cargo check --lib` to verify the Rust side compiles.
4. Run `bash scripts/check-generated-drift.sh` and confirm a second regeneration produces no diff.
5. Run relevant `modelable validate`, target compilation, and `modelable lineage <Type@version>` checks, then review `git diff --stat`.
6. If you changed an existing entity/projection version's fields (not just added a new version), run `bash scripts/check-breaking-changes.sh <base-ref> HEAD` — it fails if a field was removed, retyped, or renamed without bumping the version number. The local pre-push gate runs this check, including uncommitted model edits.

## Before Starting Any Implementation Task

1. **Read `spec/adr/README.md`** to scan the one-line decision summaries. Open and read in full any ADR whose domain overlaps with the task.
2. **Inspect the actual code every time** before editing. Read the relevant implementation, tests, scripts, specs, and docs for the requested slice; do not rely only on summaries or prior memory.
3. **Use the latest stable versions** of all dependencies:
   - **Rust crates:** check [crates.io](https://crates.io) for the current stable version before adding or updating a dependency. Use `cargo` commands to add, update, or lock Rust dependencies; do not hand-edit lockfile entries.
   - **npm packages:** check [npmjs.com](https://www.npmjs.com) for the current stable version before adding or updating a dependency. Use `npm` commands only (`npm install`, `npm update`, `npm audit`, `npm ci`); do not use yarn, pnpm, bun, or another package manager for npm work.
   - **Python packages:** prefer `uv` for Python dependency management. If a Python dependency change is needed before the repo is fully uv-managed, plan and document the migration to `pyproject.toml` plus `uv.lock` in the PR before adding or updating packages. Do not introduce new `pip`, `requirements.txt`, Poetry, or Pipenv workflows without an ADR-backed exception.
   - **GitHub Actions:** use the latest release tag of every action (e.g. `actions/checkout@v4`); check the action's release page if uncertain.
   - **Docker images:** prefer the latest stable version and pin Compose/local/Testcontainers images to `image:major.minor` at minimum. For production Dockerfiles and base images, use `image:major.minor.patch`; SHA digest is strongly preferred. When an image is used in both Docker Compose and Testcontainers, update every reference in the same PR and keep the versions identical unless the PR documents a deliberate compatibility exception.
   - Do not pin to an older version without a documented reason in the PR description.

## Do Not Use Git Worktrees

Work directly on branches in the main checkout (`git switch`/`git checkout`), not `git worktree add`.
Every worktree gets its own `target/` directory, and this repo's Rust workspace is large enough that a
from-scratch build per worktree costs many minutes. There is no reliable way to share `target/` across
worktrees from tracked repo config (Cargo resolves relative `target-dir` paths relative to whichever
`.cargo/config.toml` copy is running, which is per-worktree, not shared), so worktrees mean paying the
full Rust build cost again on every new one. If you need true parallel isolation (e.g. two agents
building on different branches at once), use a separate full clone instead.

## Package and Image Upgrade Rules

- Use the package manager native to the ecosystem. npm dependencies are updated with npm and nothing else; Rust dependencies are updated with cargo; Python dependencies are managed with uv or require a uv migration plan first.
- Latest stable versions are the default target for all package and image updates. Older pins require a concrete compatibility, support, or rollback reason in the PR description.
- Commit all dependency lockfiles changed by the native tool (`package-lock.json`, `Cargo.lock`, `uv.lock`). Do not manually edit lockfile package records except for conflict resolution that preserves tool output.
- Docker image upgrades must search all runtime and test references before editing: `docker-compose*.yml`, `Dockerfile*`, Helm values/templates, scripts, and Testcontainers fixtures. Compose and Testcontainers references for PostgreSQL, ClickHouse, Apache Iggy, object storage, OpenFGA, and similar real dependencies must use the same image version.
- For major package upgrades, image major upgrades, or Python uv migration work, keep the upgrade in a dedicated branch/PR with a rollback note and focused verification.

## MANDATORY: Before Pushing ANY Code

You **MUST** run `bash scripts/local-ci.sh` before pushing **ANY** code changes. No exceptions. GitHub Actions builds artifacts on pull requests and pushes to `main` (see `.github/workflows/build.yml`); validation suites run locally only (ADR-019).

**Note:** Pure documentation changes (files under `docs/`, `spec/`, or any `.md` files) are exempt from the full gate, but **not** from `bash scripts/spec-gate.sh`, which every change must pass.

**For any Rust code change — run this first, every time, no exceptions:**
```
cargo fmt --all
```
Run it before staging, before committing, and before local-ci. Rust formatting is enforced by the local validation gate and the explicit Docker `rust-ci` target. Artifact builds do not run validation. Do not skip this step.

`scripts/local-ci.sh` runs: CI policy tests, version/distribution metadata, Modelable validation and TypeScript/Rust/JSON Schema drift, model compatibility, Rust fmt/clippy/unit/integration tests, frontend typecheck/lint/build/unit/browser tests, playground build/smoke, Helm lint, Docker image builds, and Compose smoke/performance. Missing tools fail the default gate; explicit skip flags provide partial validation only.

Set `COMPOSE_PROJECT_NAME` to an unused name for isolated full-stack validation. Record the project name and any local Compose port overrides in the PR; preserve all assertions, polling windows, and performance thresholds.

Use flags to skip stages when Docker or Node are unavailable:
- `--skip-docker` — skip image build and smoke test
- `--skip-frontend` — skip all npm checks
- `--skip-helm` — skip Helm chart lint
- `--skip-smoke` — build image but skip smoke test

Independent stages run as concurrent lanes (checks, Rust, frontend, images); Compose smoke/perf runs after all lanes pass. Each lane logs to `.local-ci/<lane>.log`, and the gate prints per-stage timings at exit. The first failing lane stops the others; these flags change scheduling only, never coverage:
- `--serial` (or `LOCAL_CI_PARALLEL=0`) — run every stage sequentially in the foreground
- `--keep-going` (or `LOCAL_CI_KEEP_GOING=1`) — let the other lanes finish after a lane fails
- `LOCAL_CI_JOBS=<n>` — cap concurrent CI policy test modules (default: CPU count)

On Windows, prefer native Git Bash. If WSL invokes Windows `uv.exe`, the
Modelable drift check keeps temporary outputs under the mounted repository so
both environments see the same files. An unmodified WSL `/tmp` is unsafe for
this check because Windows and Bash resolve it differently and every artifact
can appear missing. Use Scalable's Docker/Rust validation path for a fully
Linux-hosted Rust check.

If any check fails, you **MUST** fix it before pushing.

## Regression Gate Stewardship

- Treat `scripts/local-ci.sh`, `tests/e2e/smoke_test.sh`, `scripts/perf-smoke.sh`, and Docker Compose verification services as protected regression gates.
- Before changing a regression gate, state the current coverage it provides and the exact coverage that will exist after the change.
- Never delete, weaken, skip, or quarantine a regression assertion unless the PR includes a replacement signal, linked issue, owner, expiry date, and explicit reviewer approval.
- Regression-gate changes must preserve existing build and product functionality. Run the narrowest affected check first, then the required local gate for the touched surface.
- Testcontainers tests are protected regression signals once introduced. Do not replace them with mocks, shared local databases, or broad smoke tests unless the PR explains the lost coverage and includes a reviewer-approved replacement.
- Performance-sensitive changes must run `docker compose up perf-smoke --abort-on-container-exit` or explain why the performance gate is not relevant.

## NLQ Quality Gate

Any change that affects the NLQ->IR->SQL pipeline — the system prompt, IR schema (`NlqIr`),
SQL templates, metadata injection, IR parser, repair loop, or eval test cases — must:

1. Include or update cases in `tests/nlq/cases.json` covering the changed behavior.
2. Run `python3 scripts/nlq-eval.py` against a running cluster and record the pass/fail
   summary in the PR description.
3. Show that the changed behavior now passes and no previously-passing case has regressed.

The eval harness is a protected regression gate. Do not weaken assertions without a
replacement signal and reviewer approval. See `spec/08-ai-ml.md` for the full
operation reference, design rationale, and feedback loop.

## CI and Scripts

- All non-trivial CI logic must live in `scripts/` and be runnable locally (see ADR-019).
- Migrations and smoke tests are handled automatically by Docker Compose.
- Run `docker compose up -d` to start the system and run migrations.
- Run `docker compose up smoke-test --abort-on-container-exit` to verify.

## UI Visual Verification

Run the visual suite **before and after any change that touches layout, CSS classes, component structure, or page-level routing**. It is not required for backend-only or documentation changes.

**Run:**
```bash
cd apps/frontend
npm run test:visual
```

This runs two spec files:
- `e2e/visual.spec.ts` — full-page screenshots of every main route (Traces, Logs, Services, Infrastructure, Alerts, Dashboards) with mocked data. No backend needed.
- `e2e/navigation.spec.ts` — clicks sidebar links, row drilldowns (trace -> detail, service -> detail), view toggles (List <-> Topology), tab switches (Alerts tabs), and panel-open states. Includes overflow regression tests.

Screenshots are written to `apps/frontend/e2e/screenshots/`. Review them visually — the suite will pass even if the UI looks wrong, because it's not doing pixel-diff comparison. Use your eyes on the output images.

**When to update the tests:**
- New page or route added -> add a test to `visual.spec.ts` following the existing pattern (mock auth + page data, `waitForSelector` on a stable landmark, `screenshot()`).
- New navigation flow or interactive widget added -> add a test to `navigation.spec.ts`.
- New context panel or slide-over added -> add an overflow regression test and a panel-open screenshot test to the `"panel overflow (regression)"` and `"panel screenshots"` describe blocks.

**Mock data pattern:**
All tests use `page.route()` to intercept API calls. Copy the mock structure from an existing test in the same spec file — all fixtures are at the top of each file. The auth mock (`mockAuth`) is a shared helper declared at the top of each spec. Mocked endpoints must match the glob patterns used by the real API (e.g. `**/v1/nlq`, `**/v1/tenants/**/logs/histogram**`).

## Role-Based Guidance

To maintain focus and governance consistency, adopt the appropriate mindset based on the task surface:

- **Coordinator:** Decompose the task, identify affected surfaces (spec, docs, architecture, code), and ensure all mandates are satisfied before opening a PR. For a scope spanning more than one `spec/system.yaml` domain, this is the DOMAIN-AGENTS.md coordinator: own the cross-domain dependency graph, resolve shared schema/contract work first, and aggregate each domain's evidence before accepting integration (see Multi-Domain Coordination above).
- **Worker:** Claim a GitHub issue, write a failing test (for bugs), and implement the fix/feature following native tool rules (cargo, npm, uv). On a multi-domain scope, a worker owning one domain's slice is that domain's accountable agent: it must not edit another domain's owned artifacts without an explicit handoff, and it returns requirement-linked evidence to the coordinator per DOMAIN-AGENTS.md's handoff/return contract.
- **Steward:** Review changes for compliance.
  - **Architecture:** Verify ADR alignment (e.g., Rust for data plane, ClickHouse for telemetry, tenant_id on every table).
  - **Spec & Docs:** Pass all phases of the `doc-review` skill; ensure ROADMAP.md and cross-links are updated.

### GitHub Issue Workflow

When picking up work from the backlog:
1. **Find:** `gh issue list --assignee="" --state=open --limit=50 --json number,title,labels --jq 'sort_by(.labels[].name | select(. == "bug")) | reverse | .[]'`
2. **Claim:** `gh issue edit <NUMBER> --add-assignee @me --add-label "in-progress"`
3. **Branch:** `git checkout -b fix/issue-<NUMBER>-<slug>` (for bugs) or `feat/issue-<NUMBER>-slug` (for features).
