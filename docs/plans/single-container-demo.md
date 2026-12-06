# Single-container demo distribution — implementation plan and ledger

Status: **proposed; no implementation authorized**. Revision 1 (2026-12-06).
Authority: [feature specification](../../spec/single-container-demo.md), [FEATURE.md](../../system-spec/FEATURE.md), [DOMAIN-AGENTS.md](../../system-spec/DOMAIN-AGENTS.md), [development process](../../spec/10-process.md).
Goal: deliver the P0 specification first; simplify dependencies only when independently justified. All IDs are local to this feature. This is a coordination ledger, not proof of implementation.

## 1. Gates and baseline

G0 discovery: record immutable main commit; inspect Compose, per-component build targets, frontend Dockerfile/proxy, seed tool, migrations, bootstrap scripts, runtime env parsing, CI/distribution manifests, relevant ADRs (008/009/010/019/035/041) and machine-readable component requirements. Produce exact process/port/env/volume/credential/dependency/feature matrix with source paths and revisions. Verify package availability, ABI, licensing and supported architectures for each bundled dependency. Establish baseline resource metrics on identical host. Verify if upstream image copying is legally and technically supported; no assumption that copying a binary also copies its runtime dependencies.
G1 specification approval: reconcile all open decisions; add proposed demo topology exception to ADR-010, relevant machine-checkable distribution requirements and verification mappings; preserve existing OBS IDs and production policy. Run spec gate. Record requester approval of complete P0 baseline, exact revision and test expectations. No implementation before G1.
G2 packaging prototype: prove dependency binaries, startup, identity routing and production frontend with actual service requests; no release claims.
G3 domain verification: each owner returns requirement-linked evidence; coordinator independently reruns narrowest relevant check; integration only when predecessors verified.
G4 integration/release: T01–T15, existing regression gates, security review, release metadata and clean-host smoke. Obtain final requester acceptance. Publish only tested digest. Optional P1 scopes require distinct G1 approval and parity evidence.

## 2. Ownership and handoff contract

Coordinator: distribution/platform lead (proposed role; person/agent not assigned). Accountable roles below must be assigned before execution. Ownership remains with the existing component owners; distribution owns packaging only. Each handoff records baseline SHA, requirement/test IDs, exact owned paths, approved provider and consumer contracts/versions, migration sequence, prerequisites, allowed concurrent work, expected evidence and return format. No cross-domain edits without explicit owner handoff. No new schema anticipated for P0. If discovered, stop affected work and approve versioned provider contract, compatible migrations, programmable mock and shared tests before consumers.

| Role / domain | Component(s) | Owned deliverables |
| --- | --- | --- |
| Distribution coordinator | distribution, supervisor, release | inventory, Dockerfile.demo, lifecycle, demo config, test harness, release metadata and integration evidence |
| Identity | observable-auth | real OIDC and policy setup, local credentials, T05/T06; optional provider design |
| Operational experience | observable-web | production asset serving, proxy routes, browser/SSE evidence |
| Ingestion | observable-ingest | OTLP and API-key behavior |
| Processing | observable-process | topic creation/offset and shutdown contracts |
| Telemetry storage | observable-store-clickhouse | storage init, retention, recovery |
| Investigation | observable-query | query/correlation parity and performance |
| Service control | observable-control | schema grants, tenant/dashboard/key lifecycle and seed integration |
| Incident response | observable-alerting | alert/SLO and safe notification behavior |
| Service model | observable-catalog | catalog/provider parity |
| Service assessment | observable-health | health parity |

Proposed paths are candidates, not existing files: root Dockerfile.demo; deploy/demo/{config,supervision,bootstrap}; scripts/demo-{build,smoke,perf}.sh; tests/demo/; docs/demo.md. Prefer existing distribution conventions after discovery. Reuse shared migration and bootstrap code rather than copy divergent scripts. Distribution exclusively writes packaging paths; domain owners own service code and canonical migrations. No source changes without an explicit reason and approved scope.

## 3. Execution waves

