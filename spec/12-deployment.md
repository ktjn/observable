# Deployment and Operations

## 19. Deployment Specification

### 19.1 Recommended Runtime

Kubernetes is the production orchestration target. Docker Compose and single-node evaluation are supported deployment profiles, not second-class development-only modes; do not require Kubernetes to evaluate Observable.

Reasons:
- operability
- autoscaling
- workload segregation
- progressive delivery
- standard service mesh/policy integration

### 19.2 Deployment Model

- control plane on k8s
- data plane on k8s + stateful services
- managed storage where acceptable
- object storage externalized
- edge POP/collector option for RUM

### 19.3 Release Strategy

Use progressive delivery. Argo Rollouts supports blue-green and canary patterns natively.

Deployment sequence:
1. build signed artifact
2. run unit/integration/contract suites
3. ephemeral env smoke
4. canary in internal tenant
5. progressive rollout
6. automated analysis gates
7. rollback on SLO regression

### 19.3.1 Build and Artifact Strategy

Builds are produced by CI and promoted by GitOps. CI owns artifact creation; deployment controllers own reconciliation into Kubernetes environments.

**Build stages**
1. resolve pinned dependencies from lockfiles
2. validate generated code, protobuf/OpenAPI contracts, and schema migrations
3. compile Rust services and frontend assets
4. run unit, contract, and changed-service integration tests
5. build container images from minimal runtime images
6. generate SBOMs and provenance attestations
7. sign images and attach checksums
8. render Helm/Kustomize manifests for target environment profiles
9. publish artifacts to registries using immutable commit-based tags

Container builds must use multi-stage Dockerfiles and BuildKit cache mounts for package manager
and compiler caches. Cache mounts are allowed for apt, Cargo registry/git/target, and npm cache
directories; runtime images must receive only compiled binaries or static frontend assets.

**Artifact inventory**
- service container images
- frontend static asset bundle or frontend container image
- migration bundles
- generated API/SDK packages
- rendered Kubernetes manifests
- SBOM, provenance, signature, and checksum metadata

**Promotion model**
- PR builds are disposable and never promoted to production.
- Main builds may deploy only to shared integration.
- Release-candidate builds may promote to perf/staging after integration gates pass.
- Production builds must be release-candidate artifacts that passed staging, canary, automated analysis, and rollback checks.
- Rebuilding the same commit for promotion is disallowed; promote the same signed artifact across environments.

### 19.3.2 Component Build-Time Isolation and Packaging

[ADR-035](adr/ADR-035-component-independence.md) (as amended 2026-11-01) establishes build-time component
isolation within the unified monorepo.

Each deployable component has its own dedicated Docker build target (`component-runtime`, parameterized
by `SERVICE`) and scoped CI compilation (`scripts/ci_changed_components.py`), ensuring that changes to
one component's dependency closure compile only that component and do not trigger rebuilds of unrelated
services.

Following alignment with the machine-checkable System Specification ([spec/system.yaml](system.yaml)),
publishing separate per-component OCI images to external registries on independent release cadences is
superseded in favor of releasing the full platform as a verified, unified distribution (`Observable`),
while retaining per-component build-time isolation, local image tagging, and independent version tracking
in `distribution/manifest.yaml`.

The monorepo [declared build-input identity](../distribution/README.md#declared-build-input-identity)
resolves `component-input-v2` from committed bytes and digest-pinned recipes: every `FROM` image and
the Dockerfile frontend is bound to an immutable index digest, and only stages reachable from the
component's build target contribute image/material entries (the whole-file recipe digest still covers
the rest). Effective build arguments are fingerprinted: fixed Rust SERVICE selection, or the
reviewed web mode and public OTLP endpoint defaults/overrides. Snapshot builds recompute the
declared evidence from their tar recipe, pass explicit argument values and verify the input-digest
image label. Version 1 omitted these values and cannot be treated as equivalent.

