# AI System Development Constitution

**Optional development methodology.** This constitution describes one opinionated way to apply the [metamodel](MODEL-SCOPE.md); its rules, architecture choices, gates and acceptance criteria are not universally binding. Consuming projects select or adapt them.

Shared fundamentals for projects adopting this methodology. Track-specific sequencing: [greenfield](GREENFIELD.md) (new systems), [brownfield](BROWNFIELD.md) (existing systems). Metamodel: [`spec.md`](spec.md).

This document defines shared obligations; tracks define sequencing. Tools may check parts of an artifact, but gate decisions require review of its meaning and evidence.

## Fundamental Principle

Within this methodology, implementations are not the source of truth. The source of truth is:

1. Capabilities
2. Business rules
3. Invariants
4. Data contracts
5. API contracts
6. Verification specifications
7. Formal models (where applicable)

Code is one possible implementation of a verified specification.

## Why

- AI quality degrades as context grows: requirement interpretation, architecture discipline, cross-component consistency and traceability suffer.
- Small components, explicit contracts and layering bound the context each task needs.
- Tests, not code, are the executable specification:

```text
Capability → Contract → Data model → Tests → Code
```

---

# Artifact Rules

## Capabilities

- Format: [`spec.md` § 4](spec.md#4-capabilities).
- `Purpose`, `Consumers`, `Producers` and `Business value` are discovery context, not fields.
- Acceptance criteria → `Requirement.criteria`; verification results → `Evidence`.
- As long as the contract holds, the implementation may change freely.

## Invariants

- A condition that must always hold, e.g. inventory never negative; an order paid at most once; customer email unique.
- All architectural decisions must preserve invariants.

## Components

- Derived from invariants and consistency requirements, not technology categories; skill [`ddd`](.github/skills/ddd/SKILL.md) maps bounded contexts and aggregates to domains and components.
  - Bad: `Database`, `REST`, `Kafka` components.
  - Good: `Customer Management`, `Inventory Management`, `Payments`.
- Strong consistency inside a component; eventual consistency between components.

```yaml
components:
  - id: customer-management
    version: "1.0"
    layer: domain
    consistency: strong
    provides: [manage-customer]
    requires: [customer-repository]
    owns_data: [customer]
```

- Contracts and invariants belong to `capabilities`; requirements target capabilities, components or data models.
- No implementation details in component specifications.

### Independent component execution and programmable mocks

For projects adopting [component isolation](COMPONENT-ISOLATION.md), every component is independently runnable/invocable with substituted required capabilities; every provided capability has a provider-owned, versioned programmable mock for consumers. Consumer-owned `fakes` alone are insufficient. Mocks implement accepted behavioral contracts, support controlled scenarios and resettable state, and are verified against provider contract tests. Use separate integration tests with real providers. These are optional methodology obligations, not universal metamodel invariants.

## Data Contracts

- Every externally visible structure is explicitly defined.
- No implicit schemas; never infer or invent fields.
- `data_models` are authoritative; at implementation or version change, see skill [`modelable`](.github/skills/modelable/SKILL.md).

```yaml
Customer:
  id: UUID
  email: String
  status: [ACTIVE, BLOCKED]
```

## API Contracts

Every API defines: endpoint, version, request, response, failure conditions, status codes, idempotency, security. All APIs comply with organizational API guidelines.

## Verification

No implementation is accepted until all categories are addressed:

| Category | Covers | `Requirement.kind` | `Evidence.method` |
|---|---|---|---|
| Functional | Expected behaviors | `functional` | `test` |
| Semantic | Business meaning (e.g. `BLOCKED` denies purchase) | `functional` | `test`, `model-check` or `proof` |
| Contract | API compatibility, status codes, versioning | `functional` | `test` or `inspection` |
| Serialization | Encoding and decoding across required runtimes, payload boundaries | `functional` | `test` for conformance, `inspection` for static fixture review only |
| Concurrency | Races, lost updates, duplicate requests | `functional` | `test`, `model-check` or `proof` |
| Performance | Latency, throughput, resource limits | `non-functional` | `test` or `analysis` |
| Scalability | Expected load and data volumes | `non-functional` | `test` or `analysis` |
| Resilience | Timeouts, retries, partial failures | `non-functional` | `test` or `analysis` |
| Security | Authentication, authorization, input validation | `non-functional` | `test` or `inspection` |
| Observability | Metrics, tracing, logging, correlation IDs | `non-functional` | `test` or `inspection` |

- For generated contracts, compile or load generated artifacts in each required runtime. Execute producer-to-consumer boundary vectors for each supported direction and compare decoded values with the contract. Cover relevant precision, null versus omitted fields and identifier escaping. Record golden-file review as `inspection` for fixture review only. Use executable `test` results with target and version provenance to establish conformance.

## Formal Verification

- Assess per component and record the outcome as `formal_assessment`. Indicators: concurrency, distributed state, financial transactions, safety-critical logic, complex state machines, protocols.
- If applicable, produce TLA+/Alloy/Quint models, Lean proofs or state machines; see skills [`tla`](.github/skills/tla/SKILL.md) (concurrency, protocols), [`quint`](.github/skills/quint/SKILL.md) (typed state machines) [`alloy`](.github/skills/alloy/SKILL.md) (structure, relations) and [`lean`](.github/skills/lean/SKILL.md) (unbounded proofs).
- Record bounded checks as `method: model-check` with explicit `bounds` and unbounded proofs as `method: proof` ([`spec.md` § 8](spec.md#8-verification)).
- State the properties, assumptions and implementation details abstracted by each formal model. A bounded check establishes properties of the model within its declared bounds.
- For implementations accepting workspace paths, archives or generated code tokens, pair formal checks with concrete negative tests for the applicable trust boundaries. Test path confinement and symlink handling, archive expansion limits and rejection or safe encoding of invalid identifiers. Keep the affected obligation open until its implementation evidence passes.

## Layering

```text
Experience → Application → Domain → Infrastructure
```

- Higher layers may depend on lower layers, never the reverse.
- Domain logic must not depend on infrastructure details.
- Domains (`system.domains`) group cohesive components across layers; cross-domain dependencies are declared in `uses` and acyclic.

## Context Budget

- A component's complete specification fits on 1–2 pages (defaults: `max_provides: 5`, `max_requires: 8`, `max_owns_data: 4`); otherwise split it.
- Each AI task receives only the minimum necessary context: these fundamentals, one track document, the applicable skill (if any) and the target component's spec slice (`metamodel.py <spec> --context <component-id>`).

### Implementation Handoff

For each bounded change, give the implementer:

- The capability and expected outcome; accepted contract and data-model versions; affected invariants.
- For local multi-step APIs, the state transitions, confirmation/freshness obligations, committed writes and recovery for each failure outcome. An exception after commit does not imply rollback.
- The component boundary (`source_paths`, `test_paths`), permitted dependencies, relevant consumer/provider contracts, standalone harness and runnable dependency substitutions where component isolation is adopted. Include published programmable mocks for provided capabilities and their contract-suite evidence.- The component boundary (`source_paths`, `test_paths`), permitted dependencies and relevant consumer/provider contracts. The component's own tests live under `test_paths` and reach other components only through declared required capabilities, so the handoff is buildable and testable from its `--context` slice.
- Requirement IDs, measurable acceptance criteria, verification procedures and expected failure cases.
- Applicable formal-model conclusions, assumptions, open risks and active waivers.
- Allowed change scope and the evidence to return. Include neighboring contracts without importing unrelated implementation context.

Resolve missing behavior or contradictory contracts before dependent implementation. If the packet cannot fit the context budget, split the work or revisit the component boundary. The implementer returns the change, requirement-linked results, affected revisions and any unmet criteria; it does not silently redefine the contract to fit the code. A machine-checkable return (schema: `reference-implementation/handoff-return.schema.json`) lists per-requirement results, unmet requirements with reasons, changed paths and findings; `--check-return` rejects dropped requirements, stale versions, results outside the component, failures not listed as unmet and changes outside scope.

## Traceability

```text
Capability → Requirement → Invariant → Component → Contract → Test → Implementation
```

- Every test traces to a requirement; every implementation element traces to a capability.
- Test-first unit tests bind to the component sub-requirement (`refines`) whose criterion they elaborate; a test that elaborates no criterion reveals a missing criterion or sub-requirement.

## Acceptance

A system is complete only when capabilities, invariants, components, contracts, data models and APIs are specified; verification is complete; formal models are reviewed; performance and concurrency goals are met; traceability is established; and architecture constraints are preserved.

Implementation completion, verification completion and release acceptance are separate states. Record each only when its obligations have been met. A passing `--stage release` is not acceptance: record the decision (`system.acceptance`: who, when, at which revision) so tools can tell "passes" from "accepted" and notice an acceptance older than later evidence or code. The record is committed after the revision it names; under squash or rebase merges name a revision that stays on the main branch (the merge commit, with the acceptance added on top) or put the PR in `notes`.

### Gate Decision Record

Keep a short decision record alongside the specification; no particular tool or file format is required:

| Record | Content |
|---|---|
| Scope | Gate/level, capability or change, and exact artifact revisions reviewed |
| Adoption boundary | Whole product or bounded slice; existing authorities/tool map, repository root, validator/schema pin, native gates and external/deferred/unknown units |
| Responsibility | Who prepared the artifacts, reviewed the evidence and owns the acceptance decision; one person may hold several roles |
| Findings | Criteria checked, supporting artifacts, unresolved questions and affected consumers |
| Outcome | Pass, rework, or defer within an allowed adoption-level waiver; identify the requirements/risks that justify any deferral |
| Follow-up | Remediation owner, expiry, next action and which gate must be revisited |

- **Pass** permits the next step for the recorded scope. A passing schema or validator result is supporting evidence only.
- **Rework** keeps the affected gate open. Repair the earliest invalid assumption or artifact, then review dependent outputs again.
- **Defer** preserves visible debt through an allowed, bounded waiver. It does not mark the waived property verified. Release permits no waiver deferrals.

Review criteria for meaning, not merely presence: failure behavior, measurable thresholds, consumer obligations and formal-model assumptions must match the intended system. Inspect the linked execution artifacts before accepting a claimed result.

Boundary allowlists or transitional dependency waivers (e.g., `component-boundary-allowlist.txt`) are permitted only below Level 3 (`release`) and must follow a monotonic ratcheting rule (entries may only decrease or stay equal; CI fails on additions) until completely zeroed. Multi-schema relational databases must enforce explicit schema namespace ownership and schema-scoped user roles, with zero cross-schema foreign keys.

Use the [brownfield intake template](templates/BROWNFIELD-INTAKE.md) for existing systems. Separate observed classification from provisional handling policy; retain skips and missing provider/data mappings as open obligations. Contract/source bindings and local file hashes support review but do not replace source authenticity, build correspondence or native acceptance gates.

### Change and Reverification Loop

For a feature on an already-specified system, [`FEATURE.md`](FEATURE.md) sequences this loop per component.

1. Identify the requested behavior change and the last reviewed baseline. Trace affected capabilities, components, data models, consumers and requirements, including transitive dependencies (`--impact <id>`).
2. Run `--compat` as a structural pre-check. Record the required producer and consumer version pairings, check their behavioral compatibility and identify consumers that need migration. Define migration and recovery for breaking changes before implementation. See [contract compatibility](FEATURE.md#contract-compatibility).
3. Reopen the earliest affected gate. Update its artifacts and verification criteria, then issue a bounded implementation handoff.
4. Treat evidence affected by changed requirements, subjects or dependencies as historical until rerun. Record requirement version, subject revision and the relevant dependency versions with the new results; preserve earlier failures and justify any supersession.
5. Review new results against all affected obligations, including risk mitigations and consumer behavior. Record the gate decision and remaining work.

### Self-Improvement and Model Feedback

When discovery, implementation, verification, formal modeling or incident review reveals new facts (undocumented failure modes, hidden coupling, violated assumptions, unmodeled domain constraints or gaps in the metamodel/process itself):

1. **Surface the finding immediately** in the handoff return or [gate decision record](#gate-decision-record); never mask a missing contract clause, invariant or dependency with an ad-hoc code workaround.
2. **Update the system model**: feed discovered facts back into `capabilities`, `components`, `data_models`, `requirements`, `risks` or formal models, run `--impact`, and reopen the earliest affected gate.
3. **Evaluate framework improvements**: when a finding exposes an uncheckable rule or recurring blind spot in the metamodel, methodology or tooling, use the loop below before changing that authority.
4. **Report upstream without project specifics**: toolkit issues and reviews are public; follow [README § Giving feedback](README.md#giving-feedback) (metamodel and tool terms, a minimal synthetic example, no real names, URLs or requirement text).

#### Framework Improvement Loop

This is an optional methodology, not a new metamodel constraint. Correct affected system artifacts immediately; a framework experiment does not excuse a known system defect.

1. **Monitor and detect.** At bounded-task completion, gate reviews and incident reviews, inspect findings, failed checks, waivers, repeated rework, ambiguous rules and manual workarounds. Assign an owner and review cadence for recurring signals; record the source, artifact revision, observed behavior, frequency and impact. Separate observations from hypotheses.
2. **Scope the concern.** Reproduce it minimally and classify it as project intent, conceptual semantics, optional policy or reference-tool behavior ([authority boundary](MODEL-SCOPE.md)). A local preference or validator limitation alone does not justify a universal rule; seek cross-project evidence for shared semantics.
3. **Define the comparison first.** State the hypothesis, unchanged baseline, alternatives (including no change and a simpler/local fix), success thresholds and regression limits before trials. Choose relevant measures: missed defects, false positives, rework, review time, context size, runtime or compatibility failures; define units and denominators.
4. **Evaluate with hard facts.** Compare candidates on the same representative cases and conditions, including counterexamples and regressions. Retain reproducible commands, pinned revisions, raw results, sample sizes and repeated measurements where variability matters. Report costs, tradeoffs, uncertainty and contrary results; opinions, issue counts or a single passing example do not establish improvement.
5. **Decide and update minimally.** Record adopt, reject or defer, reviewer, supporting results and unresolved risks. Adopt only when the declared thresholds and regression limits hold; insufficient evidence means defer. Update only the affected authority and dependent docs/tests; regenerate `schema.json` and update `INVARIANTS`/`corpus.yaml` only when applicable. Check compatibility and migration needs before rollout.
6. **Close the loop.** Name a follow-up owner, review date or observation window, and rollback/rework thresholds. Measure the same signals after rollout against the baseline; retain, revise or revert according to the results. Feed new failures back into step 1; do not declare improvement merely because the change shipped.

Keep one compact improvement record alongside the finding or gate decision: concern and sources, owner, baseline/candidates, measures/thresholds, trial artifacts/results, decision/revision, and follow-up outcome. Sanitize public records under the feedback rules above.

---

# Metamodel Mapping

| Artifact | Metamodel (`spec.md`) |
|---|---|
| Capabilities | `capabilities` (`version`, `preconditions`, `postconditions`, `invariants`, `failure_modes`, `status`) |
| Invariants | `capabilities.invariants` |
| Components | `components` (`provides`, `requires`, `owns_data`, `status`, `source_paths`) |
| Data contracts | `data_models` (`schema_path`, `declassified_by`) |
| API contracts | Capability contracts, `requirements` and `data_models` (`capabilities.interface`) |
| Verification | `requirements` (`status`, `category`, `resolved_by`), `evidence` (`subject_revision`, `supersedes`) |
| Formal verification | `evidence.method: model-check` (with `bounds`) or `proof`; formal models in `provenance` |
| Layering | `system.layers`, `components.layer`, `system.domains`, `components.domain` |
| Context budget | `system.context_budget` (`max_provides`, `max_requires`, `max_owns_data`); per-component override `components.context_budget` |
| Waivers | `risks` (`mitigated_by`, `waives`, `expires`) |
| Traceability | Capability, component, requirement, data model and evidence references |
| Acceptance | `metamodel.py <spec> --stage release` (see [`spec.md` § 11](spec.md#11-metamodel-validation)) |