### W0 — discovery and approval
D01: inventory all current services from Compose and build metadata. Include catalog and health absent from legacy seven-binary target. Capture per-process config, default listener, bind overrides, service DNS names, health contract, startup/stop dependencies, UID/GID, file ownership, runtime libraries and features. Inspect current auth bootstrap and exact OpenFGA callers/checks/writes; record current policy and purpose semantics. Compare image packages and license obligations, including Redpanda. Measure Compose baseline, confirm target host and resource budget. Record whether external AI/providers can run offline and what explicit demo limitations are acceptable.
D02: complete machine-readable requirements/tests, ADR exception, decisions and approval. Freeze revision. Approval is not implementation acceptance.

### W1 — packaging foundation
D03: implement reproducible multi-stage build using existing component artifact builds, one production frontend build and pinned upstream packages/binaries. Match actual versions used by Compose and Testcontainers, pin digests per policy. Verify native libraries and binaries using build-time checks; avoid whole image rootfs overlays and undocumented entrypoint assumptions. Keep build toolchain out of final image. Inspect metadata, SBOM, notices, vulnerability scan. Start with amd64; ARM64 separately verified. 
D04: implement deterministic supervisor and readiness orchestration. Use explicit bounded retry and health checks, fail-fast critical process policy, process group signal handling, child reaping, ordered shutdown. Test tiny fake processes for dependency delay, failure, signals and zombie cleanup before actual integration. Validate /data ownership, exclusive lock, disk and configuration; generate/persist secrets atomically. No privileged mode.
D05: package PostgreSQL, ClickHouse and Redpanda. Use supported initialization commands rather than assuming original image entrypoints work; configure single-node broker and loopback advertised addresses, DB auth and resource caps. Reuse canonical migrations, grants and topics; test interrupted migrations and restart. Preserve existing per-component schemas and roles. Document volume compatibility; reject unsupported version without destructive writes.

### W2 — identity, experience and domain handoffs
D06: configure OpenFGA and Zitadel, resolving shared namespace port collisions. Reuse bootstrap scripts and policy model; verify actual issuer and public URL, callback, cookies and logout. Avoid issuer rewriting that invalidates token checks. If same-origin path cannot be supported, seek approval for a separate explicitly published loopback identity port before changing the interface. Store generated admin credentials in restricted local file; never bake or log them. Test full negative authorization matrix. 
D07: package production React assets and existing proxy behavior; map loopback upstreams and preserve SSE/streaming, SPA fallback, request sizes and headers. Verify browser requests and external port surface. D06/D07 may iterate on a shared routing contract but have a single distribution-owned configuration writer; joint integration waits for both.
D08–D14: independent domain owners verify their unchanged service contracts against real dependencies, using local configuration overrides rather than domain refactors. Exact tasks are in ledger; any incompatible requirement discovery reopens affected G1. Ensure provider-first dependency ordering, not a global serial barrier.
D15: integrate deterministic seed and optional bounded live generator. Reuse existing seed image/tool logic as appropriate; seed tenant through approved interfaces, preserve synthetic IDs and query correlations, disable real notifications and provider calls. No fixed API keys or secrets. Verify seed off, repeated startup and no self-telemetry feedback.

### W3 — integration and release
D16: coordinator assembles one image, runs clean-host smoke with no runtime internet, all T01–T15; validate browser login and query, two-tenant negative tests, restart/persistence, crash/kill/timeout, disk/volume handling, graceful shutdown, resource budgets and existing Compose parity. Adapt existing smoke runner endpoint configuration without weakening assertions; keep test runner outside demo runtime. Record explicit workload, machine, versions, image digest, time series, pass/fail logs and gaps.
D17: integrate build into existing artifact-only GitHub workflow (ADR-019); local validation via scripts, no new remote test policy. Publish immutable version and commit tags with optional demo alias; do not overwrite existing production images. Generate SBOM/provenance/signature and verify license obligations. Add README quickstart link and docs/demo.md with ports, data reset, credentials retrieval, limitations, troubleshooting and upgrade rules. Document Docker Desktop and platform support only if verified.
D18: independent review, reconcile ledger, require all P0 evidence and requester acceptance before release; no merge/acceptance based solely on CI build or agent report.

