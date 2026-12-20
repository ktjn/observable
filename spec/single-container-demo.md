# Single-container demo distribution — feature specification

Status: **Approved P0 (Revision 3, 2026-12-09)**. Baseline commit: `ff91951ace172a43a3bb4a39c888ccb9d5df5723`.
Implementation plan and coordination ledger: [single-container-demo](../docs/plans/single-container-demo.md).

Revision 3 (2026-12-09): [ADR-050](adr/ADR-050-iggy-queue-backbone.md) supersedes the queue/stream technology choice of [ADR-009](adr/ADR-009-queue-stream-backbone.md) platform-wide; this demo's broker follows, replacing Redpanda with Apache Iggy (DD-03, DEMO-014, R6). The decisions below are updated in place rather than re-litigated: DD-03's choice to retain an existing durable broker over SQLite/in-memory queues is unchanged, only the broker technology is. DEMO-014's Redpanda RCL build-policy rationale is moot (Apache Iggy is Apache-2.0); the `workflow_dispatch`-only GHCR publish trigger is left as-is pending a separate decision to relax it.

## Request, baseline and scope

Original request: "in observable i would like to pack the whole system in a single docker container. Create a plan for it and review its possiblity"; clarification: "just for demo runs"; follow-up: "do we really need openfga". Deliver a real, self-contained evaluation instance, not the existing browser-only synthetic playground. No production topology replacement, HA, horizontal scaling, production credentials, real customer data, or production workload guarantees. Preserve service/domain boundaries, existing wire contracts and data ownership. Deployment convenience is not a reason to collapse the logical architecture.

Baseline sources: [Compose](../docker-compose.yml), [Dockerfile](../Dockerfile), [deployment](../docs/deployment.md), [resource requirements](../docs/resource-requirements.md), [ADR-008](adr/ADR-008-authorization-model.md), [ADR-009](adr/ADR-009-queue-stream-backbone.md), [ADR-010](adr/ADR-010-deployment-model.md), [ADR-035](adr/ADR-035-component-independence.md), [ADR-041](adr/ADR-041-purpose-bound-authorization.md). Baseline inspection is documentation/configuration level, not a successful build. Before approval, freeze exact main commit, inspect full runtime wiring and record verified inventory.

## Feasibility and decisions

| ID | Proposed decision | Rationale / alternative |
| --- | --- | --- |
| DD-01 | Dedicated demo OCI image; existing Compose/Helm untouched | Compose already offers one command but requires multiple containers; browser playground cannot accept real OTLP. No Docker-in-Docker or host socket. |
| DD-02 | Separate existing binaries under Python 3 PID 1 supervisor | No modular-monolith refactor. One failure domain is acceptable for local demos. Python 3 supervisor (`deploy/demo/supervision/supervisor.py`) runs in `postgres:19` base, handling readiness DAG orchestration, child reaping, fail-fast exit on critical failure, and reverse-order SIGTERM drain. |
| DD-03 | Retain ClickHouse, PostgreSQL, Apache Iggy (Redpanda until Revision 3, superseded by ADR-050) | Existing storage, grants and queue semantics are valuable for authentic demos; SQLite, in-memory queues and direct writes would change behavior and tests. |
| DD-04 | OpenFGA omitted from demo image (accepted) | D01 codebase audit confirmed zero callers of OpenFGA across `services/`, `libs/`, and `apps/`. All authorization runs through `auth-service`'s authoritative PostgreSQL policy store (`decide-access`, ADR-041). No policy bypass or weakening occurs. |
| DD-05 | Retain Zitadel with same-origin nginx proxy on `:8080` | Nginx listens on `:8080` and proxies `/oauth`, `/oidc`, `/.well-known`, and `/ui` to Zitadel on `127.0.0.1:8082` (mirroring `charts/observable/templates/zitadel-route.yaml`), matching `DEMO_PUBLIC_URL` without exposing extra identity ports. |
| DD-06 | Local-only default, synthetic data, generated credentials | Explicit host loopback publication, no public exposure support in first release. Users may ingest their own non-sensitive demo telemetry. |
| DD-07 | Linux amd64 first; ARM64 conditional | Windows/macOS Docker Linux-container mode supported only after smoke verification. ARM64 depends on all native binaries and upstream images. Revision 4 (2026-12-20, [ADR-051](adr/ADR-051-raspberry-pi-single-host-profile.md)): all upstream images are multi-arch with arm64; `build-demo.yml` builds and smoke-tests `linux/arm64` natively. Hardware acceptance on Raspberry Pi 5 is pending. |
| DD-08 | Optional durable named volume; versioned reset | No guarantee of cross-major in-place upgrade; never silently wipe incompatible data. |
| DD-09 | Provisional resource budgets below | Measure against existing Compose on identical hardware; negotiate changes before approval, not after failed tests. |

