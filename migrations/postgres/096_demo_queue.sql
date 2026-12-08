-- ============================================================================
-- Migration 096: zero-flag PostgreSQL demo queue schema (ADR-050 Stage 2A)
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS queue;

DO $$
BEGIN
    BEGIN
        CREATE ROLE observable_queue_role NOLOGIN;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
        NULL;
    END;
END $$;

CREATE TABLE IF NOT EXISTS queue.topics (
    name                        TEXT        PRIMARY KEY,
    partitions_count            INTEGER     NOT NULL DEFAULT 1 CHECK (partitions_count >= 1),
    durability                  TEXT        NOT NULL DEFAULT 'persisted' CHECK (durability IN ('persisted', 'replicated')),
    consumer_offset_durability  TEXT        NOT NULL DEFAULT 'persisted' CHECK (consumer_offset_durability IN ('persisted', 'replicated')),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS queue.messages (
    id            BIGSERIAL   PRIMARY KEY,
    topic         TEXT        NOT NULL,
    partition_id  INTEGER     NOT NULL DEFAULT 0 CHECK (partition_id >= 0),
    partition_key TEXT        NOT NULL DEFAULT '',
    payload       BYTEA       NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_queue_messages_topic_part_id
    ON queue.messages (topic, partition_id, id);

CREATE INDEX IF NOT EXISTS idx_queue_messages_topic_id
    ON queue.messages (topic, id);

CREATE TABLE IF NOT EXISTS queue.consumer_offsets (
    group_id          TEXT        NOT NULL,
    topic             TEXT        NOT NULL,
    partition_id      INTEGER     NOT NULL DEFAULT 0,
    committed_offset  BIGINT      NOT NULL,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, topic, partition_id)
);

GRANT USAGE ON SCHEMA queue TO observable_queue_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue.topics TO observable_queue_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue.messages TO observable_queue_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON queue.consumer_offsets TO observable_queue_role;
GRANT USAGE, SELECT ON SEQUENCE queue.messages_id_seq TO observable_queue_role;
