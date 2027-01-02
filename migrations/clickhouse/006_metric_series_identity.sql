SYSTEM STOP MERGES observable.metric_series;

CREATE OR REPLACE TABLE observable.metric_series_v6
(
    tenant_id               UUID,
    metric_series_id        UUID,
    metric_name             String,
    description             String DEFAULT '',
    unit                    String DEFAULT '',
    metric_type             String,
    is_monotonic            Nullable(UInt8),
    aggregation_temporality Nullable(String),
    attributes              String DEFAULT '{}',
    resource_attributes     String DEFAULT '{}',
    service_name            String,
    environment             String DEFAULT '',
    created_at              DateTime DEFAULT now()
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY (tenant_id, service_name, metric_name, metric_series_id)
SETTINGS index_granularity = 8192, non_replicated_deduplication_window = 1000;

INSERT INTO observable.metric_series_v6 SELECT * FROM observable.metric_series;

EXCHANGE TABLES observable.metric_series AND observable.metric_series_v6;

DROP TABLE observable.metric_series_v6;
