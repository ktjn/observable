# ADR-010: Deployment Model (k8s-first)

**Date:** 2026-04-15  
**Status:** Accepted  
**Authors:** Gemini CLI  
**Deciders:** Project Stakeholders  
**Review date:** 2026-04-15  

## Context

The platform is composed of multiple distributed services (ingest gateways, processors, query engines, storage clusters). We need a unified and robust orchestration system that handles scaling, service discovery, high availability, and configuration management.

## Decision

The platform will use a **Kubernetes-first deployment model**.
- All services will be packaged as containers.
- **Helm v3** is the chosen configuration and deployment management tool (Kustomize deferred — see ADR-020).
- We will target standard Kubernetes environments (e.g., EKS, GKE, AKS, and bare-metal distributions like RKE2).
- Operators (e.g., ClickHouse Operator, Apache Iggy StatefulSet/Operator per ADR-050) will be used to manage complex stateful components in production; **kind** is used for local Kubernetes integration testing (see ADR-020).
- Docker Compose remains the canonical local development environment; Helm targets CI/staging/production environments.

## Demo Distribution Exception (2026-12-06)

An additive single-container OCI image (`Dockerfile.demo`) is permitted exclusively for local evaluation and demonstration runs (`spec/single-container-demo.md`):
- Production Kubernetes/Helm deployments and the Docker Compose development stack remain unchanged.
- No service or domain boundaries are collapsed; existing binaries run as separate processes under a container supervisor on loopback ports.
- Loopback host binding (`127.0.0.1`), generated per-volume credentials, and synthetic demo data are mandatory; this topology must never be used for production workloads, HA, or external exposure.
- Amended by [ADR-051](ADR-051-raspberry-pi-single-host-profile.md) (proposed): the `pi` profile of the same image may hold one person's own non-sensitive home telemetry on a single arm64 host, still loopback-only and never production or HA.

## Consequences

**Easier:** 
- Standardized scaling and high availability.
- Portability across cloud providers and on-premise.
- Large ecosystem of tools for observability, security, and GitOps.
- Consistent development and production environments.

**Harder:** 
- Managing Kubernetes clusters adds overhead.
- Complexity in networking and storage configuration (especially for stateful workloads).
- Browser-facing services may still share a single public origin behind a Gateway API
  listener, with path-based routing splitting the SPA from Zitadel's OIDC paths.

**Constrained:** 
- Non-containerized deployments are not natively supported and will require custom engineering if needed.

## Alternatives Considered

### Option A: Serverless/FaaS Only
Rejected due to high cost and unpredictable performance for steady-state high-volume ingestion and complex query workloads.

### Option B: Bare-Metal/VMs with Custom Orchestration
Rejected because Kubernetes provides a standard and more flexible orchestration layer with less custom-built maintenance.

## Related

- `spec/10-process.md` (ADR list)
- `spec/12-deployment.md` (Deployment Strategy)
- `spec/13-risks-roadmap.md` (Final Recommendation)
- `ADR-020`: Helm Chart Strategy (library + umbrella chart, kind for testing)
