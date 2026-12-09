# Test Strategy

## 18. Test Strategy

### 18.1 Testing Layers

**Unit**
- parsers
- query builders
- auth policies
- retention logic
- alert evaluators
- UI state reducers/hooks

**Contract**
- OTLP compatibility
- API schema compatibility
- SDK compatibility
- auth provider compatibility

**Integration**
- ingest → queue → storage
- query → storage pushdown
- alert → notification
- tenant isolation
- collector/agent interoperability

**End-to-end**
- service emits telemetry
- telemetry visible in UI
- alert fires
- incident created
- deep links resolve
- dashboard renders
- RBAC enforced

**Performance**
- ingest throughput
- query latency
- high-cardinality stress
- compaction impact
- backpressure behavior
- cold-tier restore

**Chaos/resilience**
- broker outage
- storage node loss
- region loss
- partial auth outage
- queue lag surge
- clock skew
- duplicate ingest

**Security**
- auth bypass
- tenant escape
- injection on query DSL
- SSRF in integrations
- PII leak tests
- secret exposure
- supply chain gates

### 18.2 Test Data Strategy

- synthetic telemetry generators
- replay corpus from known workloads
- golden traces/log bundles
- high-cardinality torture datasets
- malformed payload corpus

### 18.3 Non-Functional Acceptance Targets

| Metric | Target |
|--------|--------|
| ingest availability | 99.95% |
| query API availability | 99.9% |
| P50 query latency (hot path) | < 1s |
| P95 common dashboard load | < 3s |
| alert detection latency | < 60s |
| tenant cross-read | zero in all policy tests |
| data loss | zero for committed buffered ingest under single-node failure |

### 18.4 Local Validation and Release Gates

Per [ADR-019](adr/ADR-019-ci-scripts-runnable-locally.md), validation runs locally;
GitHub builds and publishes/deploys artifacts. Local evidence maps the test strategy
to merge and release decisions; build success alone does not establish test success.

| Gate | Trigger | Required scope |
|------|---------|----------------|
| Local fast path | before push | formatting, linting, unit tests, contract linting, changed-package builds, docs checks |
| Local integration smoke | before push | changed service integration tests, applicable Testcontainers suites, tenant isolation policy tests, migration dry-runs |
| Local integration | before merge | full unit suite, contract suite, integration suite, generated client drift checks |
| Local extended | applicable change or release preparation | E2E workflows, performance smoke baseline (`scripts/perf-smoke.sh`), high-cardinality datasets, malformed payload corpus, chaos/resilience, dependency scans |
| Local release candidate | before release tag or promotion | full E2E, performance, security, backup/restore, rollback, upgrade, and migration tests |
| Production canary | progressive rollout | SLO analysis, alert latency, queue lag, ingest error rate, query latency, tenant isolation smoke |

**Performance smoke baseline** (`scripts/perf-smoke.sh`): runs 20 samples against every ingest and query endpoint, reports P50 and P95 per path, and exits non-zero if any path exceeds its threshold (ingest P50 < 500 ms / P95 < 1000 ms; query P50 < 1000 ms / P95 < 3000 ms per §18.3). Run locally with `docker compose up perf-smoke --abort-on-container-exit`. Thresholds are overridable via env vars (`P50_INGEST_MAX_MS`, `P95_INGEST_MAX_MS`, `P50_QUERY_MAX_MS`, `P95_QUERY_MAX_MS`).

**Release-candidate umbrella** (`scripts/release-candidate-suites.sh`): sequences the load baseline, tenant-escape smoke, one-service chaos probe, and kind rollback gate in one local command for P4-S8 readiness evidence. The chaos probe (`scripts/chaos-smoke.sh`) restarts `storage-writer` in the local compose stack and verifies that newly ingested data becomes queryable again while the cross-tenant denial check still fails closed.

Run `docker compose up perf-smoke --abort-on-container-exit` for changes that can
affect ingest latency, query latency, dashboard load, ClickHouse query shape,
storage writes, stream processing, Docker resource limits, or service startup
ordering. If skipped, the PR must explain why performance is not in scope.

Tests that guard tenant isolation, auth bypass, schema compatibility, migrations, and data loss are release blockers. Performance and chaos failures are promotion blockers unless explicitly waived by the responsible domain owner with a documented expiry.

### 18.5 Agent Iteration Verification

Tiny agent iterations must include enough verification for the slice they change without forcing unrelated full-suite work into every PR.