### W4 — optional dependency minimization (separate feature approval)
D19: OpenFGA-free profile feasibility. Inventory exact provider use and compare actual relationship graph/policy to scoped RBAC + ownership + purpose constraints. ADR-008 allows conditional use but current implementation requires it for some operations. Quantify image/memory/startup and operational savings against baseline; current resource guide's ~50 MB idle estimate is not current measurement. If existing adapter boundary is insufficient, specify one in identity with stable check/write/provisioning contracts; preserve all relevant policies including expiry, revocation, restricted existence and audit. Propose PostgreSQL-backed authoritative policy using identity-owned schema only if needed. No consumer-specific policy copies.
D20: only after approved optional spec and contract tests, implement provider and switch demo composition, re-run T06/T16 and T01–T15. Test both providers and deny on missing/unavailable state; remove OpenFGA process/config only in demo profile. If equivalence fails or benefit negligible, retain OpenFGA.
D21: separately assess Zitadel omission; retain by default. Local authentication is not equivalent to OIDC without explicit approved scope and tests. Do not remove Redpanda or ClickHouse as part of this initiative; ADR-009 and storage contracts require separate redesign if proposed.

## 4. Dependency and execution ledger

States: pending, blocked, ready, running, verified, failed, accepted. All tasks start pending or blocked; no execution evidence yet. A predecessor ID means verified outcome (or approved gate), not just task started. All P0 tasks require G1 after discovery. Evidence column describes required output, not completed work. Named accountable individuals/agents TBD; roles are proposed.

| ID | Owner | Requirements/tests | Predecessors | State | Expected evidence / gate |
| --- | --- | --- | --- | --- | --- | --- |
| D01 | Distribution coordinator + domain owners | DEMO-002/012/016 | — | pending | pinned inventory, source references, license/ABI and measured baseline |
| D02 | Coordinator + requester | all P0 | D01 | blocked | spec-gate report, approved SHA, decisions, role assignments |
| D03 | Distribution | DEMO-001/002/013/014 T01/02/13/14 | D02 | blocked | reproducible build manifest, executable linkage, image digest, license report |
| D04 | Distribution | DEMO-003/010/011/013 T03/10/11/13 | D02 | blocked | supervisor tests, permissions/lock, startup/stop/exit evidence |
| D05 | Distribution + storage/control/processing owners | DEMO-003/010/012 T03/10/12 | D03,D04 | blocked | actual DB/topic/grant and recovery checks |
| D06 | Identity | DEMO-005/006/013 T05/06/13 | D05 | blocked | OIDC and policy suite, negative decisions and audit |
| D07 | Experience | DEMO-004/005/008 T04/05/08 | D03,D04 | blocked | proxy contract and browser routing; full login at integration |
| D08 | Ingestion | DEMO-007 T07 | D05,D06 | blocked | real OTLP and invalid key/malformed input evidence |
| D09 | Storage | DEMO-007/010 T07/10 | D05,D08 | blocked | writer rows, replay, retention and persistence |
| D10 | Processing | DEMO-007/011 T07/11 | D05,D08,D09 | blocked | offsets, normalization and drain evidence |
| D11 | Control | DEMO-006/008/010 T06/08/10 | D05,D06 | blocked | tenant/key/dashboard and grant checks |
| D12a | Service model | DEMO-006/008 T06/08 | D06,D11 | blocked | catalog/provider parity, negative checks |
| D12b | Service assessment | DEMO-006/008 T06/08 | D06,D11,D12a | blocked | health state parity and negative checks |
| D13 | Incident response | DEMO-006/008 T06/08 | D05,D06,D11,D12a | blocked | alert/SLO, safe webhook behavior |
| D14 | Investigation | DEMO-007/008/012 T07/08/12 | D08,D09,D10,D11,D12a,D12b,D13 | blocked | correlated query evidence and real service contracts |
| D15 | Distribution + control | DEMO-009 T09 | D08,D10,D11,D14 | blocked | repeatable synthetic scenario and seed-off tests |
| D16 | Coordinator / independent verifier | DEMO-001–015 T01–15 | D03–D15 (all P0 domain returns) | blocked | integrated clean-host, failure, perf, security and regression reports |
| D17 | Distribution | DEMO-014/015 T14/15 | D16 | blocked | artifact build, metadata/scan, docs and release candidate digest |
| D18 | Requester + coordinator | all P0 | D17 | blocked | independent review, accepted revision and digest |
| D19 | Identity | DEMO-016 T16 | D18 | pending (optional; approval required before implementation) | policy inventory and separately approved optional baseline |
| D20 | Identity + distribution | DEMO-016 T16 + P0 regressions | D19 | blocked | provider equivalence, measured benefit and approval |
| D21 | Identity | DEMO-017 T17 + P0 regressions | D18 | pending (optional) | separate decision and approved verification plan; no implementation implied |

