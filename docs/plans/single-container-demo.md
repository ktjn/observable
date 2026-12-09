# Single-container demo distribution — implementation plan and ledger

Status: **P0 approved; implementation in progress**. Revision 2 (2026-12-06). Baseline commit: `ff91951ace172a43a3bb4a39c888ccb9d5df5723`.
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
D01 (verified 2026-12-06, `ff91951ace172a43a3bb4a39c888ccb9d5df5723`):
- **9 Rust services** (verified from `docker-compose.yml` + `distribution/manifest.yaml`, all dynamically linked against `libz`/`libgcc_s`/`libm`/`libc` on Debian glibc): `auth-service` (`:4319`, `/readyz`, role `observable_auth`), `admin-service` (`:4324`, `/health`, roles `observable_control` + `observable_response`), `alert-evaluator` (`:4322`, `/health`, role `observable_alerting`), `catalog-service` (`:4325`, `/readyz`, role `observable_catalog`), `health-service` (`:4326`, `/readyz`, role `observable_health` + `HEALTH_WORKER_CREDENTIALS_FILE`), `ingest-gateway` (`:4317` gRPC, `:4318` HTTP, `:4321` platform `/health`), `storage-writer` (`:4320`, `/health`), `stream-processor` (`:4323`, `/health`), `query-api` (`:8090`, `/health`, optional `LLM_API_KEY`).
- **Frontend**: `apps/frontend` Vite production bundle served by `nginx` on `:8080`, mirroring all `apps/frontend/nginx.conf` `/v1/*` prefix routes to `127.0.0.1` plus same-origin OIDC routes (`/oauth`, `/oidc`, `/.well-known`, `/ui`) to Zitadel (`127.0.0.1:8082`).
- **Pinned infrastructure digests (`linux/amd64`) & linkage/licenses**:
  - `postgres:19@sha256:4ea94de574c17f0372722806c949757050fbb1cd7648410fe45d6bba275cc00e` (PostgreSQL License; Debian 13 trixie base, glibc 2.41, `libssl3t64`).
  - `clickhouse/clickhouse-server:26.11@sha256:630693b4a8bce41954fe497ed371918aefe99434139d2da5786276459722fbb6` (Apache 2.0; `/usr/bin/clickhouse` statically linked 697 MiB).
  - `redpandadata/redpanda:v26.3.1@sha256:260532f70fd840bf2159106bd4ef900f199c1f5ca2a23cb362642320513b90f5` (Redpanda Community License — restricts public commercial/product bundling; self-contained `/opt/redpanda` with bundled `ld.so` + `lib/`).
  - `ghcr.io/zitadel/zitadel:v4.21.0@sha256:07029b6b0690a089f4f518f6c0ef8a9b9ec30045a2514af139de4170e7b933c4` (Apache 2.0; static Go binary `/app/zitadel` 183 MiB).
- **OpenFGA audit**: `git grep -in openfga -- services/ libs/ apps/` returned zero callers; all `decide-access` enforcement runs in `auth-service` over PostgreSQL (`migrations/postgres/047_create_authz_policy_store.sql`, ADR-041). Omission approved (DD-04).
- **Offline/NLQ behavior**: Demo works fully offline with no runtime internet; NLQ/external AI features gracefully return unconfigured/unavailable unless `LLM_API_KEY` is provided; alert webhooks have no default outbound targets.