All decisions are proposals, not accepted ADR changes. DD-04 and DD-05 are separate optional tracks; first release can use all existing dependencies. Approval of this feature must explicitly resolve the demo exception to ADR-010 without changing its production decision.

## Runtime composition

| Process / artifact | Owner / responsibility | Packaging considerations |
| --- | --- | --- |
| auth-service | identity | Session, credential and authorization contracts; bootstrap client ID and secrets |
| ingest-gateway | ingestion | OTLP gRPC/HTTP, existing ingest and API-key semantics |
| stream-processor | processing | Kafka input/output, normalization |
| storage-writer | telemetry-storage | ClickHouse writer, durable offsets and retention |
| query-api | investigation | Query and streaming APIs |
| admin-service | service-control | Control-plane migrations and management |
| alert-evaluator | incident-response | Evaluation and notification; no real outbound notification defaults |
| catalog-service | service-model | Catalog and provider capabilities |
| health-service | service-assessment | Health assessment |
| frontend / nginx | operational-experience | Production assets, same-origin API routing, SSE, deep links |
| PostgreSQL | distribution + schema owners | Preserve schemas, role grants, bootstrap and migration order |
| ClickHouse | distribution + telemetry-storage | Preserve tables and query semantics |
| Apache Iggy | distribution + processing | One node (`127.0.0.1:8090`), existing topic contracts, authenticated per-service users (ADR-050); Apache-2.0 license notice preserved |
| Zitadel | identity | OIDC provider (`127.0.0.1:8082`) behind same-origin nginx proxy (`:8080`); OpenFGA omitted per DD-04 |
| demo seed / supervisor | distribution | Deterministic fixtures, PID 1 lifecycle, `/demo-healthz` diagnostics |

All 9 Rust binaries from `docker-compose.yml` and `distribution/manifest.yaml` (`auth-service`, `ingest-gateway`, `stream-processor`, `storage-writer`, `query-api`, `admin-service`, `alert-evaluator`, `catalog-service`, `health-service`) are built and verified. Verification collectors, smoke runners, watchdog and testbench are not mandatory runtime processes and remain external to the demo image.