This DAG is a proposed conservative verification order; refine against source-level dependencies in D01. D19/D21 design discovery may run earlier without delaying P0; execution and removal are not authorized. D03/D04 can run in parallel; D07 can start once packaging/supervision verified. D12b and D13 can run concurrently once their predecessors verified. D06/D07 agree a shared routing contract in D02, with final joint T05 at D16. No competing writer to canonical migrations or proxy config.

## 5. Evidence and decision ledger

For each return append a record (do not overwrite failed or superseded evidence):
- task ID, baseline and implementation commit, accountable agent, date, old/new state and reason;
- implemented requirement/test IDs; owned paths and changes; versions/digests; commands, exit codes, test reports and artifact links;
- migration/rollback status; expected vs observed outcomes; skipped/failed/unmet tests and new risks;
- independent verifier identity and re-executed check; gate decision and approver; requested baseline changes.

| Event | Date | Scope | State / evidence |
| --- | --- | --- | --- |
| E001 | 2026-12-06 | initial proposal | Config/docs inspected: Compose, Dockerfile, ADR-008, process and resource docs. Seven-binary aggregate target incomplete for current Compose. No source-level exhaustive inventory or executable verification. |
| E002 | 2026-12-06 | D01–D21 | Proposed ledger created; no owners individually assigned, no approvals, no tests executed. |
| E003 | pending | G1 | Requester approval of exact P0 spec/test revision; optional scopes explicitly excluded unless separately approved. |
| E004 | pending | G4 | Final requester acceptance of verified image digest; record release alias and rollback evidence. |

Decision register: DD-01–DD-09 in spec remain proposed; D02 records accepted/rejected/revised state, rationale, approver, SHA and impact. Risk register R1–R9 in spec; D01 assigns risk owners, D16 records observed residual risk and evidence. Material changed assumptions reopen affected approval; never relax tests to pass.

## 6. Verification commands and rollback

Existing commands (run from repository root):
```sh
bash scripts/spec-gate.sh
bash scripts/local-ci.sh
docker compose up smoke-test --abort-on-container-exit
docker compose up perf-smoke --abort-on-container-exit
```
Proposed commands to implement and document:
```sh
docker build -f Dockerfile.demo -t observable:demo-local .
bash scripts/demo-smoke.sh observable:demo-local
bash scripts/demo-perf.sh observable:demo-local
```
Use isolated Compose project names and distinct host ports. Record actual test tool versions, clean-host conditions and all exit codes. Spec gate is required for documentation changes; it has **not** been run in this proposal environment. Full local CI remains required for code changes. Existing protected suites stay intact.

Rollback: demo image is additive; withdraw mutable demo alias or repoint to previous verified digest; do not change production distribution. Stop failed container; preserve volume for diagnosis; restart previous version only if compatibility proven, otherwise restore snapshot or create new demo volume explicitly. Never silently delete data or downgrade migrations. Optional auth changes retain baseline provider/profile until new provider is independently accepted; rollback must preserve policy state or require a documented explicit fresh demo instance.

Release exit conditions: all P0 requirements accepted, no unresolved critical/high risks without requester-approved scope change, clean-host instructions validated, immutable digest recorded, documented limitations and resource measurement available, existing deployment regression evidence intact. Optional tracks do not gate initial release.
