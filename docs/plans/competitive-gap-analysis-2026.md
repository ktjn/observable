# Competitive gap analysis: Observable vs Datadog / New Relic / Dynatrace (2026)

> Compares current Observable scope (`spec/business/capabilities.yaml`, `ROADMAP.md`, ADRs) against
> publicly documented Datadog, New Relic and Dynatrace capabilities as of late 2026. Evidence: this
> repo's spec/ADRs (primary) plus public vendor-comparison sources (secondary, listed at the end).

## 1. Current Observable scope

**Built or in-progress (2.0 line, P0/P1):**
- Service catalog, ownership, criticality (`manage-service-catalog`)
- Five-state health/evidence trust (`assess-service-health`)
- Customer experience / RUM ingestion (`assess-customer-experience`, ADR-018)
- SLO/SLI objectives (`manage-reliability-objectives`)
- Incident management + investigation (`manage-incidents`, `support-investigation`, `investigate-incidents-ui`)
- Dependency/impact mapping, change tracking, business process/transaction tracing (`map-dependencies-and-impact`, `track-changes`, `track-business-processes`, `trace-transactions`)
- Access governance, audit/compliance, cost reporting (`govern-data-access`, `audit-and-compliance`, `report-observability-cost`)
- Operational context exchange, operational guidance (`exchange-operational-context`, `manage-operational-guidance`)
- NL query layer (ADR-021, ADR-034, ADR-043 client-side WebLLM), own visualization contracts (ADR-016)

**Specified but not started (2.x, P1/P2 — explicit non-goal for 2.0.0):**
- `manage-providers` — third-party dependency risk, not SaaS integration marketplace
- `manage-on-call` — schedules, escalation, responder overload
- `assist-operations` — AI/autonomous remediation (ADR-014: "ship AI late", gated behind Phase 0–4 stability)
- `observe-ai-services` — LLM/agent observability
- Synthetic monitoring (areas 38–39 scope, not yet a named capability)

**Explicit non-goals (ROADMAP.md, ADR-015):**
- Replacing SIEM
- Financial transaction processing
- Automated remediation internals
- Build-vs-buy: notification/paging delivery and similar supporting services are bought/integrated, not built

## 2. Gap matrix

| Area | Datadog | New Relic | Dynatrace | Observable |
|---|---|---|---|---|
| APM / distributed tracing | Yes | Yes | Yes (OneAgent auto-discovery) | Yes (OTel-based) |
| Logs/metrics/traces unified store | Yes | Yes (NRDB/NRQL) | Yes (Grail) | Yes (ClickHouse) |
| RUM (browser/mobile) | Yes | Yes | Yes | Yes (ADR-018) |
| Synthetic monitoring | Yes | Yes (NRQL-integrated) | Yes (40+ global locations) | **Not started** |
| Service catalog / topology | Yes | Partial | Yes (Smartscape, auto-built) | Yes, but manual/declared vs. auto-discovered |
| SLO management | Yes | Yes | Yes | Yes |
| Incident management | Yes (post Watchdog/Buildkite) | Yes | Partial (integrates PagerDuty/ServiceNow) | Yes |
| On-call scheduling/escalation | Via integration | Native (New Relic On-Call) | Via integration | **Not started** (`manage-on-call`, specified only) |
| AIOps / anomaly detection | Watchdog (broad, shallow) | Applied Intelligence (competent) | Davis AI (causal, mature since 2017) | **Not started**; ADR-014 defers all AI until foundation is stable |
| Agentic AI (autonomous investigation/remediation) | Bits AI | SRE Agent (Preview) | SRE/Developer/Security Agents | **Not started**; `assist-operations` specified only, autonomous-action approval undecided (OBS-38-04/05) |
| LLM/agent observability | Partial | Yes (AI/Agentic Monitoring) | Partial | **Not started** (`observe-ai-services`, specified only) |
| Cloud security (CSPM/CWS/SIEM) | Yes (Cloud SIEM, CSPM) | Partial | Yes | **Explicit non-goal** |
| Provider/third-party dependency risk | Via integrations | Via integrations | Via integrations | `manage-providers` specified, not implemented |
| Cost management | Yes | Usage-based pricing itself | Yes | Yes (`report-observability-cost`, partial runtime evidence) |
| NL query interface | Bits AI chat | NRQL + "New Relic Knowledge" assistant | Davis CoPilot / Assist (NL→DQL) | Yes (NLQ, client-side WebLLM option) — comparable feature, different trust model (self-hosted, no vendor LLM dependency) |
| Self-hosted / data sovereignty | No (SaaS-only) | No (SaaS-only) | No (SaaS-only) | **Differentiator**: self-hosted distribution, Compose/Kubernetes, no proprietary query DSL (ADR-026) |
| Integration marketplace breadth | 900+ integrations | Large | Large | Not a stated goal; ADR-015 buys supporting services selectively |