Proposed graph: browser -> nginx (`:8080`) -> Zitadel (`127.0.0.1:8082`) or service APIs (`127.0.0.1`); OTLP clients -> ingest (`:4317/:4318`) -> Apache Iggy (`127.0.0.1:8090`) -> processing/writer -> ClickHouse (`127.0.0.1:8123`) -> query (`127.0.0.1:8090` internal API port, distinct from Iggy's broker port of the same number on loopback); services -> auth/control/catalog/health/alerting over loopback; auth -> Zitadel/PostgreSQL (`127.0.0.1:5432`). Co-location changes addressing, not dependency direction.

### Runtime contract

Illustrative interface (image does not exist yet):

```sh
docker run --rm --name observable-demo \
  -p 127.0.0.1:8080:8080 \
  -p 127.0.0.1:4317:4317 \
  -p 127.0.0.1:4318:4318 \
  ghcr.io/ktjn/observable:demo
```

Open http://localhost:8080; optional `-v observable-demo-data:/data`. Exact image naming follows release conventions after discovery. Proposed DEMO_PUBLIC_URL defaults to http://localhost:8080, DEMO_SEED defaults to enabled, DEMO_ADMIN_PASSWORD optional secret override (prefer file), DEMO_LOG_LEVEL controls verbosity. Validate all settings; document port mapping and allowed hostnames. No production env flag may turn a normal service artifact into an insecure demo. No published DB/broker/admin listeners. Browser OIDC discovery, issuer, callback, cookies and logout must agree on canonical public origin: prototype same-origin proxy with reserved path if supported; otherwise approve explicitly documented separate loopback identity port. Internal issuer validation must not be disabled to work around routing. Resolve current OpenFGA/Zitadel port collision in shared network namespace and all Compose DNS references, health URLs and the Iggy advertised address. Bind internal services to loopback where supported. Preserve internal service credentials and role grants despite shared host/network.

### State and lifecycle

One data root with separate subdirectories for PostgreSQL, ClickHouse, Apache Iggy, identity/bootstrap metadata and initialization version; separate process users where supported; no world-writable bootstrap directory. Runtime temporary files under /run or equivalent. Build immutable application/config layers; never initialize data at image build. Acquire exclusive data-root lock; reject second instance sharing volume. Generate secrets on first start, persist with restricted permissions, never regenerate on restart; provision via supported tools. Report generated administrator credential via deliberate local mechanism (restricted file retrievable by docker exec), not logs. Bootstrap markers written atomically only after verified completion; resume partial setup safely. Use existing ordered migrations and topic setup, prove replay behavior, never infer success from directory existence. Seed via existing APIs/seed tool where available, no duplicate tenant or fixture identities on restart. Seed only demo tenant, bounded sample size, no live destinations. Continuous optional generator uses scoped API key and bounded rate; no self-observability feedback loop. Explicit reset is stop/delete volume or documented ephemeral restart; no auto-delete.

Startup DAG: validate config/permissions/lock -> start PostgreSQL, ClickHouse, Apache Iggy -> readiness probes -> schema/grants/topics -> identity setup and policy bootstrap -> auth -> remaining services according to verified dependency DAG -> frontend and optional seed -> aggregate readiness. Bound waits and retry transient failures; fail on permanent configuration/migration error with actionable redacted diagnostics. Aggregate health includes critical dependency checks and user-visible readiness; distinguish startup from failed state. On critical process exit, stop siblings and exit nonzero (first release); no indefinite broken partial demo. SIGTERM: stop generator and ingress, drain processor/writer within configured deadline, then service and DB shutdown, reap children. Document forced stop and replay limitations. No privileged mode, nested containers, host mounts or Docker socket. Prefer non-root PID 1 where supported; if bootstrap needs elevated UID, narrow capabilities and drop privileges before steady state.

## Requirements and independent verification specifications

All IDs below are feature-local proposed requirements, not amendments to existing OBS IDs. P0 mandatory for initial release; P1 optional separately approved. Each test has precondition/input, observable result and negative boundary. Distribution owns parent integration; domain owners own service-level verification.

| Requirement | Priority / owner | Acceptance criterion and verification |
| --- | --- | --- |
| DEMO-001 Single image | P0 distribution | T01: clean Docker host with image pulled, no other services/config; run documented command, exactly one container, UI ready; repeat with no runtime internet (isolated network with host access); no dependency downloads, external calls or sibling containers. |
| DEMO-002 Complete inventory | P0 distribution | T02: compare manifest against actual Compose runtime services/capabilities; check executable dependencies, assets, migrations, proto files, licenses, and all required processes; deliberately omit a binary, startup must fail. |
| DEMO-003 Bootstrap | P0 distribution/schema owners | T03: fresh volume, inspect schema versions, grants, topics, tenant and identity; interrupt each setup stage then restart, no duplicate fixtures or partial readiness; invalid migration exits nonzero. |
| DEMO-004 Network | P0 distribution/experience | T04: enumerate listeners and published ports; only declared browser/OTLP endpoints reachable externally; test occupied host port, alternate supported public URL, SPA deep link and SSE; reject unsupported public origin. |
| DEMO-005 Authenticated browser | P0 identity/experience | T05: fresh browser login, refresh, logout, callback, expiry and restart with real OIDC; invalid state/token/issuer rejected, protected API inaccessible anonymously. |
| DEMO-006 Authorization parity | P0 identity and consumers | T06: two tenants, admin/viewer and scoped keys; allowed operations succeed; denied cross-tenant/resource/purpose, expired elevation, unknown resource and provider failure fail closed; verify direct API/list/search/export and audit, not only UI. |
| DEMO-007 Telemetry pipeline | P0 ingestion/processing/storage/investigation | T07: send supported OTLP traces/logs/metrics via both transports and Prometheus remote write as existing contract permits; verify query correlations, queue offsets, expected rows, invalid credential and malformed input rejected. |
| DEMO-008 Functional parity | P0 domain owners/experience | T08: run existing smoke scenarios for dashboards, catalog, health, alert/SLO, key management and query; preserve supported signal limitations and route behavior; explicitly list external integration/NLQ dependencies and unavailable behavior. No fake success. |
| DEMO-009 Demo dataset | P0 distribution | T09: fresh seeded instance shows bounded representative traces/logs/metrics and correlated scenarios; restart twice without duplicate fixture identities; disable seed and confirm no demo telemetry; no real webhook/provider calls by default. |
| DEMO-010 Persistence | P0 distribution/storage/control | T10: create dashboard, key, alert and ingest known trace; stop/remove/recreate with same volume, data and credentials preserved; fresh volume isolated; concurrent writer rejected; incompatible version fails without mutating state. |
| DEMO-011 Lifecycle | P0 distribution | T11: SIGTERM during ingestion, stop within 60s grace period; verify data/offset consistency after restart within existing at-least-once semantics; kill each critical child and expect nonzero container exit, no zombies; dependency timeout yields diagnostics. |
| DEMO-012 Resource envelope | P0 distribution | T12: provisional 4 vCPU, 8 GiB container limit, 20 GiB free disk, Linux amd64; three cold starts ready within 180s after image pull; idle after stabilization <3 GiB RSS/cgroup working set (record metric), 30-min 100 spans/s + 100 logs/s + 100 metric points/s with no OOM or unbounded lag, queries p95 <2s for agreed representative fixture; compressed image <=2.5 GiB target; record size, CPU, peak memory, disk, throughput and same-host Compose comparison. These thresholds need approval and measurement. |
| DEMO-013 Security and distribution separation | P0 distribution/identity | T13: inspect image/history/SBOM, no fixed secret or test credentials, no privilege/socket requirement, restricted data permissions, no secrets in logs; verify production artifact/Helm/Compose do not enable demo provisioning or bypass. |
| DEMO-014 Release and diagnostics | P0 distribution | T14: immutable build metadata, SPDX SBOM, license review (all bundled components, including Apache Iggy, are permissively licensed as of ADR-050; automatic public GHCR bundling remains `workflow_dispatch`-only pending a separate decision to relax it — local build via `scripts/demo-build.sh`), clean-host quickstart, `/demo-healthz` and redacted failure logs. |
| DEMO-015 Existing deployment regression | P0 coordinator | T15: existing local-ci, Compose smoke/perf and Helm checks pass unmodified; no weakened assertions, existing release targets remain unchanged; regression blocks release. |
| DEMO-016 Optional OpenFGA-free profile | P1 identity | T16: inventory checks/writes/store bootstrap and full policy semantics; provider contract suite against OpenFGA and candidate scoped provider, T06 negative matrix and failure/cache/revocation tests; demonstrate same accepted demo policy outcomes and lower complexity; no fallback to allow; if unsupported ReBAC is required, retain OpenFGA or explicitly narrow approved demo scope. |
| DEMO-017 Optional local identity | P1 identity | T17: only if approved separately, verify same auth/session/API key contracts, isolation from production builds, no hardcoded universal user, denial and logout/expiry; otherwise retain Zitadel. |

## Risk and completeness review

| Risk | Severity | Mitigation / evidence |
| --- | --- | --- |
| R1 Shared port and OIDC issuer mismatch | High | DD-05, T04/T05; prove browser and server discovery before full packaging. |
| R2 Silent authorization weakening | Critical | DD-04, T06/T16; no bypass, compare actual policy, separate approval. |
| R3 Database grants/partial migrations or duplicated seed | High | T03/T10; reuse existing scripts and test interrupted initialization. |
| R4 Resource contention, OOM, queue growth | High | T12; cap broker and DB resources, retention and seed rates; keep workload modest. |
| R5 Orphan processes or lost queued data | High | T11; supervise all children, ordered shutdown and replay. |
| R6 Native ABI/redistribution and upstream image licenses | High | T02/T14; pin versions/digests, use supported packages or binaries, verify ldd and architecture; review each vendor license and notices, block redistribution if not permitted. |
| R7 Demo exposure or production activation | Critical | T04/T13; loopback publication, generated secrets, separate artifact and configuration. |
| R8 Misleading feature parity with external AI/providers | Medium | T08; capability inventory, documented offline behavior, no mock presented as real. |
| R9 Version drift or unsupported volume upgrade | High | T10/T14/T15; reuse pinned sources and version metadata, explicit compatibility policy. |

Resolved decisions before implementation: same-origin OIDC routing on `:8080` -> `127.0.0.1:8082` (DD-05), Python 3 PID 1 supervisor (DD-02), OpenFGA omitted per D01 audit (DD-04), local/manual-workflow GHCR publish policy (R6/DEMO-014, originally motivated by Redpanda's RCL, retained as policy after the Revision 3 Apache Iggy swap pending a separate decision), ADR-010 demo exception documented.

Approval record: requester approved P0 scope, OpenFGA omission, and local/opt-in build policy; baseline commit `ff91951ace172a43a3bb4a39c888ccb9d5df5723`; revision 2. Revision 3 (2026-12-09): broker swapped from Redpanda to Apache Iggy per ADR-050, which Tommy accepted on 2026-12-08; this revision mechanically carries that acceptance into the demo's own decision record rather than reopening it.