-- ============================================================================
-- Migration 096: Declared service-to-service dependencies (observable-catalog,
-- map-dependencies-and-impact, OBS-10-01/02/07/09)
--
-- Confirms an edge observed in live telemetry topology (query-api, from ClickHouse
-- span caller/callee pairs) as a declared dependency between two catalog services.
-- Only confirmed edges are stored here; an edge that is observed but never confirmed
-- is not persisted anywhere -- it is recomputed from the topology lookback window on
-- each read and so "expires" on its own once traffic between the two services stops,
-- with no separate cleanup needed (OBS-10-09 negative: unconfirmed, not omitted, while
-- still observed; simply absent once it is not).
--
-- Either side's owner may confirm: the service that depends (dependent_service_id) or
-- the service depended upon (depends_on_service_id). Deleting a service cascades its
-- confirmed dependencies in both directions. Grants come from the default privileges
-- set in migration 046.
-- ============================================================================

CREATE TABLE IF NOT EXISTS catalog.service_dependencies (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            UUID NOT NULL,
    dependent_service_id UUID NOT NULL REFERENCES catalog.services(id) ON DELETE CASCADE,
    depends_on_service_id UUID NOT NULL REFERENCES catalog.services(id) ON DELETE CASCADE,
    confirmed_by         UUID NOT NULL,
    confirmed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (dependent_service_id <> depends_on_service_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS catalog_service_dependencies_uq ON catalog.service_dependencies
    (tenant_id, dependent_service_id, depends_on_service_id);
CREATE INDEX IF NOT EXISTS catalog_service_dependencies_depends_on_idx ON catalog.service_dependencies
    (tenant_id, depends_on_service_id);
