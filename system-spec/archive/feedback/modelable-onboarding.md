# Modelable onboarding feedback

Date: 2026-10-31. The findings below describe the original pinned baseline. Implementation dispositions follow; historical reproductions are retained.

Observed baselines:

- Modelable `0fead2321bdef11c72b2746eb57f3a8b0e327c94` (1.15.1).
- System-specification `00188b037797fd37240dab9a0a11c431815e3ac9`.
- Intake lives in Modelable at `docs/superpowers/specs/system-spec/`: product inventory, bounded compilation specification, vendored schema, source/environment hashes, characterization output and gate record.
- Local characterization: 221 passed, 2 skipped. Both skips require directory symlink support unavailable on this Windows host. No whole-product or release acceptance is claimed.

## Findings and proposed changes

| ID | Observed fact / gap | Proposed change and acceptance |
|---|---|---|
| MOD-FB-01 | Modelable already has authoritative `docs/architecture.md`, `modelable capabilities` and native gates. Its `modelable spec` command tracks dbt/FHIR/ODCS imports, not this metamodel. | Add an onboarding authority/tool map to the brownfield template: existing authorities, imported catalogs, system-spec document location, validator/schema revision and native gates. Test examples without implying that capability status or an imported schema is acceptance evidence. |
| MOD-FB-02 | The six product inventory boundaries are not fully characterized. A compilation slice can advance while browser/native/integration mapping remains open. The model has no explicit adoption scope or external component record. | Add a documented scope/dependency register first; distinguish whole-product, slice and external/deferred boundaries in gate records. Consider a later schema extension for external providers and excluded boundaries; missing consumers must never silently become resolved internal dependencies. |
| MOD-FB-03 | `DataModel.classification` defaults to `public` and has no unknown/provisional value. Brownfield discovery cannot safely infer classification for source previews, paths and user workspaces. | Permit explicit unknown/provisional classification at inventory, with a named review obligation and conservative handling policy. Require a reviewed value before accepting architecture/release; test propagation with unresolved sources. The Modelable slice uses `restricted` as a declared intake handling policy, not observed product metadata. |
| MOD-FB-04 | Evidence documentation permits an immutable source revision, but release validation compares `subject_revision` to the modeled subject's numeric `version`. The actual source commit differs from contract version `1.0`. | Separate subject contract version from implementation/source revision and bind both to the reviewed artifact. Do not merely accept arbitrary non-empty hashes: verify the binding or retain an explicit evidence-review gap. Regression: the actual source hash with a matching contract/source binding passes; stale subject version, stale source revision or missing binding fails. |
| MOD-FB-05 | Compilation is a multi-step local API: direct, preview, confirm/apply and discard. Direct and conversational paths differ; a post-commit cleanup exception means files already changed. Single `Interface.operation`, boolean `idempotent` and failure-name mappings cannot fully describe this protocol. | Document local-operation state machines, confirmation binding and committed/uncommitted outcomes in the handoff. Assess a later protocol/state-transition representation rather than inventing HTTP codes or treating every exception as rollback. Characterize stale preview, exact staged promotion, lock freshness, rollback and committed cleanup separately. |
| MOD-FB-06 | Native source/test/dependency/schema hashes and skipped-test details need sidecar records. The validator only parses `source_paths`/`schema_path`; it cannot verify closure or current execution artifacts. A context slice omits evidence and no tool resolves source paths against a declared root. | Define a repository-root and artifact/evidence binding convention, pin validator/schema versions, retain hashed execution metadata and report skips explicitly. Add optional checks for path resolution, source/schema drift and evidence artifacts without replacing native gates or weakening requirements. |

## Reproductions and evidence