## 3. Gaps worth closing (ranked by competitive exposure)

1. **Synthetic monitoring** — table-stakes feature present in all three competitors; Observable has no capability entry at all. Biggest pure feature gap.
2. **On-call (`manage-on-call`)** — specified, zero implementation. Competitors treat this as either native (New Relic) or a one-hop integration (Datadog/Dynatrace). Currently a P1/P2 gap with no committed phase.
3. **AIOps / anomaly detection and RCA** — all three competitors lead with this; Observable's `assist-operations` is intentionally deferred (ADR-014) until Phases 0–4 are solid. This is a deliberate sequencing choice, not an oversight — re-evaluate once Phase 1–4 P0 evidence is verified, not before.
4. **LLM/agent observability (`observe-ai-services`)** — New Relic already ships this; growing market expectation as more customers run LLM-backed services. Specified, not started.
5. **Provider/third-party dependency risk (`manage-providers`)** — partially analogous to competitor integration-health features; specified, not started.
6. **Auto-discovered topology** — Dynatrace's Smartscape auto-builds topology via OneAgent; Observable's catalog model is currently closer to declared/OTel-service-mapped than continuously auto-discovered. Not in gap matrix as a named capability — needs a decision on whether auto-discovery is in scope for `manage-service-catalog` or a deliberate differentiator to document.

## 4. Non-gaps (deliberate differentiation, not deficiency)

- Self-hosted deployment, no proprietary query DSL (ADR-026), owned visualization contracts instead of mandatory vendor libraries (ADR-016) — none of the three competitors offer self-hosted/sovereign deployment.
- "Ship AI late" (ADR-014) is a considered position against AI-first competitors, not an accidental gap — correctness/trust in the AI layer depends on the foundational data model (Phases 0–4) being verified first.
- SIEM/financial-transaction scope exclusion (ADR-015, ROADMAP non-goals) keeps the build-vs-buy boundary narrow; competitors' SIEM/CSPM breadth is a deliberate scope difference, not something this plan proposes closing.

## 5. Proposed improvement plan

Sequenced to respect existing phase dependencies (`ROADMAP.md`) and ADR-014's "ship AI late" gate. Each item needs its own FEATURE.md impact analysis, spec requirement authoring/approval in `spec/system.yaml`, and ADR if it changes architecture — this plan does not pre-authorize implementation.

**Near-term (fits current 2.x scope, no new ADR needed):**
1. Promote `manage-on-call` from `specified` to an active phase: schedules, escalation, responder-overload detection (postconditions/invariants already defined). Natural fit after Phase 5 (alerting) lands.
2. Promote `manage-providers` similarly: provider incident tracking and regulated-function exposure are already specified; needs an implementation phase assignment.
3. Resolve the area 38–39 open owner decisions blocking `assist-operations` and `observe-ai-services` (ROADMAP.md "Open owner decisions for 2.x"): autonomous-action approval policy, remediation success evidence sufficiency, regulated data classes in operational context. These are prerequisites, not just backlog noise — nothing in areas 38–39 can move to `specified`→`verified` without them.

**New capability (needs spec authoring before implementation):**
4. Synthetic monitoring — no existing capability entry. Needs a new `spec/business/capabilities.yaml` entry, impact analysis (`system-spec spec/system.yaml --impact`), and phase assignment before any code. Closest precedent for scope/shape: `assess-customer-experience` (RUM).

**Gated by ADR-014 (do not start before Phase 1–4 P0 evidence is verified):**
5. AIOps/anomaly detection and causal RCA for `assist-operations` — re-evaluate scope only after the ROADMAP's Phase 0–4 P0 requirements are verified with evidence, per ADR-014's explicit sequencing.

**Decision needed before scoping (not an implementation task):**
6. Whether `manage-service-catalog` should gain continuous auto-discovery (OTel-based, matching current ingestion model) versus staying declaration/mapping-based. Affects ADR-038 (service catalog component) if changed — needs an explicit decision recorded there, not a silent implementation choice.

## Sources (secondary, vendor-comparison, December 2026)

- [Datadog vs. New Relic vs. Dynatrace: Best APM Tool for Enterprise IT (2026)](https://technologymatch.com/blog/datadog-vs-new-relic-vs-dynatrace-best-apm-tool-for-enterprise-it)
- [Datadog AI vs Dynatrace AI vs New Relic AI: Honest Comparison](https://stackscout.co/blog/datadog-ai-vs-dynatrace-ai-vs-new-relic-ai/)
- [New Relic vs Dynatrace: A Complete Comparison for 2026](https://betterstack.com/community/comparisons/new-relic-vs-dynatrace/)
- [Dynatrace vs New Relic 2026: Full Feature and Pricing Comparison](https://middleware.io/blog/dynatrace-vs-newrelic/)
