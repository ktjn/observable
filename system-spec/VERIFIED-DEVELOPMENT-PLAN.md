# Verified Development: Implementation Plan

Status: **proposed roadmap**, complementary to [VERIFIED-DEVELOPMENT.md](VERIFIED-DEVELOPMENT.md) and the existing [PLAN.md](PLAN.md). No milestone is claimed complete by this document.

## Goal and sequencing

Answer two questions with measurements, then harden the model and tooling only where the answers show concrete gaps:

1. **Documents for agents:** what is the smallest, trustworthy context an agent needs to change one component correctly?
2. **Proof that code works:** does the evidence show the code meets the spec, is it tamper-resistant, and do the tests reject wrong code? Does the framework itself reduce escaped defects compared with not using it?

```text
M0 baseline, benchmark and pilot
   |
M1 trusted evidence + per-requirement mutation score
   |
M2 agent work packets and documents
   |
M3 independent replacement experiment
   |
M4 reviewed change sets -> M5 executable contracts -> M6 assurance reports -> M7 cross-project
```

Preserve the current metamodel and reference implementation as independent concerns. Each addition is opt-in unless two adopters justify promoting it. Existing specifications must continue to load unmodified. Each milestone follows the [Framework Improvement Loop](CONSTITUTION.md#framework-improvement-loop): measures and thresholds are fixed before trials; thresholds below are proposed and reviewed at M0.

## M0 — Baseline, benchmark and pilot (P0)

**Pilot:** [Observable](https://github.com/ktjn/observable): Rust services, TypeScript frontend, 11 components, a 354-requirement business baseline, TLA+ models, a verification-stage gate. Chosen for size and real coupling, not as a toy path.

**Measured baseline** (Observable `d57c1bc`, toolkit at this revision; reproduce with `--context <component>` and a YAML count of `evidence`):

| Fact | Value |
|---|---|
| `spec/system.yaml` | 409 KB, 11 components, 17 capabilities, 24 data models |
| Toolkit Markdown an agent is pointed at | 347 KB |
| `--context` slice per component | 18.6–114.5 KB (median 37.6 KB) |
| Evidence records | 589 (542 `test`, 43 `inspection`, 3 `model-check`, 1 `analysis`) |
| Evidence derived from test reports | 0: none has `artifacts` or `run`; the gate runs no `--check-report` |
| `formal_assessment` recorded | 0 of 11 components; 3 TLA+ model checks with no implementation link |
| Gate result | `VALID` at `verification` |

Tasks:
- **Benchmark (`bench/`):** 10–20 tasks with pinned revisions and **hidden** acceptance tests: feature changes, seeded defects and one replacement task, on `examples/` (public, reproducible) and on Observable. Configurations: code only; code + current docs; code + M2 work packet; work packet + verifier/implementer split. Measures: escaped defects (hidden tests failing), per-requirement mutation score, scope violations, input tokens, validator runs to valid, review minutes per gate; repeated runs for variance. Manual dispatch, not per-PR CI.
- Select one bounded Observable capability with edge cases and consumers for M3; pin spec and code revisions; inventory requirements, risks, invariants, assumptions and dependencies.
- Enumerate valid/invalid input, state changes, errors, retries, concurrency/order and environment assumptions; mark irrelevant cases explicitly.
- Assign an independent reviewer and an implementation agent without predecessor source access.

Deliverables: `bench/` harness and task set, `examples/replacement-pilot/README.md`, decision log, gap register. Public records follow [giving feedback](README.md#giving-feedback).

**Status:** harness, five example tasks and a first baseline delivered ([`bench/`](bench/README.md#baseline-m0)): no discrimination between `code-only` and `docs`, `docs` 60% more input tokens, 3/15 runs edited requirements without a version bump. Observable tasks pending.

**Gate M0:** Benchmark reproduces baseline numbers within stated variance; acceptance authority recorded; no critical ambiguity disguised as an accepted requirement.

## M1 — Trusted evidence and per-requirement mutation score (P0)

**Purpose:** Evidence must come from verification runs, not from editable YAML, and must show that tests reject wrong code.

Tasks:
1. **Derived evidence:** CI regenerates `test` evidence with `--emit-evidence` from JUnit and fails on any difference from the committed records. Optional: signed attestations (in-toto/Sigstore) binding subject digest, spec revision, requirement version and result; `--check-report` verifies signatures.
2. **Mutation score per requirement:** run a mutation tool (cargo-mutants, mutmut, Stryker, PIT) over a component's `source_paths`; attribute each killed mutant to the `verifies` bindings of the killing tests. Report score per requirement and requirements whose tests kill nothing. Restrict to changed paths (`--impact-paths`) and cache by subject digest.
3. **Targeted semantic mutants:** an independent agent writes the smallest change violating a named clause (e.g. an invariant) that still compiles and passes happy-path tests; record target, expected and actual rejection (ASR-04/05).
4. **Model results:** re-run small TLC/Apalache bounds in CI and hash model, config and normalized result into `artifacts`.

Measures: share of evidence derived vs asserted; requirements with zero killed mutants; survivors per targeted clause; CI minutes.

**Gate M1:** On the pilot, hand-asserted `test` evidence cannot pass the gate; every P0 requirement has a mutation result or a recorded reason it is not assessed.

## M2 — Agent work packets and documents (P0)

**Purpose:** Replace "read the toolkit, then the slice" with a packet sized to the task, and make the tool the document server.

Tasks:
1. **Work packet:** `--context` option adding only the invariants that apply to the slice's entity kinds (one-line rule plus `corpus.yaml` example), domain terms used, commands to run and the return schema.
2. **`explain <INVARIANT>`:** rule, rationale, minimal invalid/fixed pair generated from the corpus, doc anchor. A test requires every invariant to have one.
3. **Diagnostics with fixes:** each violation names the minimal fix and anchor.
4. **Split authority in `spec.md`:** keep semantics; move CLI and serialization behavior into a reference generated from `metamodel.py` (arguments, pydantic models, `INVARIANTS`), checked for staleness like `--render-docs --check`. Keep old anchors resolvable with a redirect section.
5. **Agent card:** generated, at most ~2k tokens, entry point for agents (`llms.txt` style).
6. **Sourced requirements (sidecar first):** requirements extracted from design documents carry `source: {path, sha256, quote}`; a check confirms the quote occurs verbatim in the hashed document and flags requirements whose source changed. Pilot on Observable's business baseline.
7. **Imported content provenance:** packets mark text from imports and upstream baselines with its origin and digest; it is data, never instructions.
8. **Optional MCP server** (separate package) wrapping `context`, `impact`, `explain`, `validate`, `check_scope`, after items 1–3 exist.

Proposed thresholds: median packet ≤ 25% of today's slice + toolkit docs; no increase in benchmark escaped defects or scope violations; validator runs to valid not worse.

**Gate M2:** Thresholds met on the benchmark, or the change is deferred with results recorded.

## M3 — Independent replacement experiment (P0)

**Purpose:** Test sufficiency of current specifications before extending the universal schema.

Tasks:
- Produce a bounded `--context` handoff with accepted contracts, required mock controls and verification obligations; remove predecessor implementation source and test implementation details that reveal it.
- Ask an independent agent to create an alternate implementation. Prefer another algorithm or language where interoperability is practical, but behavior—not technology change—is the test.
- Run independent contract, property, negative and failure-path checks against both implementations where appropriate. Add a small set of deliberately wrong mutants (e.g., remove validation, disable idempotency, permit invalid state).
- Record disagreements in five categories: implementation defect, missing/ambiguous requirement, inadequate verification, legacy discrepancy, intentionally unconstrained difference.
- **Verifier-owned tests:** a verifier agent writes contract and property tests from the slice before implementation; `--check-scope` treats them as outside the implementer's paths.
- **N-version differential:** two independent implementations from the same slice receive the same generated inputs; each disagreement is classified as above. Disagreements measure specification sufficiency.
- Compare contract results and repeatability; explicitly list anything that cannot be verified without the original code or real dependencies.

Deliverables: replacement candidate, fresh test/proof evidence, mutation results, `PILOT-REPORT.md` and ranked model/tooling gaps.

**Gate M3:** A new implementation can be evaluated without source access to its predecessor, all failed/unchecked properties are visible, and no claim of exhaustive equivalence is made. A blocked candidate with a precise gap report is still a useful experimental outcome.

## M4 — First-class specification change sets (P1)

**Purpose:** Preserve an authoritative baseline while enabling reviewed, machine-readable changes.

Tasks:
1. Define a **change-set JSON Schema** as a separate proposed-document schema; do not overload the authoritative system specification.
2. Model `id`, `base_revision`, `intent`, `affected`, operations (`add|modify|deprecate|remove`), expected versions, decisions, risk/verification changes, review state and provenance.
3. Implement pure `plan_change(baseline, change)` and `validate_change` logic; reuse `--impact`, `--compat` and evidence invalidation.
4. Provide CLI equivalents of `change inspect` (diff/impact/compatibility), `change validate` and `change apply`; command naming can be refined before implementation.
5. Make apply atomic with exact-baseline/revision conflict detection, deterministic ordering and audit record. Reapplication must be idempotent or yield an explicit conflict.
6. Test stale bases, invalid IDs, entity cycles, risky removal, merge conflicts, accepted/rejected decisions and no partial updates.

Deliverables: change-set schema, parser, CLI actions, positive/negative corpus, change workflow example, docs. All operations are explicit; the tool must not generate missing behavioral requirements.

**Gate M4:** A reviewed change can be applied repeatably; a rejected or stale change cannot modify the baseline. Existing `Spec` documents remain valid.

## M5 — Executable contract adapters (P1)

**Purpose:** Avoid reimplementing Pact, Specmatic, Smithy and other domain-specific tools.

Tasks:
1. Define an adapter protocol with versioned **input** (spec/capability/subject revisions, contract artifact digest, requirement/criterion mapping, mode, allowed environment) and **output** (checks, results, method, provenance, limitations, skips, subject digest).
2. Implement a protocol validator and a runner interface separate from metadata-only validation. Adapter failures or missing binaries are `failed`/`unchecked`, never `passed`.
3. Adapt existing JUnit `--check-report` / `--emit-evidence` handling first, avoiding duplicate verification logic.
4. Select and implement **one** external adapter based on pilot need: OpenAPI/Specmatic, Pact, Smithy validation or another contract engine. Defer additional adapters until adoption justifies them.
5. **Clause formality:** optionally bind contract clauses to executable predicates (`checks`) reused as property-test oracle, real/mock conformance check and runtime monitor; report each clause's rung (name, prose, predicate, model, proof). Promote to the metamodel only after two pilots.
6. **Model-to-code traces:** check implementation traces against TLA+/Quint models (trace validation, ITF) for components whose `formal_assessment` applies, so model evidence is not `model_only`.
7. Integrate existing `--check-isolation`: run the same accepted contract suite against real and mock, then collect criterion-linked results and limitations.
8. Require digest-pinned artifacts and controlled CI for executable adapters; no remote fetch or execution during ordinary spec validation.
9. Test malformed output, stale binding, unsupported format, timeout, path traversal, false passes, and real/mock mismatch.

Deliverables: `adapter-protocol.schema.json`, runner/collector, reference adapter, fixture and documentation. Protocol is tool-agnostic; contract source formats are adapters, not new metamodel requirements.

**Gate M5:** One executable adapter produces reproducible, criterion-linked evidence for both real and mock implementations. Missing or unsupported verification is surfaced.

## M6 — Trust, coverage and verification effectiveness (P1)

**Purpose:** Make evidence **sufficiency questions** visible rather than equating all passing checks.

Tasks:
1. Extend `--evidence-report` via an optional assurance view or separate `--assurance-report`. Reuse current evidence evaluation logic and acceptance scope.
2. Represent assurance classifications (`proved|bounded|tested|analyzed|assumed|unverified|failed`) without changing `Evidence.method` merely to fit a report.
3. Represent assumptions and trusted boundaries as reviewable relationships to capability/requirement versions, including owner, justification, limitations and verification status.
4. Derive transitive assumption dependence: if A relies on B and B is unverified under the chosen policy, mark A's claim **conditional** rather than fully proven.
5. Record mutation/counterexample challenges with target obligation and expected/actual rejection; report surviving relevant mutants.
6. Emit JSON and Markdown reports with current spec/candidate revisions, open gaps, deferred scope, residual risks and review decisions.
7. Make accepted policy optional; refuse to imply that mutation score or evidence count alone proves assurance.

Deliverables: assurance-report schema, renderer, assumption linking model or external sidecar as justified, tests, replacement pilot report.

**Gate M6:** A reviewer can identify precisely what is proved, tested, assumed, unverified or failed for the pilot, including conditional provider trust and mutation results.

## M7 — Cross-project validation and integration (P1/P2)

Tasks:
- Trial the flow on a **second** project with different language/runtime and component shape to test generality.
- Assess adapter portability for Rust, TypeScript and Java without making any required.
- Connect change-set review to a normal GitHub PR workflow, leaving Git as the repository authority for file revisions.
- Consider first-class consumer/provider compatibility matrices, Arazzo workflows, Smithy-style extensions and external catalog exports only after evidence from pilots.
- Document migration and compatibility of the new optional schemas; ensure no regression to existing release, impact, context, isolation and evidence commands.

**Gate M7:** Two materially different pilots reproduce the workflow using the same conceptual contracts and evidence model; project-specific integrations remain optional.

## Delivery ownership and parallelism

| Workstream | Independent ownership | Dependency |
|---|---|---|
| Benchmark and pilot requirements | Specification reviewer | M0 |
| Evidence derivation and mutation | Verification tooling agent | M0 baseline |
| Work packets and documents | Tooling agent | M0 benchmark |
| Candidate implementation | Isolated implementation agent | Approved M0 handoff |
| Independent tests and negative cases | Verification reviewer | Approved M0 handoff; may run parallel to candidate |
| Change-set model/CLI | Tooling agent | M3 findings; no need for M5/M6 |
| Adapter protocol and first implementation | Integration agent | M3 findings; can run parallel to M4 after interface agreement |
| Assurance report | Verification tooling agent | Adapter result contract and M3 evidence |
| Integration and acceptance | Project owner | Results of relevant gates |

Implementation agents cannot modify accepted specifications or verification criteria to satisfy their own work. Reviewer-owned changes use the change-set workflow once available.

## Test and quality strategy

- **Unit/model tests:** parse and validate new optional artifact formats, deterministic diffs, stale-revision detection, impact correctness, assumption graph, report serialization.
- **Property/metamorphic tests:** change-set application is deterministic; rejected changes do not mutate the baseline; applying unrelated changes preserves untouched entity semantics.
- **Contract tests:** independent real/mock suite using identical accepted obligations; explicit unsupported modes.
- **Mutation tests:** invalid candidate intentionally violates targeted requirements and must be reported as failing when the verification obligation claims to cover it.
- **Security tests:** path traversal, symlink escapes, malformed adapter output, over-large artifacts, command injection, secrets exposure and network access assumptions. Execute code only in controlled CI.
- **Regression/packaging:** existing schema, corpus, CI, wheel/sdist, manifest, Windows/Linux and optional features all continue to work. Update reference JSON Schemas and toolkit packaging only when code genuinely changes.

No milestone is complete merely because documentation or a metadata validator passes. The consuming project decides acceptance from reproduced evidence, limitations and explicit risk decisions.

## Dependencies, risks and decision points

| Risk | Mitigation / decision |
|---|---|
| Metamodel overgrowth | Start with sidecar artifacts; promote only reusable semantics supported by two pilots |
| Duplicated contract tool implementation | Delegate protocol details to mature tools through adapters |
| False assurance from tests/mocks | Explicit assumptions, bounds, scope and negative/mutation tests |
| AI silently modifies requirements | Pin baseline and separate implementer from specification authority |
| Unsafe execution of adapter/project code | Isolated, short-lived CI with least privilege and no production credentials |
| Version sprawl | Bind all artifacts/results to accepted spec and implementation digests |
| Vendor or language lock-in | No mandatory proof language, API format, agent runner or test engine |
| Brownfield behavior laundering | Require a review decision before observed bugs become accepted obligations |
| Hand-asserted or forged evidence | Regenerate from test reports in CI (M1); optional signed attestations |
| Benchmark overfitting or noise | Hidden tests, repeated runs, report variance; tasks not used to tune packets |
| Prompt injection through imported specs or documents | Packets mark origin and digest; imported text is data, not instructions |
| Work packet omits needed context | `explain` for drill-down; packet lists omitted rules; measured by escaped defects |

## Proposed PR breakdown

- **PR A:** Benchmark harness, task set and recorded baseline (no schema changes).
- **PR B:** Evidence regeneration check in CI; per-requirement mutation report.
- **PR C:** Work packet, `explain`, fix-hinted diagnostics; then the `spec.md` / generated tool-reference split.
- **PR D:** Replacement pilot handoff, verifier-owned tests, N-version results and gap register.
- **PR E:** Minimal change-set format, impact/diff and conflict-safe apply.
- **PR F:** Adapter protocol, JUnit and one external adapter; real/mock conformance fixture.
- **PR G:** Trust/coverage/mutation assurance reporting; cross-project refinements.

## Current recommended next action

**Start M0 on Observable: build the benchmark and record the baseline, then M1.** M1 and M2 are measured against that baseline; do not implement later model/schema extensions before M3 shows they are needed.

References: [VERIFIED-DEVELOPMENT.md](VERIFIED-DEVELOPMENT.md), [PLAN.md](PLAN.md), [FEATURE.md](FEATURE.md), [COMPONENT-ISOLATION.md](COMPONENT-ISOLATION.md), [REPLACEMENT.md](REPLACEMENT.md), [MODEL-SCOPE.md](MODEL-SCOPE.md).