- `cli/src/modelable/specs/tracking.py` declares `SUPPORTED_SPEC_KINDS = {"dbt", "fhir", "odcs"}` and stores `.modelable/specs.yml`.
- `cli/src/modelable/operations/compilation.py` defines the five captured top-level DTOs and `CompilationService`; `file_transaction.py` defines `FileTransactionCommittedError.committed = True`. The captured DTO field-name sets were compared against the actual source AST.
- `test_compilation_service.py::test_apply_rejects_changed_resolved_parent_even_with_same_bytes` and `::test_preview_rejects_symlink_that_escapes_workspace` skip with `directory symlinks are unavailable` (source lines 422 and 1136 at this revision). Separate skip diagnostics are retained with the onboarding evidence.
- [`metamodel.py`](../../reference-implementation/metamodel.py) accepts the intake at `inventory` and compilation slice at `verification`; the latter has one declared `verification-category` waiver expiring after verification. No waiver is removed and no metadata check is bypassed.
- Calling `validate_spec(compilation_spec, 'release')` produces eight `[EV-04]` errors for actual source-hash evidence, including: `Evidence 'ev-mod-comp-01' requires timestamp, verifier and subject_revision matching 'direct-compilation' version`. Timestamp and verifier are present; the source hash is not the subject version. Other release failures remain legitimate because status/coverage/remediation work is unfinished.

Reproduce from `reference-implementation/` with the repositories as siblings:

```text
python metamodel.py ../../modelable/docs/superpowers/specs/system-spec/inventory.yaml --stage inventory --json
python metamodel.py ../../modelable/docs/superpowers/specs/system-spec/compilation.yaml --stage verification --json
python metamodel.py ../../modelable/docs/superpowers/specs/system-spec/compilation.yaml --stage release --json
```

The final command is expected to fail; it is diagnostic evidence, not an acceptance command that should be made green by changing recorded revisions.

## Implementation disposition

| Finding | Implemented response |
|---|---|
| MOD-FB-01 | [Brownfield intake template](../../templates/BROWNFIELD-INTAKE.md) and constitution gate record now require existing authorities, command/tool distinctions, validator/schema pins and native gates. |
| MOD-FB-02 | Whole-product versus slice scope and external/deferred/unknown boundaries are explicit intake/gate records. Unresolved providers keep architecture open; external-provider resolution is deliberately not invented as new schema behavior. |
| MOD-FB-03 | Classification defaults to `unknown`; inventory requires an active `classification_review` requirement (`DATA-06`), architecture requires known classifications (`DATA-05`), and unresolved lineage cannot be bypassed by declassification. |
| MOD-FB-04 | `Spec.subject_bindings` records contract version, reviewed source revision and source hashes. Evidence can carry distinct `subject_version` / `subject_revision`; release rejects stale or absent bindings (`EV-04`, `REF-14`). The legacy version-valued format remains supported without a binding. |
| MOD-FB-05 | The intake template and implementation handoff require local operation transitions, confirmation/freshness, durable writes, rollback and committed-with-cleanup-error recovery. The protocol remains a review record; no executable state-machine validation is claimed. |
| MOD-FB-06 | Source and evidence file hash bindings, explicit `skipped` checks (`EV-05`), and optional `--check-artifacts --root` integrity checks are implemented. Context retains applicable source bindings. Git authenticity, build correspondence and semantic schema drift remain independent review/native-gate obligations. |

- New behavior has regression tests in [`test_onboarding.py`](../../reference-implementation/test_onboarding.py); new invariants have invalid corpus cases and the generated schema is updated.
- Migration: existing specifications omitting classification must state a reviewed value or inventory review obligation. Existing source-hash evidence must add explicit contract/source bindings; arbitrary hashes alone still fail release. Modelable's historical onboarding remains pinned to its original validator/schema and is not silently upgraded by this PR.
- Suggested future external-provider and executable-protocol schema extensions remain deferred design options. The requested workflow conventions are implemented without expanding the reference format into a deployment topology or protocol engine.

## Remaining adoption work