The standard is **no new errors introduced**. A PR may document pre-existing failures in the target branch, but it must not add, mask, downgrade, or normalize any new failure. If a baseline check already fails before the change, the agent must capture that baseline and prove the iteration does not worsen it.

| Slice type | Minimum verification |
|------------|----------------------|
| Spec or ADR only | diff review, Markdown/link or diagram check when available, ADR/spec synchronization note |
| API or schema contract | contract test, generated-code drift check, backward-compatibility check |
| Backend behavior | focused unit test, service contract test, relevant lint/format checks |
| Ingest or storage path | parser/normalization test, applicable Testcontainers persistence or queue integration test, tenant partition assertion |
| Auth or tenancy | positive and negative policy tests, tenant-cross-read denial test |
| Frontend behavior | component/unit test or browser smoke for the changed route/state, typecheck |
| Deployment or CI | render/dry-run check, policy validation, rollback note |

## 18.7 Per-Iteration No-Regression Rules

Every iteration must use a change-scoped test plan before implementation and report the actual result in the PR.

**Current mandatory smoke coverage**

`scripts/local-ci.sh` runs `docker compose up smoke-test --abort-on-container-exit`
for code changes unless Docker or smoke tests are explicitly skipped. The smoke
test must continue to prove at least one successful path for trace ingest, trace
detail query, trace search, log ingest, metric ingest, OTLP gRPC ingest, and
service discovery.
1. Identify touched surfaces: docs, API/schema, backend, frontend, ingest/storage, auth/tenancy, deployment, CI, data migration, or security.
2. Select the minimum checks from `18.5` plus any existing repo-wide checks required for that surface.
3. Run a baseline check first when the target branch is suspected to be red or flaky.
4. Implement the change.
5. Re-run the selected checks and any tests that previously failed in the same touched area.
6. Fix all new failures before opening the PR.
7. Record commands, results, baseline status, skipped checks, and the statement `New errors introduced: none`.

**New errors include**
- test failures, snapshot drift, type errors, lint findings, formatting drift, generated-code drift, dependency audit findings, policy violations, secret scan findings, broken links, invalid diagrams, failed migration dry-runs, runtime panics, browser console errors, accessibility regressions, and newly flaky tests
- reduced coverage on touched behavior unless the PR explains why coverage is intentionally moved or replaced
- skipped, weakened, deleted, or quarantined tests without an issue, owner, expiry date, and reviewer approval

**Baseline handling**
- If the baseline is green, the iteration must leave the selected checks green.
- If the baseline is red for unrelated known failures, the PR must list the failing checks and show the same checks do not regress after the change.
- If the change touches an area with a red baseline, fixing the baseline is preferred. If that is too large, the PR must include a narrow passing test that covers the new behavior.
- Agents must not mark a PR complete when the only verification is "tests already failed" or "checks could not run" without narrower evidence for the changed behavior.

**PR verification block**

```markdown
Checks run:
Baseline:
Result after change:
New errors introduced: none
Skipped checks:
Known pre-existing failures:
Follow-up test debt:
```

Agent PRs must report:
- commands run and their result
- baseline status when relevant
- checks intentionally skipped and why
- confirmation that no new errors were introduced
- evidence that specs and ADRs are synchronized
- the next smallest slice needed to continue toward the phase exit gate

### 18.8 Testcontainers Integration Test Policy

Testcontainers is the standard service-level integration harness for code that
requires real containerized dependencies without the full Docker Compose or
Kubernetes topology. See [ADR-025](adr/ADR-025-testcontainers-integration-tests.md).

Use Testcontainers when a changed backend service path depends on one or more of:

- PostgreSQL migrations, SQL queries, transaction semantics, or row-level fixtures
- ClickHouse schema, query semantics, inserts, TTL behavior, or tenant filtering
- Apache Iggy topic creation, producer/consumer behavior, offsets, or retry handling
- S3-compatible object storage behavior for retention tiers, backup, restore, or profile blobs
- OpenFGA or another containerized policy engine where mock-only tests would miss wire or schema behavior

Do not use Testcontainers when the changed behavior is pure logic, frontend-only
RTL/MSW coverage, a full-stack smoke path, Kubernetes rendering/rollback, or a
browser workflow. Those remain covered by unit tests, frontend integration tests,
Docker Compose smoke tests, kind tests, or browser tests as appropriate.