D02: ADR-010 demo exception added, `spec/single-container-demo.md` updated to Revision 2, spec gate verified.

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
| D01 | Distribution coordinator + domain owners | DEMO-002/012/016 | — | verified | pinned inventory, source references, license/ABI and OpenFGA audit (`ff91951`) |
| D02 | Coordinator + requester | all P0 | D01 | verified | spec-gate report, ADR-010 exception, DD-01..DD-09 decisions approved |
| D03 | Distribution | DEMO-001/002/013/014 T01/02/13/14 | D02 | verified | `Dockerfile.demo` built (`sha256:97c771fa`), `ldd`/version checks + T01/02/13 passed |
| D04 | Distribution | DEMO-003/010/011/013 T03/10/11/13 | D02 | verified | `tests/demo/test_supervisor.py` 8/8 OK (Windows + Linux); T03/10/11/13 passed |
| D05 | Distribution + storage/control/processing owners | DEMO-003/010/012 T03/10/12 | D03,D04 | verified | Postgres 19 / ClickHouse 26.11 / Redpanda v26.3.1 init, migrations, and recovery verified |
| D06 | Identity | DEMO-005/006/013 T05/06/13 | D05 | verified | OIDC discovery/PKCE redirect, fixed-key rejection, RBAC negative matrix, secret perms verified |
| D07 | Experience | DEMO-004/005/008 T04/05/08 | D03,D04 | verified | same-origin nginx proxy `:8080`, SPA deep links, SSE 401, alternate `DEMO_PUBLIC_URL` verified |
| D08 | Ingestion | DEMO-007 T07 | D05,D06 | verified | OTLP HTTP traces/logs/metrics, malformed 400 rejection, gRPC `:14317` TCP probe verified |
| D09 | Storage | DEMO-007/010 T07/10 | D05,D08 | verified | ClickHouse storage-writer persistence across stop/recreate and SIGTERM drain verified |
| D10 | Processing | DEMO-007/011 T07/11 | D05,D08,D09 | verified | Redpanda topics, stream-processor normalization, and 2s SIGTERM drain verified |
| D11 | Control | DEMO-006/008/010 T06/08/10 | D05,D06 | verified | dashboard create/persist, deployment markers, SLOs, and RBAC 403 checks verified |
| D12a | Service model | DEMO-006/008 T06/08 | D06,D11 | verified | `GET /v1/catalog/services` (5 seeded services) and viewer read parity verified |
| D12b | Service assessment | DEMO-006/008 T06/08 | D06,D11,D12a | verified | `GET /v1/review/services/{id}?environment_class=production` + list parity verified |
| D13 | Incident response | DEMO-006/008 T06/08 | D05,D06,D11,D12a | verified | `GET /v1/alerts/rules`, `GET /v1/slos` (5 SLOs), viewer `POST /v1/admin/alerts/rules` 403 verified |
| D14 | Investigation | DEMO-007/008/012 T07/08/12 | D08,D09,D10,D11,D12a,D12b,D13 | verified | correlated trace/log/metric queries P95 12–22ms (<2000ms budget) verified |
| D15 | Distribution + control | DEMO-009 T09 | D08,D10,D11,D14 | verified | seeded 180 spans for `order-api`, `DEMO_SEED=false` isolation (0 spans) verified |
| D16 | Coordinator / independent verifier | DEMO-001–015 T01–15 | D03–D15 (all P0 domain returns) | verified | `scripts/demo-smoke.sh` (T01–11, T13) and `scripts/demo-perf.sh` (T12, 60s load) passed; pending independent review |
| D17 | Distribution | DEMO-014/015 T14/15 | D16 | verified | `.github/workflows/build-demo.yml` (`workflow_dispatch`), `docs/demo.md`, `README.md` link added; policy checks passed |
| D18 | Requester + coordinator | all P0 | D17 | ready | awaiting final PR/requester acceptance |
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
| E003 | 2026-12-06 | G0/G1 | D01 inventory verified against `ff91951`; requester approved P0 scope, OpenFGA omission (DD-04), and local/opt-in Redpanda RCL build workflow (DD-01/R6). |
| E004 | 2026-12-06 | D03–D17 | Built `observable:demo-local` (`sha256:97c771fae38879870f40220a3ebb0ce43307d7f8bfd118b8f2d9ba9bc87a9756`, `2.64 GiB` uncompressed, `702,373,729` bytes / `0.65 GiB` gzip-compressed). Supervisor unit tests `8/8 OK` (Windows Python 3.15.2 + Linux `python:3.15-slim`, exit 0). `scripts/demo-smoke.sh` passed T01–T11 + T13 (exit 0; 20s cold start offline, 94 migrations, 2s SIGTERM drain, critical-kill rc=247; host `grpcurl` absent so gRPC tested via TCP `:14317` + internal self-observability). `scripts/demo-perf.sh` passed T12 (exit 0; 18s cold start, 596.5 MiB idle / 806.8 MiB post-load RAM, 127M `/data`, query P95 12–22ms, 17,850 signals in 60s load). |
| E005 | 2026-12-06 | D03–D17 (post-review) | Addressed independent read-only review findings (atomic ClickHouse markers, shared `atomic_write_text`, resumable per-tenant `health-worker.json` issuance, tightened shutdown timeout budget `<= 60s`, nginx `user www-data;`, and `seed_demo.py` cleanup). Rebuilt `observable:demo-local` (`sha256:7596b9cdc598766558079b2af25e3347deda939e7586f913c363021884478991`, `2.64 GiB` uncompressed). `tests/demo/test_supervisor.py` `9/9 OK` (Windows Python + Linux `python:3.15-slim`, exit 0). `scripts/demo-smoke.sh` passed T01–T11 + T13 (exit 0, 2m12s; 18s offline cold start, 94 migrations, 810 spans, 2s SIGTERM drain rc=0, critical-kill rc=247, format-version guard rc=1; host `grpcurl` absent so gRPC verified via TCP `:14317` + self-observability; OIDC verified HTTP/PKCE authorize redirect without interactive browser submit). `scripts/demo-perf.sh` passed T12 (exit 0, 1m38s; 18s cold start, 602.1 MiB idle / 800.4 MiB post-load RAM, 128M `/data`, query/ingest P95 11–33ms, 17,910 signals in 60s load). `scripts/spec-gate.sh`, `scripts/check-distribution-manifest.sh`, `scripts/check-component-boundaries.sh`, and `scripts/tests/test_ci_policy.py` (`4/4 OK`) all exited 0. |
| E006 | pending | G4 | Final requester acceptance of verified PR and image digest. |
| E007 | 2026-12-09 | DD-03, DEMO-014, R6 | Broker swap to Apache Iggy per ADR-050 (Stage 3, demo container slice). `Dockerfile.demo`: `iggy-src` stage (`apache/iggy:0.10.0`, digest-pinned) replaces `redpanda-src`; binaries are statically linked (`iggy-server`, `iggy` at `/usr/local/bin`, verified `not a dynamic executable` — no `ldd`/custom-loader check needed, unlike Redpanda). `deploy/demo/bootstrap/redpanda_init.py` and `deploy/demo/config/redpanda.yaml` removed; added `iggy_init.py` (stream/topic/per-service-user provisioning via the `iggy` CLI, mirroring `scripts/iggy-setup.sh`). `supervisor.py`/`config.py`: per-service `QUEUE_URL` + 8 new `DemoSecrets` password fields; `VOLUME_FORMAT_VERSION` bumped `1`->`2` (old `secrets.json` lacks the new required fields). Iggy bound to `127.0.0.1:18091` (TCP) / `:18092` (HTTP) inside the container, not its usual `8090`/`3000`, because `query-api` already owns `127.0.0.1:8090` in this container's shared loopback namespace. Rebuilt `observable:demo-local` (`sha256:08367736f1af1a9936166290161d03c1dc5aaf4e1bffca473c1cb9c8a09ca2a9`, `2.41 GiB` uncompressed); build-time verification (`iggy-server --version`, `iggy --version`) passed. `scripts/demo-smoke.sh` updated: `--security-opt seccomp=deploy/iggy/iggy-seccomp.json` added to every full-boot `docker run` (Iggy's io_uring runtime is blocked by Docker's default seccomp profile per ADR-050 Stage 1), T03's Redpanda/`rpk` topic check replaced with `iggy topic list`. First smoke run (image `sha256:08367736...`) caught a real port collision: Iggy's default `8090` is also `query-api`'s `QUERY_API_PORT` inside this container's shared loopback namespace, so `query-api` failed to bind and T01 failed with "offline container exited unexpectedly". Fixed by moving Iggy's internal TCP/HTTP listeners to `127.0.0.1:18091`/`:18092` in `supervisor.py` and `iggy_init.py`; a second run then caught a leftover `127.0.0.1:8090` in `demo-smoke.sh`'s own T03 topic-list check (fixed to `18091`). |
| E008 | 2026-12-09 | DD-03, DEMO-014, R6 (verification) | Rebuilt `observable:demo-local` (`sha256:a13fd94dc355275701588a29c67bbd1e23537030e2172fc6ee17f5da943a5020`, `2584453699` bytes / `2.41 GiB` uncompressed) with the port fix. `tests/demo/test_supervisor.py` `9/9 OK` (Windows Python, exit 0). `scripts/demo-smoke.sh observable:demo-local` passed T01–T11, T13 in full (exit 0; T01 22s offline cold start without runtime internet; T02 missing-binary rc=1; T03 94 postgres migrations + 810 seeded spans, Iggy stream/topic/user bootstrap and idempotent re-run verified via `iggy topic list`; T04 loopback/issuer checks; T05 OIDC PKCE; T06 RBAC negative matrix; T07 OTLP trace/log/metric/service-discovery + gRPC TCP listener; T08/T09 seeded dataset + `DEMO_SEED=false` isolation; T10 concurrent-writer rejection (rc=1), persistence across stop/rm/recreate; T11 SIGTERM drain 2s (rc=0), critical-child-kill nonzero exit (rc=247); T13 permissions/redaction/image-history; T10b incompatible `.format-version` rejected (rc=1)). `scripts/demo-perf.sh` (T12) not run in this slice — resource-envelope numbers from E004/E005 predate the broker swap and should be re-measured before relying on them. |

Decision register: DD-01..DD-09 accepted/revised in `spec/single-container-demo.md` Revision 2 (`ff91951`), DD-03 superseded by Revision 3 (2026-12-09, ADR-050): DD-01 (dedicated `Dockerfile.demo`), DD-02 (Python 3 PID 1 supervisor), DD-03 (retain ClickHouse/Postgres/Apache Iggy), DD-04 (omit OpenFGA based on zero callers), DD-05 (retain Zitadel on `:8082` proxied via `:8080`), DD-06 (loopback + generated secrets), DD-07 (`linux/amd64` first), DD-08 (versioned `/data/.format-version`), DD-09 (provisional budgets pending T12 measurement). Risk register R1–R9 tracked in spec. Material changed assumptions reopen affected approval; never relax tests to pass.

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