- Review these changes against Modelable's pinned intake before migrating that intake to the new schema and source-binding format.
- Preserve compilation's five owned top-level DTOs under one promotion boundary using the existing `Component.context_budget` override. Do not split the transaction just to satisfy the default four-model budget.
- Expand Modelable's dependency/ownership and nested-type map, run missing symlink coverage on a suitable host, establish measured quality requirements and review formal applicability before higher conformance claims.
- These notes retain the reporting and disposition trail required by [constitution self-improvement](../../CONSTITUTION.md#self-improvement-and-model-feedback); implementation does not close Modelable's open conformance gates.

## Evidence migration follow-up (2026-10-31)

- Scope: Modelable compilation at `8de5b55bf07cff4a619c6ae25f2c3368290d310b` (1.15.2), using validator/schema `b187e43628c7dc89935d17c2c382094ad37eb2eb`. The original inventory, schema, run and decision record remain historical; migration does not advance whole-product conformance.
- Reproduction: the old provenance string `evidence/characterization.txt; cli/tests/test_compilation_service.py::...` fails artifact checking. It combines two references and treats a nested spec-relative log path as repository-relative. Old release diagnostics also contain eight EV-04 version/source mismatches.
- Migration: use one root-relative provenance file plus a selector; hash execution logs, environment and tests separately. Bind each capability's contract version `1.0` to the reviewed source revision and three operation-file hashes. Six test files and those three source files match the original capture; dependencies and environment are recaptured.
- Local results: 221 passed, 2 skipped. Inventory and compilation verification pass with artifact checks and the existing category waiver; original capability/data compatibility passes. Five negative probes reject stale source/contract versions, a missing binding and mismatched source/log hashes. Release no longer reports EV-04 mismatches.
- Skips remain explicit: MOD-COMP-10 has a partial record naming both unexecuted directory-symlink cases and remains unverified. The eight passing records cover separate executed tests. EV-05 and the existing category/status/remediation obligations still block release.
- Disposition: document repository-root path resolution, one-file provenance, separate artifact maps, historical preservation and criterion-scoped skips in the brownfield guide/template. No validator behavior change is required. Artifact checks do not validate selectors, full dependency correspondence, Git authenticity or acceptance.
- Remaining work: transitive type/ownership/side-effect mapping, classification review, suitable-host symlink coverage, measured quality requirements and formal applicability. Maintainers retain acceptance ownership.

### Native-gate discovery: requested graph state

- The migration's required native gate exposed a pre-existing dense-graph node/control overlap. The unchanged browser test failed once in eight repeated runs; waiting for the actual Entity layout made the same no-overlap assertion fail in all eight runs. A 250 ms diagnostic sample retained the overlap.
- The old readiness checks could inspect nodes left from the previous graph mode, so a passing run did not necessarily exercise the requested layout. Characterization must establish that the requested state is rendered before asserting its geometry or other output. Preserve the original assertion and report product rework separately from a test synchronization fix.
- Repair: move navigation controls into a separate row above the canvas while preserving zoom/fit behavior and the existing zoom/no-overlap assertions. The test now waits for the requested layout, then checks zoom and fit interactions. The repaired test passed eight repetitions with eight workers; nine related graph/responsive checks and fifteen targeted graph unit tests also passed. A captured browser frame confirms controls remain outside the graph surface.
- Modelable publication still requires the full native gate on the repair commit; targeted results do not replace it. This discovery does not invalidate the separate Python compilation characterization or close whole-product browser acceptance.

## Dependency and suitable-host follow-up (2026-10-31)

- Modelable discovery at merged revision `3379c7c633f8b2690a4668cdb57abb5a07b9029d` records 141 internal source modules and nineteen declared dataclass shapes, plus providers, state ownership and direct/preview/apply/discard transitions. The original migration plan is archived; the ongoing onboarding specification remains active.
- Import reachability is distinct from runtime/provider topology. `AffectedDefinition` is imported from the workspace editor as a payload definition, not an LLM-provider call. OCI `push`/`pull` deliberately raise unsupported-operation errors; preview rejects OCI and direct execution surfaces that error. A named adapter is not evidence of a working remote integration.
- State review preserves the staging/promotion consistency boundary. Direct and conversational paths differ in lock/guard/overlap policy. Helper contention/filesystem exceptions need public error/adapter review; multiple file replacements with compensation do not establish crash atomicity. These remain explicit MOD-COMP-09 rework, not silently corrected contracts or passing conformance claims.
- Both previously skipped directory-symlink cases passed on Linux: two passed, zero skipped, against the original runtime source `8de5b55bf07cff4a619c6ae25f2c3368290d310b`. Retained output, JUnit, Python/locked dependency environment, image digest/ID and source hashes bind the result. New evidence supersedes only the historical MOD-COMP-10 partial record; Windows skip output and platform limits remain visible.
- Provenance discovery: the first `git archive` inherited Windows `core.autocrlf=true` and exported CRLF, contrary to the capture's assumed LF description. The active capture was rebuilt with explicit `core.autocrlf=false` / `core.eol=lf`, implementation/test bytes were checked against Git blobs, and the two tests passed again. No assertions, source tests or Windows privileges were changed.
- Disposition: extend the intake template with import/provider/ownership distinctions, actual export-byte verification, platform-scoped supersession and operation-variant/error/crash review. No metamodel/schema extension is needed for these review records. Quality categories, classification, shared IR/schema semantics, public failure review, formal assessment and whole-product release remain open.

## Error-boundary follow-up (2026-10-31)

- Source review distinguishes the Python compilation service, CLI, shared filesystem conversation, LSP serialization/request boundary and VS Code participant. The service's raw lock/IO families exceed the short frozen failure catalog; the model remains in rework rather than being silently relabeled complete.
- Five CLI regression cases reproduced empty user-facing output for transaction, workspace-lock, ledger-lock, filesystem and committed-cleanup failures. A CLI-only repair translates known operational failures into the existing Click error format, preserves nonzero status, and includes committed written paths and cleanup detail. Unexpected programming faults still propagate; Python service exception types and existing rich diagnostics are unchanged.
- Focused characterization after the repair passed 295 tests with six explicit platform skips, including existing committed-conversation behavior and real JSON-RPC happy-path coverage. The CLI subset passed 69 tests. These results do not establish every transport fault mapping or manual editor/model acceptance.
- Outcome is not surface status: a committed-cleanup exception remains a nonzero CLI result, while the shared conversation returns `kind: applied` with writes/audit/cleanup warnings. Ordinary apply failures may retain cleanup state or clear pending state depending on staging existence; VS Code cache retention alone does not prove retry eligibility. These distinctions require explicit recovery review.
- Compatibility probe: adding discovered operational failures to the frozen version reports `COMPAT-04` and `COMPAT-08`; a major bump removes only the version diagnostic, while `COMPAT-04` remains. The probe does not modify the specification. Consumer impact and baseline-correction disposition remain required; version changes are not a bypass for incompatibility.
- Disposition: extend the intake template with adapter-specific outcome/status/pending/retry records and a distinction between pre-existing model discrepancies and new implementation behavior. No metamodel/schema change is needed. CLI presentation can be remediated independently while the Python failure catalog, failure-path transport coverage and broader MOD-COMP-09 obligations remain open.

## Transport and successful-promotion cleanup follow-up (2026-10-31)

- Real stdio JSON-RPC characterization exposed a second cleanup path: when promotion returns normally but final staging removal fails, direct/apply raised ordinary `CompilationError`; conversational apply returned `kind: error` despite committed writes. Prior committed-cleanup coverage injected an already-committed transaction error, so it did not cover this path.
- Regression-first evidence: both direct/apply service cases failed for the incorrect exception type; the transport case failed because the response was `error` rather than `applied`. A shared successful-promotion cleanup helper now preserves the existing `FileTransactionCommittedError`, written paths and original cleanup cause. No frozen failure modes or data fields are added.
- Eight new tests pass, including real protocol guards and filesystem/retry assertions. Unsupported protocol version, missing session, wrong action and dirty generated destinations produce observed JSON-RPC `-32603`; staging survives and a corrected request applies. Stale apply instead returns a successful RPC carrying a domain error, removes staging, and makes the old apply/discard ID invalid; a fresh preview can apply.
- Committed cleanup returns `applied` with writes/audit/cleanup detail and rejects reapply. The failed staging directory survives even after session close; this warning is not an automatic-cleanup guarantee or permission to rerun committed work. The test injects staging-removal failure in an isolated server process, not a real permissions fault or crash.
- Disposition: require both post-promotion cleanup paths, exact injection scope, wire/disk/pending/retry evidence, and explicit residual-cleanup ownership in intake review. Refresh evidence bound to changed implementation files; retain old captures as historical. Failure-catalog correction, remaining adapter faults, durable cleanup/crash policy and broader conformance remain rework.

- Evidence refresh found that `EV-02` rejects passing-to-passing supersession. Preserve the old specification/manifest and passing captures as historical, replace active evidence against the new bindings, and reserve `supersedes` for the failed Windows symlink record. No false failure flag, waiver or validator relaxation is needed.

- Refreshing merged main reapplied Git line-ending conversion to historical capture files. One log used mixed LF/CRLF, so neither uniform conversion reproduced its hash. Original bytes were restored only when content normalized identically to Git and the retained SHA-256 matched; captured metadata now has a scoped `-text` rule, with Git checkout round-trip verification. This preserves evidence bytes without changing prior hashes or test claims.

- Native delivery exposed a shared browser readiness race: the negative `not loading` check returned before `<main>` existed. Trace snapshots still showed `loading` when simulator/performance assertions ran. The helper now waits positively for `ready`; the 100 ms editing budget, other assertions, timeouts and normal parallelism are retained. This distinguishes startup completion from the operation being characterized, without treating an absent element as readiness.

## Failure-catalog correction proposal (2026-11-01)

- Per-operation tracing and twenty-one new as-is tests identify direct/apply ledger and publication contention, staging/audit IO, and direct/preview raw JSON-decoding and SQLite operational errors. Discard wraps cleanup IO in `CompilationError`; preview can stage while the destination ledger lock is held. Unsupported OCI push is wrapped in `CompilationError` rather than exposed as its helper class. An import closure is not an escaping-error set.
- CLI runner characterization confirms raw `json.JSONDecodeError` / `sqlite3.OperationalError` escape its normal Click error presentation. These passing tests record known consumer rework, not desired acceptance. Service programming faults remain unnormalized in the named tests.
- A malformed-ledger preview produces real JSON-RPC `-32603`; repairing the ledger permits preview/apply in the same explicit server session. SQL fault transport and native editor history recovery are not claimed. Source review shows that first-turn failure can precede reply metadata, so a protocol test using a known session ID does not establish the editor's recovery path.
- Modelable proposes corrected descriptions at 2.0 for direct, preview and apply, with discard retained at 1.0. The active 1.0 specification and its passing evidence remain untouched. Proposed metadata validates at architecture, has no passing evidence attached, and preserves three `COMPAT-04` diagnostics; the same-version probe additionally reports three `COMPAT-08` diagnostics.
- Activation remains rework pending CLI/adapter handling decisions, unknown external Python consumers, further catalog/coverage review and explicit evidence/version alignment. The runtime/API implementation is unchanged. Quality, classification, cleanup ownership and formal/crash obligations remain open.
- Disposition: add an explicit correction-proposal/consumer-disposition record, operation-specific error-boundary review and a separation between defect characterization and remediation acceptance to the intake template. No metamodel/schema extension is needed.

## Published-tool onboarding follow-up (2026-11-01)

- Modelable's existing adoption was wired to PyPI `system-spec-ref==0.1.0`. The wheel SHA-256 matched PyPI metadata; all 47 installed package modules/resources and all 44 exported toolkit files matched the wheel. The intact export's 182 local Markdown links resolved.
- Existing project specs remain authoritative under `docs/superpowers/specs/system-spec/`; `tools/system-spec/` holds the exported instructions, schema, verifier and conditional skill guides. Copying an example to a second spec path would duplicate the baseline.
- Installed/offline results match for inventory, compilation verification, proposal architecture, expected compatibility/release rejection, context and impact. The packaged schema matches the historical schema; validation/compatibility/artifact functions are unchanged. Historical evidence/source/verifier pins remain intact. Reference tests: 124 passed, one host-dependent file-symlink skip.
- The installed command reports 0.1.0; the standalone export reports `0.0.0+unknown` when distribution metadata is absent. A separate receipt records distribution/wheel origin, dependency versions and export file hashes. Scoped Git attributes and byte round-trip checks preserve the published snapshot.
- Disposition: clarify existing spec paths, reproducible package/export provenance, standalone version metadata and historical evidence preservation in WIRING. The Modelable export remains the exact published 0.1.0 snapshot; these documentation improvements apply to future toolkit exports. No metamodel/schema change is required.
- Tool wiring does not accept the incompatible contract proposal, advance whole-product adoption, close compilation release or replace native/manual gates. Optional formal-model tools remain separate prerequisites.

## Published-tool 0.2.0 upgrade feedback (2026-11-01)

- Modelable upgraded its installed tool and intact export from 0.1.0 to PyPI 0.2.0, retaining historical receipts and subject/evidence bindings. The wheel, 47 installed files and all 44 exported files match; the schema is unchanged, with only `check_drift` added and CLI `main` changed among existing validator symbols.
- Inventory, verification, proposal architecture, expected compatibility/release rejection, context and impact outputs all match 0.1.0 and the offline export. Packaged reference tests: 131 passed, two host-dependent file-symlink skips.
- Diagnostic: ordinary compilation release validation fails on existing acceptance blockers, while the same spec with `--stage release --check-artifacts --check-drift --root . --json` returns `{"valid": true, "errors": [], "unchecked": []}`. Source review confirms drift is a separate CLI branch rather than an addition to stage validation.
- Import-resolution limit: absolute imports are searched under repository root and `root/src`; Modelable's Python package lives under `cli/src`. Unresolved absolute imports are not listed as unchecked. The clean diagnostic does not establish dependency closure or supersede the existing source/provider review.
- Disposition: clarify both limits in WIRING and keep stage/artifact validation separate from optional drift diagnostics. No Modelable acceptance gate is replaced or advanced, no assertions are weakened, and the exported release is kept unchanged. Whether drift should compose with stage validation or support additional source roots remains a future behavior/API decision.
- Export-link check: 185 of 186 local Markdown targets resolve; README's relative `PYPI.md` target is absent from the published 44-file payload. Change that README target to the upstream source document so future exports keep a usable link without modifying the installed release snapshot.

## Native CLI dependency-error remediation (2026-11-01)

- Scope: native compile presentation only, implementation `41e4716c66b63a8ffb810b657d65891dba7d307f`. Published [Modelable delivery revision](https://github.com/ktjn/modelable/commit/af92f064061769469abe553f844bf9794ea02ebe).
- Four desired-message regressions first failed with empty output for JSON decoding and SQLite operational errors; both programming-fault cases already passed. The existing Click handler now catches only `json.JSONDecodeError` and `sqlite3.OperationalError`, retaining nonzero status and existing committed-write/diagnostic behavior.
- Six new cases cover readable errors, RuntimeError/SQLite ProgrammingError identity, real malformed-ledger preservation and corrected retry, plus deterministic SQLite connection failure/retry. Two earlier CLI defect-characterization assertions are intentionally updated alongside the behavior change. No assertion, coverage or acceptance gate is weakened.
- Immutable source-bound capture: 41 passed, zero skips/reruns, including retained service/committed-cleanup and actual stdio recovery tests. Source/test Git-blob and checkout hashes, command, environment, red output and JUnit are retained. Injected SQLite failure is not disk-exhaustion/corruption evidence; existing transport tests do not establish new editor fault acceptance.
- Active 1.0 and candidate 2.0 specs, service source bindings and the original hash-bound CLI test module are unchanged. New CLI adapter evidence is recorded separately; historical defect/pass captures remain historical. Three COMPAT-04 diagnostics and the unaccepted proposal remain visible.
- Disposition: keep consumer remediation scoped to its actual boundary. A readable CLI error does not change the service's escaping failure catalog or prove conversation/LSP/editor recovery. Existing process/artifact records suffice; no metamodel/schema extension is needed.
- Next gates: preview/LSP/editor operational-failure/session/cache recovery policy and coverage, unknown external Python consumer disposition, and the existing broader quality/classification/cleanup/formal/release obligations.

## Conversation preview recovery and real protocol acceptance (2026-11-01)

- Source: Modelable `2146fed9327b58518b9f1e67f3b7cc5b1aace7b8`; published delivery: [ab0a2721](https://github.com/ktjn/modelable/commit/ab0a2721247cfcbd89909a755d85f1d839a7ec52).
- Named JSON/SQLite operational preview failures now return normal conversation errors; programming faults retain their identity/protocol-fault behavior. Failed replacement keeps the live old action and stage bytes; LSP error metadata reports the actual pending ID/kind so editor history/cache retain ownership.
- Actual initialize discovery: pygls ignores the user initialize handler's returned capabilities and computes its own. The direct-helper test passed while the real response omitted conversation protocol 2 and the participant rejected requests. A regression first observed experimental=None; the protocol hook now merges the existing intended advertisement into real negotiation.
- Reference discovery: a valid Go preview reports go.mod as an affected artifact identifier. Parsing every affected ID as a versioned model crashed serialization after staging. Optional model-navigation conversion now leaves artifact IDs visible without false locations; unexpected valid-reference lookup faults propagate.
- Source-bound results: 168 Python/RPC passes, one existing Windows documentation-index symlink skip, all 24 new Python cases executed; 37 native editor passes including two new real-LanguageClient/Python-server flows. Random first-turn metadata, repaired retry, retained snapshots, explicit apply byte hashes and reset/close cleanup are exercised. Chat registration/history/stream are driven programmatically; no live-model/manual UI acceptance is claimed.
- Test preconditions: unchanged previews can lack cached text. A new Go output establishes cache presence before reset; the existing multiline declaration format establishes model-navigation expectations. Transport spies must preserve request arity, and owned servers must close before their log channels are disposed.
- Disposition: extend the intake template with real handshake acceptance, pending metadata/history/cache ownership and identifier-kind/navigation review. Existing process/model fields suffice; no metamodel/schema extension or candidate activation is needed.
- Active core contracts/source bindings and historical records remain intact. Three COMPAT-04 proposal diagnostics, unknown external consumers, other operational families, failed cleanup/crash/stale-apply cache policy, manual/model, quality/classification/formal and release obligations remain open.

## Published-tool 0.4.0 adoption and migration feedback (2026-11-01)

- Modelable upgrades from 0.2.0 to the exact published 0.4.0 payload: wheel SHA-256 matches PyPI; 65 installed package files and 62 exported files match. No vendor edits or generated caches are committed. Delivery: [526777f1](https://github.com/ktjn/modelable/commit/526777f1ebc2219ed24884eb1b0dbffeb94833b6).
- Existing compilation contracts, requirements, risks and source bindings remain identical. Add observed assembly test paths, Windows/Linux environments and exact existing criterion mappings; retain prior spec/schema/manifest and all original source/verification identities. Reference tests: 184 passed, two host-dependent file-symlink skips.
- Opting into test paths exposed COMP-08 for a Linux evidence record whose provenance named JUnit output. Point provenance at the actual executed test file, retain the log/hash as artifacts and record the metadata correction; never classify log directories as tests or invent a fresh execution.
- Sixteen installed/offline command pairs agree, including existing stages, preserved compatibility/release rejection, provider-first plans, context/impact, richer Mermaid and catalog exports. Seven positive/negative scope/return/metadata probes confirm rejection of unrelated paths, missing obligations, stale versions, unknown criteria and log-file test provenance.
- A structured return with all obligations explicitly unmet passes its accountability check. This is useful for templates, but is not acceptance; system-targeted obligations and native/manual gates remain separately reviewed. Integration test scope is an observed assembly boundary, not a shortcut to claim isolated tests or to waive undeclared providers.
- Export-link review found PACKAGING.md -> RELEASING.md missing from the published payload. Preserve the release snapshot and point future exported packaging guidance to the upstream release document. Other reviewed local targets resolve.
- Disposition: clarify provenance migration, unit/integration guidance and return semantics in WIRING, repair the export link, and retain the consumer's coherent compilation boundary. Split specs/domains/imported or external/mediated providers/fakes remain available for separately evidenced discovery; no topology is invented to exercise fields.
- Drift still runs separately and can miss absolute imports rooted at cli/src; a clean result is not dependency closure. Candidate activation, external consumer decisions, other fault/cleanup/crash/manual/model/classification/quality/formal/release obligations remain open. No metamodel/schema behavior change is proposed.

## Published-tool 0.5.0 adoption and Modelable 1.16.0 check (2026-11-17)

- Modelable adopted `system-spec-ref==0.5.0` (2026-11-09): wheel SHA-256 matches PyPI; all 78 exported files match the wheel; 20 installed/offline command pairs agree; the schema is regenerated with `description`/`priority` metadata. Existing compilation bindings were refreshed after a product change; passing-to-passing evidence is replaced, not superseded.
- Feedback: `--check-report` binds every JUnit `<testcase>` to exactly one requirement (`verifies` property), so brownfield suites that run many tests for one criterion keep `Evidence.artifacts` hash bindings instead. Open question: whether a report may bind a test to several requirements, or a requirement to a file-level provenance.
- Modelable's toolkit is two minor series behind; the skill was re-checked against Modelable 1.16.0 instead: `validate --strict`, `lineage`, `diff`, `impact`, `validate-compat` and `compile --target json-schema` (with `modelable-artifact-manifest.json`) behave as the skill describes, and the `--check-drift` `.mdl` reader finds the fields of all 82 types in Modelable's bundled samples.
- Corrections: `.mdl` versions need a change kind (`@ N (additive)` or `(breaking)`); `selectolax` is now `>=1.0.2` so the `<1` workaround is gone; `impact` (with `--usage-manifest`) is the consequence report beside `diff`; `validate-compat` exits `1` only for a target-specific break, not for every removed field.
- Disposition: skill and changelog updated; no metamodel/schema change.

## Modelable 1.16.0 verification handoff

- Reviewed baseline reported by the Modelable review: `70ea1f1f62aa194051772e01be1cad436c9b55f9`, with vendored toolkit `0.17.5`.
- Acceptance owner: Modelable maintainers. Track decisions in the Modelable specification and gate records. Keep each gate open until evidence is bound to the reviewed revision.

| Open gate | Evidence needed for maintainer review |
|---|---|
| Compilation confinement (F-002, MOD-COMP-06/09) | Document the filesystem trust boundary and recovery confinement invariant. Attach negative implementation checks for untrusted recovery state and symlink boundaries alongside the scoped formal evidence. Rerun verification after remediation. |
| Performance and scale (F-019/020, compilation-category-gap) | Approve per-subject planning and incremental editor latency budgets and a representative workspace scale. Record measured results before closing the waiver or submitting for release review. |
| Product inventory and trust (F-001/003/004/006–009/018/022) | Classify untrusted inputs and document their trust boundaries. Reconcile implemented, stubbed and browser-supported targets against shipped surfaces. Verify target compilation and cross-runtime wire conformance with executable boundary vectors. |
| Privacy and parser integrity (F-005/013/014) | Trace predicate and multi-hop dependencies in classified projections, verify explicit publication allowlists, and record parser rejection or preservation checks for supported constructs. Revisit impact coverage as additional data contracts are discovered. |
| Portable evidence pins (ev-mod-prod-06-start) | Audit Git checkout attributes for every digest-bound path. Verify portable evidence and run the native gate on clean LF and Windows checkouts. |

- Upstream remediation is tracked in [PLAN.md](../../PLAN.md#modelable-v1160-feedback).