The [recipe-image verifier](../distribution/README.md#pinned-recipe-image-verification) separately
checks the pinned Docker Hub indexes and unique baseline amd64/arm64 child manifests through
fixed-origin, anonymous pull-scoped reads. Raw digests, descriptor size and media type must agree.
Tokens are never persisted/returned, and no credentials are discovered or registry state changed.
This verifies registry manifest content and declared platform association, not publisher signatures,
layer/config availability, independently measured architecture or actual frontend/build usage.
Complete external-material identity and authenticated release history remain required; these
partial results never authorize publication.

The initial monorepo [attestation verifier](../distribution/README.md#authenticated-image-attestations)
enforces ADR-035's fixed repository/direct-workflow, approved source/signer commit,
GitHub OIDC and hosted-runner policy. Both SLSA v1 and SPDX statements must name the
exact component image and digest. This read-only evidence is not a complete build-input
identity or a trusted release-planner record; external-material completeness,
source eligibility, history and publication race protection remain required.

`observable-distribution` owns the product release. It pins an exact compatible set of component
versions and owns Docker Compose composition, the Helm umbrella chart, full-system E2E, component
compatibility, upgrade/rollback tests, and deployment documentation.

Component repositories run their own unit, contract, component-integration, security, and image
gates. Cross-component acceptance runs from the distribution repository against released artifacts.

The [npm material preparer](../distribution/README.md#verified-npm-materials-and-offline-installation) verifies locked web archive bytes and revalidates them against
approved Git metadata before an isolated `npm ci --offline --ignore-scripts` installation. A native
Windows/amd64 full-lock install passed for 421 archives and 434 external package records. This is
partial consumption evidence: offline OCI builds, complete external materials, authenticated history
and publication safety remain open; it grants no release identity or publication authorization.
The [native web build](../distribution/README.md#native-web-compilation-from-verified-materials) additionally compiles committed production source
from those materials and records a static-output digest inventory. Its compiler environment is
restricted, but native execution has no network isolation or verified toolchain provenance; this
compilation evidence does not satisfy the offline OCI build or publication gates.

The [offline web image builder](../distribution/README.md#offline-web-oci-image-builds) now executes the generated npm install and production
compile recipe with BuildKit RUN networking disabled and cache reuse disabled. Web amd64 and emulated arm64 image
binding and isolated nginx static serving passed. Its generated recipe/context identity is separate
from the original Dockerfile declaration; pinned image resolution still uses registry transport.
Trusted builder/material provenance, native arm64 hardware, release history and publication protection
remain required. The local result grants no publication authorization.

The [Cargo material preparer](../distribution/README.md#verified-cargo-materials-and-frozen-resolution) verifies exact committed crates.io archive SHA256 values,
then reconstructs a directory source with independently generated per-file checksums. All 526
registry archives verified, and frozen resolution passed for 543 packages/17 workspace members in a
network-disabled pinned Rust container with private Cargo state. The auth-service release binary
also compiled frozen/offline and passed dynamic linkage without additional apt/rustup downloads.
This verifies registry source consumption and that binary path, not all native toolchain materials,
deployable image behavior or release authority.

The [APT material preparer](../distribution/README.md#locked-apt-materials-and-offline-installation) records native signed
Debian resolution for the pinned Rust builder/runtime bases on amd64 and arm64: 16 builder and
18 runtime archives per platform. A committed lock governs later HTTPS fetch and byte-revalidated
staging; generated installers guard base dpkg state, select only locked archives and prohibit
downloads. All four closures installed in network-disabled containers with exact dpkg versions,
tool/CA/linkage checks and unlisted archives ignored; a missing archive failed before installation.
Arm64 used emulation. This supplies native package material evidence, not a completed service image,
reproducibility or publication authority.

The [offline Rust image builder](../distribution/README.md#offline-rust-oci-image-builds) now combines Git-only workspace
source with reverified Cargo archives and committed builder/runtime APT closures. Its generated
recipe disables RUN networking and cache reuse, compiles a frozen release and preserves the non-root
runtime/proto/entrypoint contract. Inspected image digests, platform, labels and runtime configuration
must match the local request. Component/platform runtime acceptance is separate; full release identity
and publication authorization remain false. Auth amd64 built successfully and passed non-root
runtime linkage/CA/proto checks, exact runtime package versions and HTTP 200 `/health`/`/readyz`
against an isolated disposable PostgreSQL instance. Other Rust components/platforms, migrations,
OIDC and full cluster acceptance remain open.

The [process image acceptance](../docs/component-process-offline-verification.md) additionally exercises native Kafka/CMake compilation and
real log delivery. Broker-loss verification exposed a transient receive error terminating process;
the source fix now preserves the consumer across transport loss, with fatal/other errors still
propagated. Testcontainers stop/restart recovery and focused package checks pass. The corrected
image passed non-root runtime checks, raw-to-normalized log delivery and broker-loss readiness 503
while liveness remained 200. Other component/platform and full durability/integration gates remain open.

The [storage image acceptance](../docs/component-store-offline-verification.md) now passes on amd64: the
actual offline-built executable persisted a normalized broker log with all 15 fields preserved
against the four committed ClickHouse migrations. Non-root runtime checks and ClickHouse-loss
readiness 503/liveness 200 also passed. Offset durability, dependency recovery, other signals and
remaining component/platform acceptance remain open; release identity/publication flags stay false.

The [ingest image acceptance](../docs/component-ingest-offline-verification.md) passes on amd64 using the
actual offline auth image, migrated PostgreSQL and Redpanda. Missing/invalid tokens returned 401
without advancing the raw topic; authenticated OTLP logs reached the broker with token-bound
tenant/environment and all fields checked. Runtime and broker-loss readiness/liveness checks
passed. Recovery, other signals/platforms and full release authority remain open.

The [control image acceptance](../docs/component-control-offline-verification.md) passes on amd64: actual auth,
PostgreSQL persistence and both deployment create/finish broker events were checked. Rejected
writes changed neither rows nor offsets. During broker loss, another deployment still persisted
with 201 and PG-only readiness stayed 200, matching the existing best-effort event policy. Other
control paths, full target independence, recovery/platform and release-authority gates remain open.

The [alerting image acceptance](../docs/component-alerting-offline-verification.md) passes on amd64: the actual
background worker created, updated without a duplicate ID and resolved a threshold firing from
real ClickHouse samples. Authenticated tenant-scoped reads, cross-tenant detail 404s, runtime
checks and ClickHouse-loss readiness 503/liveness 200 passed. Other rule types, notifications,
incidents, recovery/platform and release-authority gates remain open.

The [query image acceptance](../docs/component-query-offline-verification.md) passes on amd64: actual log
reads round-trip all 15 fields with tenant-scoped search/facets/tail/context, rejected tenant
headers and cross-tenant pivot 404s. PostgreSQL contains the exact 10 query/15 credential audit
events. Runtime and ClickHouse-loss readiness/liveness passed. All seven Rust components now have
[recorded amd64 offline builds](../distribution/README.md#rust-amd64-acceptance-inventory) at their listed revisions; this is not a single-revision distribution
or full-runtime acceptance. Rust arm64, remaining runtime/cluster and release-authority gates stay open.

The [release history and publication boundary adapter](../distribution/README.md#release-history-and-publication-boundary-adapter)
bridges registry inspection, attestation verification and authoritative release history into
verified observations for the release planner, enforcing live reinspection, writer serialization
and tag overwrite prevention.

The [verified build-input identity](../distribution/README.md#verified-build-input-identity)
verifier binds source closure integrity, package manifest version parity, pinned base image manifests,
and locked Cargo/APT/npm materials, yielding authenticated records with identity_verified: true. Live publishing,
Rust arm64 and full cluster gates remain open.


Full identity and publication flags remain false.

### 19.4 Environment Topology

- local dev
- CI ephemeral
- shared integration
- perf/staging
- production
- regulated/single-tenant variant

### 19.5 Disaster Recovery

- multi-AZ mandatory
- multi-region optional at first release
- restore drills quarterly
- RPO/RTO defined per retention tier

### 19.5.1 Self-Observability Deployment

Self-observability is deployed as an OpenTelemetry-native telemetry path, not as a
Prometheus-first monitoring stack. Every Observable workload emits OTLP traces, metrics,
and logs with standard OpenTelemetry resource attributes. Health and readiness probes remain
Kubernetes-native, and Prometheus-format scraping is allowed only as a compatibility receiver
inside the OpenTelemetry Collector for infrastructure or third-party components that do not
emit OTLP directly.

This section extends `spec/17-self-observability.md` into the deployment model. The logical
destination is always a `system` tenant. The physical destination is selected per environment:

| Mode | Use | OTLP destination |
|------|-----|------------------|
| `self` | local development, bootstrap, internal dogfooding | the primary Observable instance's `ingest-gateway` |
| `observer_instance` | production, customer-facing, regulated, and staging environments | a second Observable instance dedicated to observing the primary instance |

Production-like environments SHOULD use `observer_instance` so operators can inspect primary
platform health when the primary ingest, query, storage, UI-serving, or infrastructure path is
degraded. The `self` mode is retained for dogfooding the full ingest pipeline and for local
developer workflows where a second instance is unnecessary.

**Deployment components**

| Component | Deployment role | Native telemetry path |
|-----------|-----------------|-----------------------|
| Observable services | `ingest-gateway`, `auth-service`, `storage-writer`, `stream-processor`, `query-api`, alert evaluators, background workers, and migration jobs | OTLP traces, metrics, and logs exported through the workload OTel SDK or sidecarless collector endpoint |
| Frontend runtime | React app served by nginx or equivalent frontend container | Browser OTel signals for route changes, API calls, Web Vitals, runtime errors, failed resource loads, and critical interaction latency |
| OTel Collector gateway | Per-cluster collector Deployment receiving platform OTLP and infrastructure signals | OTLP receiver and exporter; processors add environment, cluster, namespace, workload, build, and deployment attributes |
| OTel Collector node agent | DaemonSet for node, pod, container, filelog, and kubelet signals | OpenTelemetry host, Kubernetes, kubelet, and log receivers; Prometheus receiver only for dependencies without native OTLP |
| Infrastructure dependencies | Kubernetes, ingress, service mesh if present, Apache Iggy, ClickHouse, PostgreSQL, object storage, and deployment controllers | Native OTel receivers where available; compatibility scraping converted to OTLP at the collector boundary |
| Observer instance | Independent Observable deployment for production-like self-observability | Receives OTLP from the primary environment into its `system` tenant |

**Required deployment configuration**

Each environment MUST define:

- `OBSERVABLE_SELF_OBSERVABILITY_MODE`: `self` or `observer_instance`.
- `OBSERVABLE_SELF_OBSERVABILITY_OTLP_ENDPOINT`: OTLP gRPC or HTTP endpoint for the selected destination.
- `OBSERVABLE_SELF_OBSERVABILITY_TENANT`: defaults to `system`.
- `OBSERVABLE_SELF_OBSERVABILITY_HEADERS_SECRET_REF`: secret reference for OTLP auth headers or API key material.
- `OBSERVABLE_DEPLOYMENT_ENVIRONMENT`, `OBSERVABLE_CLUSTER`, and `OBSERVABLE_RELEASE`: resource attributes applied by services, collectors, and frontend telemetry.

Service charts MUST expose these values through Helm and render them into Deployments, Jobs,
frontend runtime config, and collector configuration. Local Docker Compose MUST expose the same
configuration names, defaulting to `self` mode.

**Deployment diagram**

```mermaid
flowchart TB
    subgraph primary[Primary Observable environment]
        subgraph workloads[Observable workloads]
            frontend[Frontend runtime]
            services[Rust services and workers]
            jobs[Migration jobs and canary paths]
        end

        subgraph infra[Infrastructure dependencies]
            k8s[Kubernetes nodes, pods, ingress]
            iggy[Apache Iggy]
            clickhouse[ClickHouse]
            postgres[PostgreSQL]
            objectstore[Object storage]
        end

        agent[OTel Collector node agent]
        gateway[OTel Collector gateway]
        ingest[Primary ingest-gateway]
        system[(Primary system tenant)]
    end

    subgraph observer[Observer Observable instance]
        observerIngest[Observer ingest-gateway]
        observerSystem[(Observer system tenant)]
        observerUi[Observer UI and query API]
    end

    frontend -- OTLP browser signals --> gateway
    services -- OTLP traces metrics logs --> gateway
    jobs -- OTLP traces metrics logs --> gateway

    k8s -- OTel receivers --> agent
    iggy -- OTel or compatibility receiver --> agent
    clickhouse -- OTel or compatibility receiver --> agent
    postgres -- OTel or compatibility receiver --> agent
    objectstore -- OTel or compatibility receiver --> agent
    agent -- OTLP --> gateway

    gateway -- self mode OTLP --> ingest
    ingest --> system

    gateway -- observer_instance mode OTLP --> observerIngest
    observerIngest --> observerSystem
    observerUi --> observerSystem
```

The OpenTelemetry Collector is the protocol boundary. Downstream of the collector, telemetry
MUST be exported as OTLP to either the primary instance or the observer instance. Prometheus
scraping, log tailing, kubelet stats, and vendor-specific infrastructure receivers are collector
inputs only; they must not create a second primary monitoring data model.

Independent health and readiness checks remain required even when OTLP self-observability is
healthy. Kubernetes probes and external synthetic checks provide the failure-mode backstop for
cases where the primary OTLP ingest path or observer instance is unavailable.

### 19.6 Local Development

The current monorepo uses Docker Compose for external dependencies, Rust services, and the React
frontend. This remains the supported developer workflow during roadmap `0.2`.

After extraction, the same developer entry point belongs to `observable-distribution` and consumes
released component images by default, with explicit local-component overrides for a component under
development. The frontend is currently served from an nginx container built from
`apps/frontend/Dockerfile`.

**Quick start**

```bash
make dev                       # start Docker Compose stack, services, migrations, and frontend
```

For advanced control, individual steps are available:
- `bash scripts/migrate.sh` — explicitly run ClickHouse/Postgres setup and migrations.
- `bash scripts/start-services.sh` — explicitly start Rust services.

For full detail on the frontend local development workflow, directory layout, environment
variables, Vite proxy config, mock strategy, production build, nginx hosting, and Playwright
E2E setup see `spec/15-frontend-local-dev.md`.

**Dependency stack**

| Service    | Image                        | Ports      | Purpose                      |
|------------|------------------------------|------------|------------------------------|
| clickhouse | clickhouse/clickhouse-server | 8123, 9000 | Telemetry store              |
| iggy       | apache/iggy                  | 8090, 3000 | Durable queue / stream       |
| postgres   | postgres:16                  | 5432       | Control plane metadata store |
| openfga    | openfga/openfga              | 8080       | Fine-grained auth store      |

**Application services**

Currently the Rust service containers are built from the repo-root `Dockerfile`. ADR-035 replaces
this with one image per target component before repository extraction. The frontend container is
built from `apps/frontend/Dockerfile` and serves static Vite assets through nginx.

| Service          | Host port | Internal dependencies                    |
|------------------|-----------|------------------------------------------|
| ingest-gateway   | 4317, 4318, 4321 | auth-service, iggy                       |
| auth-service     | 4319      | postgres                                 |
| storage-writer   | 4320      | clickhouse                               |
| stream-processor | none      | iggy, storage-writer                     |
| alert-evaluator  | 4322      | postgres, clickhouse, auth-service       |
| query-api        | 8090      | clickhouse, postgres, auth-service, admin-service, alert-evaluator |
| frontend         | 5173      | query-api, auth-service, admin-service, alert-evaluator |

**Configuration**

- Copy `.env.local.example` (committed) to `.env.local` (gitignored) at the repo root.
- Each Rust service reads config from environment variables supplied by `docker-compose.yml`. `.env.local` supplies local defaults for dependency credentials and host-facing ports.
- No production secrets are required for local development.

**Schema migrations**

- In local mode, migrations run automatically via `docker-compose.yml` setup containers when the stack starts.
- For manual execution, run `bash scripts/migrate.sh` after starting the Compose dependency stack.
- In CI and production, migrations are explicit pipeline steps and do not run automatically on service startup.

**Rules**

- `docker compose up` must start cleanly from scratch with no manual seed steps. Setup and migrations are automated via `clickhouse-setup`, `postgres-setup`, and `iggy-setup` containers.
- Do not bake credentials into `docker-compose.yml`; read all values from environment variables or `.env.local`.
- Local ports must not conflict across services: ClickHouse 8123/9000, Apache Iggy 8090/3000 (host-mapped 8091/13000), Postgres 5432, OpenFGA 8080, ingest-gateway 4317 (gRPC), 4318 (HTTP/OTLP), 4321 (Platform API), auth-service 4319, storage-writer 4320, alert-evaluator 4322, query-api 8090, frontend 5173.
- `make dev` must be documented in the repo root README as the single starting point for new contributors.

### 19.7 Helm Chart Layout and Rollback

**Helm** (v3) is the chosen deployment tool (ADR-020). The chart currently lives under `charts/`
in the monorepo. Under ADR-035 it moves to `observable-distribution` and pins independently
versioned component images:

```
charts/
  observable-common/    # Library chart — shared Deployment, Service, and label templates
  observable/           # Application chart — full Observable distribution
```

**Common library chart (`observable-common`):**  
Provides three named Go templates: `observable-common.deployment`, `observable-common.service`,
and label/selector helpers. The library chart is a Helm `type: library` dependency of the
application chart. Adding a new service requires one new template file in `charts/observable/templates/`
that calls the common templates; no scaffolding code is duplicated.

**Application chart (`observable`):**  
Declares `observable-common` as a local file dependency. One template file per component.
Distribution values pin each component's image repository and version independently while retaining
shared environment-variable conventions where they remain part of a public operational contract.

When the shared Gateway API listener is enabled, the browser-facing origin is shared between
the frontend and Zitadel. The frontend serves `/`, while Zitadel owns the OIDC and login
paths (`/oauth`, `/oidc`, `/.well-known`, and `/ui`) on the same origin so authorization
redirects do not loop through the SPA.

**Install sequence:**

```bash
# 1. Create migration ConfigMaps from the repo-root migration SQL files
kubectl create configmap observable-migrations-postgres \
  --from-file=migrations/postgres/ --namespace observable
kubectl create configmap observable-migrations-clickhouse \
  --from-file=migrations/clickhouse/ --namespace observable

# 2. Resolve chart dependencies
helm dependency update charts/observable

# 3. Install
helm install observable charts/observable --namespace observable --wait
```

**Rollback path:**

Schema migrations are forward-only (ADR-013). Rolling back a bad application release is safe
when the deployed image version is backward-compatible with the current schema. Any migration
that would break a previous service version is a release blocker.

```bash
# List revisions
helm history observable --namespace observable

# Roll back to a specific revision (does not re-run migration Jobs)
helm rollback observable <revision> --namespace observable --wait
```

Runtime rollback constraints:
- `helm rollback` redeploys the previous Deployment specs; it does **not** re-execute hook Jobs.
- Migrations already applied remain in place. This is intentional: schema backward compatibility
  is a release gate, not a rollback responsibility.
- If a migration must be reversed, write a compensating migration file (ADR-013).

**Local Kubernetes testing (kind):**

```bash
# Lint charts (fast, no cluster needed)
bash scripts/helm-lint.sh

# Full cluster test: create cluster, deploy, smoke check, rollback, teardown
bash scripts/kind-test.sh

# Keep cluster alive for debugging
bash scripts/kind-test.sh --keep-cluster
```

`scripts/kind-test.sh` deploys the same images and env var names as `docker-compose.yml` into
a kind cluster, exercising the complete ingest-to-query path and verifying `helm rollback`
reverts the application tier.

### 19.8 Canary Promotion Pattern

The canary pattern deploys a second instance of one service (`ingest-gateway-canary`) running
a candidate image tag alongside the stable release. The stable Kubernetes Service does not
select canary pods — they are isolated behind a dedicated `ingest-gateway-canary` Service and
are never reached by production traffic.

**Motivation:** provides an automated analysis gate between a CI-built artifact and a full
stable promotion, satisfying the deployment sequence in §19.3 (steps 4–6) without requiring
Argo Rollouts at this stage of the project.

**Canary lifecycle:**

```
helm upgrade (canary.enabled=true) → analysis gates → promote or revert
```

1. The canary Deployment is created alongside stable when `services.ingestGateway.canary.enabled=true`
   and `services.ingestGateway.canary.tag=<new-tag>` are set via `helm upgrade --reuse-values`.
2. `scripts/canary-promote.sh` runs three gates against the canary Service:
   - **Gate 1 (health):** `GET /health` must return HTTP 200 with body containing `ok`.
   - **Gate 2 (smoke ingest):** `POST /v1/traces` must return HTTP 200.
   - **Gate 3 (error rate):** zero HTTP 5xx responses in canary pod logs after the soak period.
3. **Promote (all gates pass):** the stable ingest-gateway is upgraded to the new tag
   (`services.ingestGateway.image.tag`) and the canary Deployment and Service are removed in the
   same `helm upgrade` call. Other components keep their pinned tags.
4. **Revert (any gate fails):** canary is removed via `helm upgrade --set canary.enabled=false`.
   The stable release is untouched. The script exits with status 1.

**Usage:**

```bash
# Run canary analysis against a new image tag (soak 60 s before gate 3)
bash scripts/canary-promote.sh --tag sha-abc1234 --soak-seconds 60

# Additional options
bash scripts/canary-promote.sh --tag sha-abc1234 \
  --namespace observable \
  --release  observable \
  --soak-seconds 60 \
  --dev-key  dev-api-key-0000
```

**Rollback contract:**

| Event | Effect on stable | Effect on schema |
|-------|-----------------|-----------------|
| Gate failure | Unchanged | Unchanged |
| Manual abort (`Ctrl-C`) | Unchanged | Unchanged |
| Successful promotion | Upgraded to new tag | Migration Jobs are not re-run; schema is forward-only (ADR-013) |

The canary Deployment never shares the stable `ingest-gateway` Service selector, so no
production tenant traffic is diverted to the canary pod at any point.

**Relationship to Argo Rollouts:**

`scripts/canary-promote.sh` is a Helm-native skeleton that satisfies the Phase 2 requirement.
Production deployments will use Argo Rollouts for traffic-weighted canary and automated
analysis (spec §19.3), replacing this script when that tooling is provisioned.

---

## 20. Tooling and Framework Recommendations

**Backend**
- Rust
- tonic / gRPC
- protobuf
- Arrow
- DataFusion only when federation/custom execution is justified by a benchmark (ADR-005)
- Apache Iggy class broker
- ClickHouse for logs, traces, and metrics by default; VictoriaMetrics/VictoriaLogs benchmark candidates only (ADR-045)
- object storage
- OTel Collector distribution
- Tenant/purpose-aware authorization as a capability; OpenFGA is conditional on demonstrated ReBAC needs (ADR-008)

**Frontend**
- React 19
- TypeScript
- Vite 8
- TanStack Query
- typed routing
- charting abstraction layer
- Playwright for E2E

**Platform**
- Kubernetes
- Argo CD + Argo Rollouts
- OpenTelemetry everywhere
- OpenTelemetry-native self-observability pipeline
- Prometheus-compatible scraping only as an OpenTelemetry Collector input for components without native OTLP
- cert-manager
- External Secrets or equivalent
- policy engine
- service mesh only if justified

**DevEx**
- monorepo tooling
- codegen for clients
- protobuf/OpenAPI linting
- ADR docs
- dashboard/alert-as-code packages

---

## 21. Build-vs-Buy Boundaries

**Build:**
- ingest orchestration
- correlation engine
- observability UX
- unified query facade
- tenant model
- topology and SLO domain

**Buy or adopt OSS:**
- auth provider
- billing
- object storage
- CI/CD control
- notification connectors
- feature flags if needed
- incident workflow if not core differentiator

**Anti-pattern:** building commodity IAM before observability value exists.
