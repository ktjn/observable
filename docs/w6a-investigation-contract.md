# Operational assistance, investigation and evidence path (W6a, OBS-18-01/02/03/07, OBS-38-01/02/04/08/09/10/11/12/13/14/15/16/17/18/19): specification delta

Status: **approved** by Tommy on 2026-12-11 as recommended (D1 context_budget.max_requires override to 12, D2 stream-plus-reconciliation-poll discovery, D3 reuse the existing `investigation.rs` baseline comparator). Approval scope: this document at this revision (system-spec/FEATURE.md, specification approval gate). Implementation (the `spec/system.yaml` delta and code) is not started. Plan: [wire-unrouted-capabilities](plans/wire-unrouted-capabilities.md), slice W6, sub-slice W6a.

## 1. Request and baseline

- Request: wire the unit-only `assist-operations` requirements into real routes with integration evidence, following the system spec, starting with the smallest-risk sub-slice (investigation lifecycle, hypotheses and bounded evidence reads -- no remediation dispatch).
- Baseline: `services/query-api/src/ops_assistant.rs` holds pure helpers and the six unit tests cited as evidence for OBS-18/38. Nothing is routed or stored. `observable-query` owns no Postgres schema today.
- Capability: `assist-operations`, provider `observable-query` (already declared in `spec/system.yaml`'s `observable-query.provides`, with no capability interface entry yet -- this document is that interface).
- Out of scope for W6a, deferred to **W6b**: proposal submission, approval, execution/dispatch, independent recovery check, and review/adjudication (OBS-18-04/05/06/08/09/10, OBS-38-05/06/07/20..28). Deferred to **W6c**: platform onboarding (OBS-19-07).

## 2. Scope

In scope: creating and deduplicating investigations from qualifying incident events, pausing/resuming/cancelling/taking over an investigation, generating competing hypotheses with supporting/contradicting evidence citations, a plain-language summary that distinguishes a proposed action from a verified cause, access control on every read (restricted evidence never appears, denial indistinguishable from absence), and bounded automatic evidence gathering under a versioned tenant policy (elapsed-time, cost and retry limits).

Out of scope (W6b): anything that dispatches a provider operation, requires human approval, or judges recovery.

Prohibited behaviour, from the negative criteria:
- A replayed event ID creates a second investigation or a duplicate reference.
- A competing explanation is dropped instead of kept unconfirmed when unsupported.
- A cancelled investigation's queued step still dispatches (dispatch itself is W6b, but cancellation must already block any *future* step, including evidence reads, at W6a).
- Evidence gathering continues past a reached time, cost or retry limit.
- A restricted observation appears in a summary, citation or count for an ungranted caller, or for a caller granted a different purpose.
- A denied read differs in status or body from a nonexistent one.

## 3. Decisions (approved 2026-12-11, beyond the top-level 2026-12-11 decisions)

| # | Decision | Approved |
| --- | --- | --- |
| D1 | Incident read permission | `observable-query` declares a new dependency `manage-incidents@^0.1` (alerting). The existing `evaluate-alerts` dependency conveys no incident-read permission (per the wiring plan's own note). `context_budget.max_requires: 11 -> 12` override on `observable-query`, recorded with this reason as model feedback, mirroring D2's precedent for alerting's `max_owns_data` override. `assist-operations` stays entirely in query, one provider per the plan's "provider owns it" rule. |
| D2 | Trigger consumption mechanism | A tenant-scoped worker in query consumes alerting's `alerting.state.v1` best-effort stream for *discovery* (fast path) and independently reconciles against `GET /internal/incidents?tenant_id=&since=` (new internal route on `manage-incidents`, durable checkpoint) to catch anything the stream missed. Matches the "durable checkpoint and reconciles gaps" rule from the wiring plan. |
| D3 | Evidence source for hypotheses, significance scoring | Hypotheses cite ClickHouse spans/logs/metrics (`store-telemetry`, already a query dependency) plus the incident's linked deployment markers (`manage-control-plane`, already a dependency). No new dependency needed for evidence itself, only for the triggering incident read (D1). OBS-18-02 significance ranking reuses `services/query-api/src/investigation.rs`'s existing `BaselineMetricsSource`-driven baseline-vs-degraded comparator (OBS-09-03) rather than a new statistical method. |

## 4. Behaviour

### 4.1 Investigation (OBS-38-01, 08, 09, 10)

`assist_investigation = (investigation_id, tenant_id, state, opened_at, closed_at?, scope_service_id, policy_id, policy_revision)`.

- Created only by the worker, from one or more qualifying incident events (D2), never directly by a user request.
- Eligibility (D2/policy): an incident event qualifies when it matches the tenant's versioned policy's eligibility rule (`policy.eligible_incident_rule`); a nonmatching event creates no investigation.
- Dedup key: `(tenant_id, trigger.incident_id)`. A second qualifying event for an incident already linked to an open or closed investigation adds a new `assist_investigation_trigger` row, never a second investigation. Concurrent delivery of the same event (replay, redelivery after restart) is idempotent on `(tenant_id, trigger.incident_id, trigger.event_ref)`.
- `assist_investigation_trigger = (investigation_id, incident_id, event_ref, received_at)`, unique on `(tenant_id, incident_id, event_ref)`.
- States: `open -> paused -> open`, `open|paused -> cancelled`, `open|paused -> resolved`, `open|paused -> budget_exhausted`. No transition out of `cancelled`, `resolved` or `budget_exhausted`.
- Pause/resume/cancel/takeover are caller actions (`POST /v1/assist/investigations/{id}/pause|resume|cancel|takeover`), authorized the same as a read (4.5). Takeover reassigns `owner_principal_id` without changing state.
- Cancellation takes effect by setting `cancelled_at` in the same transaction that blocks the next step: the worker checks `state = 'open'` immediately before each evidence read and before creating a hypothesis; a cancellation between a step's start and its evidence write is caught by that check, and the step's partial result is retained (not rolled back) but no further step runs.

### 4.2 Hypotheses and evidence (OBS-38-02, 11, 12, 13; OBS-18-01, 02, 03)

`assist_hypothesis = (hypothesis_id, investigation_id, explanation, confidence, status)`, `status in (unconfirmed, confirmed, rejected)`.

`assist_evidence_ref = (evidence_ref_id, hypothesis_id, kind, polarity, source_query, observed_at)`, `kind in (span, log, metric, deployment_marker)`, `polarity in (supporting, contradicting)`.

- At least two competing hypotheses are generated per investigation once evidence exists for more than one explanation (e.g. a deployment and a database signal in the same window); a single-cause investigation keeps one hypothesis.
- A hypothesis moves to `confirmed` only when every contradicting citation is itself superseded by a later supporting one for the same evidence source, or there are none; otherwise it stays `unconfirmed` regardless of supporting-citation count. `rejected` is set only by human adjudication (W6b review), never automatically.
- The summary (`GET /v1/assist/investigations/{id}`) separates `hypotheses` (verified-or-not causes, each with its citations) from `suggested_actions` (the W6b proposal list, empty in W6a since nothing proposes yet) -- OBS-18-03's "distinct labels" requirement is satisfied by these being different response fields, never merged into one list.
- OBS-18-02 (anomaly prominence): citations carry a `significance` field (z-score or deviation-from-baseline bucket, computed from the same ClickHouse query that produced the citation); the summary orders hypotheses by their most significant citation, not by recency.
- Missing observation: a hypothesis that depends on a signal the tenant doesn't emit (e.g. no deployment markers in the window) carries `missing_observations: [...]`, surfaced in the summary, never silently omitted or treated as negative evidence.

### 4.3 Policy and bounds (OBS-38-04, 17, 19)

`assist_investigation_policy = (policy_id, tenant_id, revision, eligible_incident_rule, authorized_scope, elapsed_limit_seconds, cost_limit_units, retry_limit, created_by, created_at)`, versioned (new revision on change, old revisions retained for investigations already bound to them).

- Placeholder test values for this slice (no production authority, per the 2026-12-11 decision): `elapsed_limit_seconds = 3600`, `cost_limit_units = 20` (unit = provider-call count), `retry_limit = 3`.
- Cost and elapsed time accrue on `assist_investigation` (`cost_used`, `elapsed_used_seconds`, `retries_used`), checked before every evidence-gathering step. Reaching any limit sets state `budget_exhausted` and stops further automatic reads; it does not cancel the investigation (a human can still review what was gathered).
- A missing applicable policy (no revision for the tenant) blocks automatic evidence gathering entirely; the investigation stays `open` with zero hypotheses and a `policy_missing` flag, never silently proceeding unbounded.
- A bounded provider read that fails is retried up to `retry_limit` times with backoff (same pattern as `storage-writer`'s `retry_until_success`, but bounded here since this path must not block indefinitely); after the limit, that read is recorded as failed evidence (visible, not hidden) and does not count toward a further investigation-level retry.

### 4.4 Access control (OBS-18-07; carries OBS-18-09's read-side half)

- Every read (investigation detail, hypothesis, evidence citation, list, aggregate) forwards the caller's credential to `manage-service-catalog` for the investigation's `scope_service_id`, exactly as `GET /v1/review/services` already does. A denial is `404`, identical to a nonexistent investigation.
- A restricted observation (e.g. a span/log the caller has no grant for under `decide-access`) is checked at the evidence layer, not just the investigation layer: before a citation is included in a hypothesis response, its underlying ClickHouse row is re-checked against the caller's grant. A citation whose source is denied is dropped from the response and the hypothesis's `missing_observations` records it as withheld, not absent.
- A background worker (the investigation creator/evidence gatherer) uses its own tenant-scoped service identity with an explicit, approved read set (D1's incident read, `store-telemetry`, `manage-control-plane`); it never inherits an interactive caller's grant, and an interactive caller's authorization conveys no background permission (matches the W6 plan's contract rule 3).

### 4.5 Reads and actions (routes)

| Route | Behaviour |
| --- | --- |
| `GET /v1/assist/investigations?scope_service_id=&state=` | List, scoped per 4.4. |
| `GET /v1/assist/investigations/{id}` | Summary: state, triggers, hypotheses (with citations, significance, missing_observations), budget usage, `suggested_actions: []` (populated in W6b). |
| `POST /v1/assist/investigations` | Rejected `409 worker_only` -- investigations are never created by direct request in W6a (the route exists so the OpenAPI delta is complete for W6b, which may add a manual-open path; until then it 409s). |
| `POST /v1/assist/investigations/{id}/pause` \| `/resume` \| `/cancel` \| `/takeover` | State transitions per 4.1. Invalid transition: `409 invalid_transition`. |
| `GET /v1/assist/audit` | Investigation and step-level audit trail (creation, triggers, transitions, evidence reads attempted/succeeded/failed, budget checkpoints). No proposal/approval/dispatch rows exist until W6b. |

All routes sit behind `validate-credential`; tenant and principal come from the validated credential, never a request field.

## 5. Storage (query schema, migration 097)

| Table | Contents |
| --- | --- |
| `assist.investigations` | 4.1, unique `(tenant_id, trigger_incident_id)` is **not** the constraint (an investigation can have multiple triggers); dedup is on `assist.investigation_triggers` instead. |
| `assist.investigation_triggers` | 4.1, unique `(tenant_id, incident_id, event_ref)`. |
| `assist.hypotheses` | 4.2. |
| `assist.evidence_refs` | 4.2. |
| `assist.investigation_policies` | 4.3, append-only revisions. |
| `assist.audit_entries` | 4.5 audit trail, append-only. |

Every table is schema-qualified and granted to a new `observable_query_role` (query has no Postgres login today -- this migration also creates the role and login), and included in query's tenant purge once query has one (query currently has no purge path; adding one is in scope for this migration since W6 is the first data query owns).

Data models (new, in `spec/system.yaml`): `assist-investigation` (owner `observable-query`, namespace `assist`, `derived_from: [incident-record, span-row, log-row, metric-point, deployment-marker]`, classification `confidential`) and `assist-action-audit` (owner `observable-query`, namespace `assist`, classification `confidential`, covers `investigation_triggers` and `audit_entries`).

## 6. Contract changes outside query

| Component | Change |
| --- | --- |
| observable-alerting | New internal route `GET /internal/incidents?tenant_id=&since=` (internal token, oldest first) for D2's reconciliation pass, added to `manage-incidents`'s operation list. No change to `alerting.state.v1` (best-effort stream, already exists per the wiring plan's description). |
| observable-query | `context_budget.max_requires: 11 -> 12` with D1's reason recorded as model feedback; add `requires: manage-incidents@^0.1`; add `context_budget.max_owns_data` (currently absent/0) to `1` for the new `assist` schema. |

**D1/D2 implementation status (2026-12-19):** done. Two deviations from the table above, both
necessary and within D1/D2's intent:
- A second new alerting route, `GET /internal/incidents/{incident_id}?tenant_id=` (also added to
  `manage-incidents`'s operation list), backs the stream fast-path leg -- the
  `alerting.state.v1` event carries no `affected_services`, so the worker always re-fetches the
  full incident before processing it.
- A new `observable-catalog` internal route, `GET /internal/catalog/service-id?tenant_id=&name=`
  (added to `manage-service-catalog`'s existing operation list, not a new dependency --
  `manage-service-catalog@^0.1` is already a query dependency), resolves an incident's
  `affected_services` telemetry name to the catalog service id that `scope_service_id` requires.
  This was not called out above; D1/D2 covered the incident-read permission but not this
  separate name-to-id resolution gap.

Implementation: `services/query-api/src/assist/discovery.rs`, migration 098
(`assist.discovery_checkpoints`), `services/alert-evaluator/src/internal.rs`,
`services/catalog-service/src/dependencies.rs`. Integration evidence:
`services/query-api/tests/it/assist_discovery_integration.rs`, recorded against
OBS-38-01/08/09/10 in `spec/system.yaml` (`ev-p10-obs-38-*-discovery`).

**`/v1/assist/*` HTTP routes (2026-12-19):** done, per section 4.5's route table.
`services/query-api/src/assist/{reads,routes}.rs`, mounted in `main.rs` via
`Extension<PgPool>`/`AssistAccessConfig` (not `AppState`). Integration evidence:
`services/query-api/tests/it/assist_routes_integration.rs`, recorded against
OBS-18-01/03 and OBS-38-11/12/13/14/15/16. **Not implemented:** section 4.4's second
bullet (the per-citation `decide-access` re-check, OBS-18-07's other half) -- still
needs its own `decide-access` dependency/budget decision on `observable-query`, not yet
scoped or approved.

**`--impact`/`--compat` comparison (2026-12-19):**
`uv run --project models python system-spec/reference-implementation/metamodel.py
spec/system.yaml --impact assist-operations` confirms the affected surface is exactly
`observable-query`/`observable-web` and the expected capability/requirement set (OBS-09,
18, 19, 23, 31, 35, 38, PUSH-*), nothing unexpected.
`--compat git:ccbb1e3f` (the commit before this sub-slice's work started) reports
`[COMPAT-04] Added failure modes: accountability_unassigned, inconsistent_investigation_state,
manual_creation_rejected` for `assist-operations` -- an accurate, expected diff, not a defect.
Because adding failure modes is a breaking interface change under the toolkit's semver rule
(`COMPAT-08`), `assist-operations` is bumped `0.1.0 -> 1.0.0` in
`spec/business/capabilities.yaml`, with all 50 of its evidence records' `subject_revision`
and timestamps refreshed in `spec/system.yaml` after re-running the underlying tests
(`cargo test -p query-api --lib ops_assistant`: 6 passed; the discovery/routes integration
suites: 21 passed). No other evidence content changed.

## 7. Verification specification

Integration tests through the routes and worker, on real PostgreSQL as the new `observable_query` login and real ClickHouse.

| Req | Test (precondition → action → expected; negative) |
| --- | --- |
| 38-01, 08, 09, 10 | Two related, distinct incident events for one qualifying incident → one investigation with two trigger rows, both incident references readable. Negative: replay one event ID concurrently and after a worker restart → still one trigger row, one investigation; an event not matching the eligibility rule creates nothing. |
| 38-11, 12, 13 | Seed deployment and database evidence in one window → two hypotheses, each with its citations; an unresolved contradicting citation keeps its hypothesis `unconfirmed` regardless of supporting count. Negative: a hypothesis depending on an unemitted signal carries `missing_observations`, not a confirmed/rejected status. |
| 38-14, 15, 16 | Pause and resume: evidence scope and gathered citations are byte-identical across the transition. Cancel: queue a step, cancel before it completes, verify no further automatic read runs and the partial result survives. Takeover by an authorized responder changes `owner_principal_id`; an unauthorized caller's attempt leaves state unchanged (403). |
| 38-04, 17 | Exhaust `cost_limit_units` → state `budget_exhausted`, stop reason recorded. Separately exhaust `elapsed_limit_seconds`. Negative: a step submitted after either limit makes zero provider calls. |
| 38-19 | A bounded ClickHouse read fails `retry_limit` times → recorded as failed evidence, exactly `retry_limit` attempts. Negative: restart the worker and verify no further retries beyond the limit for that same evidence item. |
| 18-01, 02, 03 | Request a summary as a responder → plain-language text with citations resolving to the seeded observations. Seed one material anomaly and one negligible variation in the same window → the material one has higher `significance` and sorts first. A hypothesis and `suggested_actions: []` are distinct response fields. |
| 18-07 | Seed a restricted observation. As an ungranted caller and as a caller granted a different purpose, read the investigation summary → neither the text, citations nor counts contain the restricted observation; it appears in `missing_observations` as withheld. |

## 8. Risks

- D1's budget override (11 → 12) is the second `context_budget` override in the spec (after alerting's D2 `max_owns_data`); if a third capability needs a query dependency, the budget mechanism itself may need revisiting rather than a third one-off override.
- The alerting discovery stream (`alerting.state.v1`) is explicitly best-effort; D2's reconciliation pass bounds staleness but a tenant with very high incident volume and a slow reconciliation interval could see delayed investigation creation. Not measured yet -- flag as an open exercise once W6a lands, similar to the W5c platform exercises.
- Significance scoring (OBS-18-02): `services/query-api/src/investigation.rs` (the `support-investigation` capability, OBS-09-03) already has a `BaselineMetricsSource`-driven baseline-vs-degraded-period comparison with explicit incomplete-evidence disclosure. Reuse that trait and comparison logic for citation `significance` rather than building a second one; this needs no new statistical method, only a dependency from the hypothesis-ranking code onto the existing comparator.
