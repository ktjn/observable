-- ============================================================================
-- Migration 098: Assist Discovery Checkpoints (observable-query)
--
-- W6b D1/D2 of docs/w6a-investigation-contract.md section 6: the discovery
-- worker's reconciliation leg polls observable-alerting's
-- GET /internal/incidents?tenant_id=&since= per tenant and needs a durable
-- per-tenant watermark to resume after a restart without re-scanning from
-- the beginning or missing a gap. One row per tenant; advanced only after
-- that tenant's batch is fully processed (services/query-api/src/assist/discovery.rs).
-- ============================================================================

-- last_seen_at defaults to the Unix epoch, not Postgres '-infinity': chrono's DateTime<Utc>
-- (sqlx's decode target in services/query-api/src/assist/discovery.rs) cannot represent
-- -infinity and errors decoding it.
CREATE TABLE IF NOT EXISTS assist.discovery_checkpoints (
    tenant_id  UUID PRIMARY KEY,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT 'epoch',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON assist.discovery_checkpoints TO observable_assist_role;