**Mandatory agent rule:** if an agent changes backend code that touches a real
dependency boundary listed above, the iteration must add or update the narrowest
applicable Testcontainers test and run it before opening the PR. If the test is
not applicable, the PR must state why and identify the replacement verification
signal. Skipping applicable Testcontainers coverage requires the same issue,
owner, expiry date, and reviewer approval expected for other regression-gate
exceptions.

**Fixture rules**

- Each Testcontainers suite must create isolated test data and must not depend on
  a developer's long-running local database, broker, or object store.
- Container images must follow the dependency pinning rules in
  `spec/10-process.md §16.10`.
- Startup readiness must be explicit: wait for the service protocol or health
  endpoint used by the test, not only for a process to start.
- Tests must clean up resources or use randomized names so repeated and parallel
  runs do not observe stale rows, topics, buckets, or tenants.
- The test helper API should live near the owning service crate first. Promote a
  shared helper only after at least two services need the same fixture shape.

**Initial coverage targets**

1. PostgreSQL migration and repository tests for auth-service and query-api audit paths.
2. ClickHouse repository tests for storage-writer inserts and query-api tenant-filtered reads.
3. Apache Iggy producer/consumer tests for ingest-gateway and stream-processor queue boundaries.
4. Object-storage tests when warm retention, backup/restore, profiling, or cold-tier work begins.

### 18.9 Kubernetes Test Strategy

Kubernetes-specific testing follows the same layered model as other test categories, with
additional gates at the manifest and cluster-level.

**Layer 1 — Local manifest validation (before push)**

- `helm lint` validates YAML syntax, required fields, and Helm template correctness for
  both `charts/observable-common` (library) and `charts/observable` (application).
- `helm template --dry-run` renders the full manifest set and confirms all library template
  calls resolve without errors.
- Run locally: `bash scripts/helm-lint.sh`
- Run before push through `bash scripts/local-ci.sh`; GitHub does not repeat Helm validation.

**Layer 2 — local kind cluster integration (deployment changes and release preparation)**

- `scripts/kind-test.sh` creates a fresh kind cluster, loads the local Docker image, deploys
  the infrastructure Helm chart (`charts/observable-infra`), creates migration ConfigMaps,
  installs the application chart, and verifies each service health endpoint responds.
- The smoke path sends an OTLP trace through ingest-gateway and queries it back via query-api,
  proving the ingest→Apache Iggy→stream-processor→ClickHouse→query-api pipeline round-trips in k8s.
- Rollback verification: the test upgrades to revision 2 and executes `helm rollback 1`,
  then asserts Deployment replica counts match revision 1 values.
- Run locally: `bash scripts/kind-test.sh`
- Record local kind results for deployment changes and release candidates; there is no GitHub kind-validation workflow.

**Layer 3 — Shared integration cluster (release candidates)**

- Release candidate artifacts (immutable commit-tagged images) are deployed to a shared
  integration cluster using the same chart.
- Smoke, tenant-isolation, RBAC, and audit-log checks run against the shared cluster.
- This environment is not created by this PR; it is a future Phase 4 gate.

**What kind tests do not cover**

| Gap | Mitigation |
|-----|-----------|
| Persistent volume behaviour | Docker Compose smoke test covers storage round-trip |
| Multi-replica HA | ClickHouse Operator work deferred to Phase 4; Apache Iggy clustering has no production-readiness statement yet (ADR-050) |
| Network policy enforcement | Deferred; unit tests verify tenant isolation at code level |
| Operator-managed stateful services | In-cluster single-pod infra used for kind tests |
| Production resource sizing | Values tuned per environment via overrides file |

**Rollback test acceptance criteria**

A Kubernetes slice is considered verified when:
1. `helm lint` exits 0 with no warnings.
2. `helm template --dry-run` renders without errors.
3. `scripts/kind-test.sh` exits 0, meaning all service Deployments became `Available`
   and `helm rollback` returned the cluster to the previous revision.
4. No new errors are introduced in the Rust unit/integration suite.

**Schema rollback policy (referenced in 18.4 and ADR-013)**

Schema migrations are forward-only. Every migration file must be backward-compatible with the
immediately preceding application image version. Local release-candidate verification requires a
matrix test that deploys the new schema against the previous image to verify compatibility.
If compatibility cannot be maintained, the migration is split into a zero-downtime multi-step
deployment (expand–migrate–contract pattern).
