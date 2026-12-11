-- ============================================================================
-- Migration 097: Assist Schema, Role and Login User (observable-query)
--
-- W6a of docs/plans/wire-unrouted-capabilities.md, contract in
-- docs/w6a-investigation-contract.md. observable-query provides
-- assist-operations and owns its first Postgres data:
--   - `observable_assist_role` (NOLOGIN) -> assist schema only
--   - `observable_assist`      (LOGIN, member of the role)
-- No other component role is granted access to `assist`.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS assist;

DO $$
BEGIN
    BEGIN
        EXECUTE 'CREATE ROLE observable_assist_role NOLOGIN';
    EXCEPTION
        WHEN duplicate_object OR unique_violation THEN
            NULL;
    END;

    BEGIN
        EXECUTE 'CREATE USER observable_assist WITH PASSWORD ''observable_assist'' IN ROLE observable_assist_role';
    EXCEPTION
        WHEN duplicate_object OR unique_violation THEN
            EXECUTE 'GRANT observable_assist_role TO observable_assist';
    END;
END $$;

REVOKE ALL ON SCHEMA assist FROM PUBLIC;
GRANT USAGE ON SCHEMA assist TO observable_assist_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA assist
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO observable_assist_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA assist
    GRANT USAGE, SELECT ON SEQUENCES TO observable_assist_role;

ALTER ROLE observable_assist SET search_path = assist, public;

-- Versioned tenant policy gating automatic evidence gathering (docs/w6a-investigation-contract.md
-- section 4.3). Append-only: a change inserts a new revision rather than updating an existing one,
-- so an investigation already bound to a revision keeps the limits it was created under.
CREATE TABLE IF NOT EXISTS assist.investigation_policies (
    policy_id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL,
    revision              INTEGER NOT NULL CHECK (revision > 0),
    eligible_incident_rule JSONB NOT NULL,
    authorized_scope      JSONB NOT NULL DEFAULT '{}'::jsonb,
    elapsed_limit_seconds INTEGER NOT NULL CHECK (elapsed_limit_seconds > 0),
    cost_limit_units      INTEGER NOT NULL CHECK (cost_limit_units > 0),
    retry_limit           INTEGER NOT NULL CHECK (retry_limit > 0),
    created_by            UUID NOT NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, revision)
);
CREATE INDEX IF NOT EXISTS investigation_policies_tenant_latest_idx
    ON assist.investigation_policies (tenant_id, revision DESC);

-- Investigation lifecycle (section 4.1). investigation_id is deterministic
-- (uuid v5 of tenant_id:primary_incident_id, see services/query-api/src/assist/investigations.rs),
-- so concurrent creation for the same incident collides on the primary key instead of racing.
CREATE TABLE IF NOT EXISTS assist.investigations (
    investigation_id    UUID PRIMARY KEY,
    tenant_id            UUID NOT NULL,
    primary_incident_id  UUID NOT NULL,
    state                TEXT NOT NULL DEFAULT 'open'
                         CHECK (state IN ('open', 'paused', 'cancelled', 'resolved', 'budget_exhausted')),
    scope_service_id     UUID NOT NULL,
    policy_id            UUID NOT NULL REFERENCES assist.investigation_policies (policy_id),
    owner_principal_id   UUID,
    cost_used            INTEGER NOT NULL DEFAULT 0,
    elapsed_used_seconds INTEGER NOT NULL DEFAULT 0,
    retries_used         INTEGER NOT NULL DEFAULT 0,
    policy_missing       BOOLEAN NOT NULL DEFAULT false,
    opened_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at            TIMESTAMPTZ,
    UNIQUE (tenant_id, primary_incident_id)
);
CREATE INDEX IF NOT EXISTS investigations_tenant_state_idx
    ON assist.investigations (tenant_id, state);

-- Every incident event that fed an investigation (section 4.1). Dedup key: a replayed event_ref
-- for the same incident inserts nothing new (ON CONFLICT DO NOTHING in the application code).
CREATE TABLE IF NOT EXISTS assist.investigation_triggers (
    trigger_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES assist.investigations (investigation_id) ON DELETE CASCADE,
    tenant_id        UUID NOT NULL,
    incident_id      UUID NOT NULL,
    event_ref         TEXT NOT NULL CHECK (length(event_ref) > 0),
    received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, incident_id, event_ref)
);
CREATE INDEX IF NOT EXISTS investigation_triggers_investigation_idx
    ON assist.investigation_triggers (investigation_id);

-- Competing explanations (section 4.2). status moves unconfirmed -> confirmed only when every
-- contradicting citation is itself superseded; -> rejected only by human adjudication (W6b).
CREATE TABLE IF NOT EXISTS assist.hypotheses (
    hypothesis_id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES assist.investigations (investigation_id) ON DELETE CASCADE,
    tenant_id        UUID NOT NULL,
    explanation      TEXT NOT NULL CHECK (length(explanation) > 0),
    confidence       REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    status           TEXT NOT NULL DEFAULT 'unconfirmed'
                     CHECK (status IN ('unconfirmed', 'confirmed', 'rejected')),
    missing_observations JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hypotheses_investigation_idx ON assist.hypotheses (investigation_id);

-- Evidence citations for a hypothesis (section 4.2), each a span/log/metric/deployment-marker
-- reference plus the significance score used to rank hypotheses (OBS-18-02), reusing
-- services/query-api/src/investigation.rs's existing baseline comparator.
CREATE TABLE IF NOT EXISTS assist.evidence_refs (
    evidence_ref_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    hypothesis_id   UUID NOT NULL REFERENCES assist.hypotheses (hypothesis_id) ON DELETE CASCADE,
    tenant_id       UUID NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('span', 'log', 'metric', 'deployment_marker')),
    polarity        TEXT NOT NULL CHECK (polarity IN ('supporting', 'contradicting')),
    source_query    TEXT NOT NULL,
    significance    REAL,
    observed_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS evidence_refs_hypothesis_idx ON assist.evidence_refs (hypothesis_id);

-- Append-only audit trail (section 4.5): creation, triggers, transitions, evidence reads
-- attempted/succeeded/failed, budget checkpoints. No proposal/approval/dispatch rows until W6b.
CREATE TABLE IF NOT EXISTS assist.audit_entries (
    audit_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    investigation_id UUID NOT NULL REFERENCES assist.investigations (investigation_id) ON DELETE CASCADE,
    tenant_id        UUID NOT NULL,
    kind             TEXT NOT NULL,
    detail           JSONB NOT NULL DEFAULT '{}'::jsonb,
    recorded_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_entries_investigation_idx ON assist.audit_entries (investigation_id, recorded_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA assist TO observable_assist_role;
