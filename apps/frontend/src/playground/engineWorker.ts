// Persistent playground query engine worker. Unlike worker.ts (the Phase 0
// spike, which spawns a new worker per call and terminates it), this worker
// stays alive for the page's lifetime: DuckDB-WASM initialization is done
// once (memoized), then reused across queries and resets.
import {
  DuckDbStorageWriter,
  type ProcessedLog,
  type ProcessedMetricPoint,
  type ProcessedMetricSeries,
  type ProcessedSpan,
} from "./duckdbStorageWriter";
import { DuckDbTraceQueryApi } from "./duckdbTraceQueryApi";
import { DuckDbLogQueryApi } from "./duckdbLogQueryApi";
import type { LogFacetValue } from "./duckdbLogQueryApi";
import { DuckDbMetricsQueryApi } from "./duckdbMetricsQueryApi";
import { DuckDbServiceQueryApi } from "./duckdbServiceQueryApi";
import {
  buildLiveTelemetryMicroBatch,
  buildLiveTickNotification,
  PLAYGROUND_LIVE_TICK_INTERVAL_MS,
  PLAYGROUND_RETENTION_MS,
} from "./liveTick";
import type { LiveTickNotification } from "./liveTick";
import { SYSTEM_TENANT_ID, insertSystemLogSql, mapSystemLogRows } from "./selfTelemetry";
import type { SystemLogRow } from "./selfTelemetry";
// Vendored into the build (ADR-047 §5, embeddable delivery) instead of
// fetched from jsDelivr at runtime: a third-party site embedding this
// engine may have a CSP that blocks cross-origin script/wasm fetches
// Observable has no control over. `?url` makes Vite copy these assets
// into the shipped bundle and import the resolved URL, not execute them.
import duckdbWasmMvp from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url";
import duckdbWorkerMvp from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";
import duckdbWasmEh from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import duckdbWorkerEh from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";

// Must match useTenantContext.tsx's DEFAULT_TENANT_ID / playgroundRuntime.ts's
// DEMO_TENANT_ID — the seeded "observable" tenant. Written onto every row
// at insert time and bound on every read query (see DuckDbLogQueryApi),
// even though a local instance has exactly one implicit tenant.
const DEMO_TENANT_ID = "00000000-0000-0000-0000-000000000001";

interface NlqTraceRow {
  trace_id: string;
  root_service: string;
  root_operation: string;
  duration_ms: number;
  status_code: string;
  environment?: string;
  start_time_unix_nano: number | string;
}

interface NlqLogRow {
  tenant_id: string;
  log_id: string;
  timestamp_unix_nano: string;
  observed_timestamp_unix_nano: string;
  severity_number: number;
  severity_text: string;
  body: string;
  trace_id: string;
  span_id: string;
  service_name: string;
  environment: string;
  host_id: string;
  attributes: Record<string, unknown>;
  resource_attributes: Record<string, unknown>;
}

interface TraceHistogramBucket {
  start_ms: number;
  end_ms: number;
  count: number;
}

interface LogHistogramBucket {
  start_ms: number;
  end_ms: number;
  counts: Record<number, number>;
}

interface ServiceSummary {
  service_name: string;
  request_rate: number;
  error_rate: number;
  p95_latency_ms: number;
  /** A legacy SLO burn-rate alert is firing; not a health assessment. */
  slo_breaching: boolean;
  active_alert_count: number;
  latest_deployment: string | null;
}

interface ResponseTimeHistoryBucket {
  start_ms: number;
  end_ms: number;
  p50_ms: number;
  p95_ms: number;
  request_rate: number;
}

interface TopologyEdge {
  caller: string;
  callee: string;
  request_count: number;
  error_rate: number;
  p95_latency_ms: number;
}

interface MetricCatalogEntry {
  tenant_id: string;
  metric_name: string;
  description: string;
  unit: string;
  metric_type: string;
  is_monotonic?: boolean;
  aggregation_temporality?: string;
  service_name: string;
  environment: string;
  series_count: number;
}

interface MetricPoint {
  tenant_id: string;
  metric_series_id: string;
  metric_name: string;
  service_name: string;
  time_unix_nano: number;
  start_time_unix_nano?: number;
  value_double?: number;
}

/** Mirrors `libs/playground-wasm/src/generator.rs::GeneratedSloDefinition`. */
interface GeneratedSloDefinition {
  slo_id: string;
  service_name: string;
  environment: string;
  target: number;
  window_days: number;
  burn_rate_fast_threshold: number;
  burn_rate_slow_threshold: number;
}

interface ChangeEvent {
  change_event_id: string;
  tenant_id: string;
  project_id: string | null;
  event_type: string;
  service_name: string | null;
  environment: string;
  title: string;
  description: string | null;
  occurred_at: string;
  source: string | null;
  created_by: string | null;
  metadata: Record<string, unknown> | null;
}

interface GeneratedChangeEvent {
  change_event_id: string;
  event_type: string;
  service_name: string;
  environment: string;
  title: string;
  description: string;
  occurred_at_unix_nano: string;
  source: string;
}

/**
 * Full frontend Span shape assembled at read time from the playground's
 * narrow local `spans` table (which only persists the columns any wired
 * query actually plans against) plus fixed demo defaults.
 */
interface TraceDetailSpan {
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  tenant_id: string;
  service_name: string;
  service_namespace: string;
  service_version: string;
  operation_name: string;
  span_kind: "INTERNAL" | "SERVER" | "CLIENT" | "PRODUCER" | "CONSUMER";
  start_time_unix_nano: number;
  end_time_unix_nano: number;
  duration_ns: number;
  status_code: "UNSET" | "OK" | "ERROR";
  status_message: string;
  attributes: Record<string, unknown>;
  resource_attributes: Record<string, unknown>;
  environment: string;
  host_id: string;
  workload: string;
  deployment_id: string;
}

type EngineRequest =
  | { type: "nlq-execute-trace-table"; requestId: string; ir: unknown }
  | { type: "trace-detail"; requestId: string; traceId: string }
  | {
      type: "logs-search";
      requestId: string;
      traceId?: string;
      spanId?: string;
      service?: string;
      severity?: number;
      from?: string;
      to?: string;
      limit: number;
      facets?: string[];
    }
  | { type: "logs-context"; requestId: string; logId: string; window: number }
  | {
      type: "logs-tail";
      requestId: string;
      service?: string;
      environment?: string;
      severity?: number;
      sinceUnixNano?: string;
      limit: number;
    }
  | {
      type: "trace-histogram";
      requestId: string;
      fromNs: string;
      toNs: string;
      bucketCount: number;
      service?: string;
    }
  | { type: "nlq-execute-log-table"; requestId: string; ir: unknown }
  | {
      type: "log-histogram";
      requestId: string;
      fromNs: string;
      toNs: string;
      bucketCount: number;
      service?: string;
    }
  | {
      type: "service-summaries";
      requestId: string;
      fromNs: string;
      toNs: string;
      environment?: string;
    }
  | {
      type: "topology";
      requestId: string;
      fromNs: string;
      toNs: string;
      environment?: string;
      service?: string;
    }
  | { type: "service-names"; requestId: string }
  | { type: "metric-catalog"; requestId: string; service?: string }
  | { type: "metric-group-points"; requestId: string; metric: MetricCatalogEntry }
  | {
      type: "change-events";
      requestId: string;
      fromNs: string;
      toNs: string;
      service?: string;
      environment?: string;
      eventType?: string;
      limit: number;
    }
  | {
      type: "response-time-histogram";
      requestId: string;
      fromNs: string;
      toNs: string;
      bucketCount: number;
      serviceName: string;
    }
  | { type: "reset"; requestId: string; seed: number }
  | { type: "system-telemetry-query"; requestId: string; limit?: number };
type EngineResponse =
  | { type: "nlq-result"; requestId: string; rows: NlqTraceRow[]; sql: string }
  | { type: "trace-detail-result"; requestId: string; spans: TraceDetailSpan[] }
  | { type: "logs-result"; requestId: string; logs: NlqLogRow[] }
  | { type: "system-telemetry-result"; requestId: string; logs: SystemLogRow[] }
  | {
      type: "logs-search-result";
      requestId: string;
      logs: NlqLogRow[];
      total: number;
      facets: Record<string, LogFacetValue[]>;
    }
  | { type: "histogram-result"; requestId: string; buckets: TraceHistogramBucket[] }
  | { type: "nlq-log-result"; requestId: string; rows: NlqLogRow[]; sql: string }
  | { type: "log-histogram-result"; requestId: string; buckets: LogHistogramBucket[] }
  | { type: "service-summaries-result"; requestId: string; items: ServiceSummary[] }
  | { type: "topology-result"; requestId: string; edges: TopologyEdge[] }
  | { type: "service-names-result"; requestId: string; names: string[] }
  | { type: "metric-catalog-result"; requestId: string; metrics: MetricCatalogEntry[] }
  | { type: "metric-group-points-result"; requestId: string; points: MetricPoint[] }
  | { type: "change-events-result"; requestId: string; items: ChangeEvent[] }
  | { type: "response-time-histogram-result"; requestId: string; buckets: ResponseTimeHistoryBucket[] }
  | { type: "reset-done"; requestId: string }
  | { type: "nlq-error"; requestId: string; message: string }
  | LiveTickNotification;

interface WorkerSelf {
  onmessage: ((event: MessageEvent<EngineRequest>) => void) | null;
  postMessage(message: EngineResponse): void;
}
const workerSelf = self as unknown as WorkerSelf;

interface EngineState {
  generateSpansJson: (seed: number, nowUnixNano: string) => string;
  processGeneratedSpansJson: (json: string, tenantId: string) => string;
  generateLogsJson: (seed: number, nowUnixNano: string) => string;
  processGeneratedLogsJson: (json: string, tenantId: string) => string;
  renderTraceSearchSql: (irJson: string) => string;
  renderTraceHistogramSql: (
    fromNs: string,
    toNs: string,
    bucketCount: number,
    service: string | undefined,
  ) => string;
  renderLogSearchSql: (irJson: string) => string;
  renderLogHistogramSql: (
    fromNs: string,
    toNs: string,
    bucketCount: number,
    service: string | undefined,
  ) => string;
  renderServiceSummarySql: (fromNs: string, toNs: string, environment: string | undefined) => string;
  computeServiceSummaries: (rowsJson: string, durationSecs: number, sloRowsJson: string) => string;
  renderTopologySql: (
    fromNs: string,
    toNs: string,
    environment: string | undefined,
    service: string | undefined,
  ) => string;
  computeTopologyEdges: (rowsJson: string) => string;
  generateMetricsJson: (seed: number, nowUnixNano: string) => string;
  processGeneratedMetricsJson: (json: string, tenantId: string) => string;
  renderMetricCatalogSql: (service: string | undefined) => string;
  renderMetricGroupPointsSql: (
    metricName: string,
    service: string,
    environment: string,
    metricType: string,
    unit: string,
  ) => string;
  generateChangeEventsJson: (seed: number, nowUnixNano: string) => string;
  generateSloDefinitionsJson: (seed: number) => string;
  renderChangeEventsSql: (
    serviceName: string | undefined,
    environment: string | undefined,
    eventType: string | undefined,
    fromNs: string,
    toNs: string,
    limit: number,
  ) => string;
  renderResponseTimeHistogramSql: (
    fromNs: string,
    toNs: string,
    bucketCount: number,
    serviceName: string,
  ) => string;
  conn: { query: (sql: string) => Promise<{ toArray: () => Record<string, unknown>[] }> };
}

let statePromise: Promise<EngineState> | null = null;
let currentSeed = 1;
let seededSeries: ProcessedMetricSeries[] = [];
let liveTickSeq = 0;
let liveTickTimer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

let systemLogCounter = 0;

/** ADR-047 §4: self-instrumentation into the same `logs` table, under `SYSTEM_TENANT_ID`. */
async function emitSystemLog(
  conn: EngineState["conn"],
  severityNumber: number,
  severityText: string,
  body: string,
): Promise<void> {
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  const logId = `sys-${nowNs}-${systemLogCounter++}`;
  await conn.query(insertSystemLogSql({ logId, nowNs, severityNumber, severityText, body }));
}

function insertChangeEventsSql(events: GeneratedChangeEvent[]): string {
  const values = events
    .map(
      (e) =>
        `('${escapeSqlString(e.change_event_id)}', '${escapeSqlString(e.event_type)}', ` +
        `'${escapeSqlString(e.service_name)}', '${escapeSqlString(e.environment)}', ` +
        `'${escapeSqlString(e.title)}', '${escapeSqlString(e.description)}', ` +
        `${e.occurred_at_unix_nano}, '${escapeSqlString(e.source)}')`,
    )
    .join(", ");
  return `INSERT INTO change_events VALUES ${values}`;
}

function insertSloDefinitionsSql(defs: GeneratedSloDefinition[]): string {
  const values = defs
    .map(
      (d) =>
        `('${escapeSqlString(d.slo_id)}', '${escapeSqlString(d.service_name)}', ` +
        `'${escapeSqlString(d.environment)}', ${d.target}, ${d.window_days}, ` +
        `${d.burn_rate_fast_threshold}, ${d.burn_rate_slow_threshold})`,
    )
    .join(", ");
  return `INSERT INTO slo_definitions VALUES ${values}`;
}

async function seedSloDefinitionsIfEmpty(state: EngineState, seed: number): Promise<void> {
  const existingCount = Number(
    (await state.conn.query("SELECT count(*) AS n FROM slo_definitions")).toArray()[0]?.n ?? 0,
  );
  if (existingCount > 0) return;
  const defs: GeneratedSloDefinition[] = JSON.parse(state.generateSloDefinitionsJson(seed));
  if (defs.length > 0) {
    await state.conn.query(insertSloDefinitionsSql(defs));
  }
}

/** Restores `seededSeries` (needed by live-tick modulation) from an OPFS-persisted database. */
async function loadExistingMetricSeries(conn: EngineState["conn"]): Promise<ProcessedMetricSeries[]> {
  const rows = (await conn.query("SELECT * FROM metric_series")).toArray();
  return rows.map((row) => ({
    tenant_id: String(row.tenant_id),
    metric_series_id: String(row.metric_series_id),
    metric_name: String(row.metric_name),
    description: String(row.description),
    unit: String(row.unit),
    metric_type: String(row.metric_type),
    is_monotonic: Boolean(row.is_monotonic),
    aggregation_temporality: String(row.aggregation_temporality),
    service_name: String(row.service_name),
    environment: String(row.environment),
  }));
}

async function seedData(state: EngineState, seed: number): Promise<void> {
  // Same nowUnixNano for both calls: generate_logs derives its records from
  // generate_spans internally (see generator.rs), so spans and their
  // correlated logs must share one "now" reference to stay start-time
  // consistent.
  const nowUnixNano = String(BigInt(Date.now()) * 1_000_000n);
  const spansJson = state.generateSpansJson(seed, nowUnixNano);
  const processedSpansJson = state.processGeneratedSpansJson(spansJson, DEMO_TENANT_ID);
  const spans: ProcessedSpan[] = JSON.parse(processedSpansJson);
  const logsJson = state.generateLogsJson(seed, nowUnixNano);
  const processedLogsJson = state.processGeneratedLogsJson(logsJson, DEMO_TENANT_ID);
  const logs: ProcessedLog[] = JSON.parse(processedLogsJson);

  const metricsJson = state.generateMetricsJson(seed, nowUnixNano);
  const processedMetricsJson = state.processGeneratedMetricsJson(metricsJson, DEMO_TENANT_ID);
  const [series, points]: [ProcessedMetricSeries[], ProcessedMetricPoint[]] =
    JSON.parse(processedMetricsJson);
  seededSeries = series;
  const storageWriter = new DuckDbStorageWriter(state.conn);
  await storageWriter.write({ spans, logs, series, points });

  const changeEventsJson = state.generateChangeEventsJson(seed, nowUnixNano);
  const changeEvents: GeneratedChangeEvent[] = JSON.parse(changeEventsJson);
  if (changeEvents.length > 0) {
    await state.conn.query(insertChangeEventsSql(changeEvents));
  }
}

async function appendLiveTick(state: EngineState): Promise<void> {
  if (tickInFlight || seededSeries.length === 0) return;
  tickInFlight = true;
  const tickStartedAt = performance.now();
  try {
    liveTickSeq += 1;
    const nowMs = Date.now();
    const nowUnixNano = String(BigInt(nowMs) * 1_000_000n);
    const tickSeed = (currentSeed + liveTickSeq * 7919) >>> 0;

    const spans: ProcessedSpan[] = JSON.parse(
      state.processGeneratedSpansJson(state.generateSpansJson(tickSeed, nowUnixNano), DEMO_TENANT_ID),
    );
    const logs: ProcessedLog[] = JSON.parse(
      state.processGeneratedLogsJson(state.generateLogsJson(tickSeed, nowUnixNano), DEMO_TENANT_ID),
    );
    const [generatedSeries, generatedPoints]: [ProcessedMetricSeries[], ProcessedMetricPoint[]] = JSON.parse(
      state.processGeneratedMetricsJson(state.generateMetricsJson(tickSeed, nowUnixNano), DEMO_TENANT_ID),
    );

    const batch = buildLiveTelemetryMicroBatch({
      spans,
      logs,
      generatedSeries,
      generatedPoints,
      existingSeries: seededSeries,
      tickSeq: liveTickSeq,
      nowMs,
    });
    const storageWriter = new DuckDbStorageWriter(state.conn);
    await storageWriter.write(batch);

    const cutoffNs = String(BigInt(nowMs - PLAYGROUND_RETENTION_MS) * 1_000_000n);
    await Promise.all([
      state.conn.query(`DELETE FROM spans WHERE start_time_unix_nano < ${cutoffNs}`),
      state.conn.query(`DELETE FROM logs WHERE timestamp_unix_nano < ${cutoffNs}`),
      state.conn.query(`DELETE FROM metric_points WHERE time_unix_nano < ${cutoffNs}`),
    ]);

    // ADR-047 §2: notify the main thread through the same push-protocol
    // fake every other live update goes through, instead of leaving
    // consumers to discover this write only by polling.
    workerSelf.postMessage(buildLiveTickNotification(batch, nowMs));

    const tickDurationMs = performance.now() - tickStartedAt;
    await emitSystemLog(
      state.conn,
      9,
      "INFO",
      `live tick ${liveTickSeq}: wrote ${batch.spans.length} spans, ${batch.logs.length} logs, ` +
        `${batch.points.length} points in ${tickDurationMs.toFixed(1)}ms`,
    );
  } finally {
    tickInFlight = false;
  }
}

async function initEngine(): Promise<EngineState> {
  const initStartedAt = performance.now();
  const wasmGlueUrl = `${import.meta.env.BASE_URL}playground/wasm/playground_wasm.js`;
  const wasmModule = await import(/* @vite-ignore */ wasmGlueUrl);
  await wasmModule.default();

  const duckdb = await import("@duckdb/duckdb-wasm");
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: duckdbWasmMvp, mainWorker: duckdbWorkerMvp },
    eh: { mainModule: duckdbWasmEh, mainWorker: duckdbWorkerEh },
  });
  // Vendored assets resolve to root-relative URLs (Vite's default for
  // same-origin assets); a blob: URL has no origin of its own to resolve
  // those against, so `importScripts` needs an absolute URL made explicit
  // against this worker's own location.
  const mainWorkerUrl = new URL(bundle.mainWorker!, self.location.href).href;
  const dbWorkerUrl = URL.createObjectURL(
    new Blob([`importScripts("${mainWorkerUrl}");`], { type: "text/javascript" }),
  );
  const dbWorker = new Worker(dbWorkerUrl);
  const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
  const db = new duckdb.AsyncDuckDB(logger, dbWorker);
  const mainModuleUrl = new URL(bundle.mainModule, self.location.href).href;
  await db.instantiate(mainModuleUrl, bundle.pthreadWorker);
  URL.revokeObjectURL(dbWorkerUrl);

  // OPFS-backed path (ADR-047 §3): data survives reloads and browser
  // restarts instead of vanishing with the in-memory default. Falls back to
  // in-memory if OPFS is unavailable (e.g. older browsers, private mode).
  let opfsAvailable = true;
  try {
    await db.open({
      path: "opfs://observable-playground.db",
      accessMode: duckdb.DuckDBAccessMode.READ_WRITE,
    });
  } catch (err) {
    opfsAvailable = false;
    console.warn("OPFS-backed DuckDB storage unavailable; falling back to in-memory.", err);
  }

  const conn = await db.connect();
  await conn.query(
    "CREATE TABLE IF NOT EXISTS spans (" +
      "tenant_id VARCHAR, trace_id VARCHAR, span_id VARCHAR, parent_span_id VARCHAR, " +
      "service_name VARCHAR, operation_name VARCHAR, duration_ns BIGINT, " +
      "status_code VARCHAR, environment VARCHAR, start_time_unix_nano BIGINT)",
  );
  await conn.query(
    "CREATE TABLE IF NOT EXISTS logs (" +
      "tenant_id VARCHAR, log_id VARCHAR, timestamp_unix_nano BIGINT, observed_timestamp_unix_nano BIGINT, " +
      "severity_number INTEGER, severity_text VARCHAR, body VARCHAR, " +
      "trace_id VARCHAR, span_id VARCHAR, service_name VARCHAR, " +
      "environment VARCHAR, host_id VARCHAR)",
  );
  await conn.query(
    "CREATE TABLE IF NOT EXISTS metric_series (" +
      "tenant_id VARCHAR, metric_series_id VARCHAR, metric_name VARCHAR, description VARCHAR, unit VARCHAR, " +
      "metric_type VARCHAR, is_monotonic BOOLEAN, aggregation_temporality VARCHAR, " +
      "service_name VARCHAR, environment VARCHAR)",
  );
  await conn.query(
    "CREATE TABLE IF NOT EXISTS metric_points (" +
      "tenant_id VARCHAR, metric_series_id VARCHAR, time_unix_nano BIGINT, start_time_unix_nano BIGINT, value_double DOUBLE)",
  );
  await conn.query(
    "CREATE TABLE IF NOT EXISTS change_events (" +
      "change_event_id VARCHAR, event_type VARCHAR, service_name VARCHAR, environment VARCHAR, " +
      "title VARCHAR, description VARCHAR, occurred_at_unix_nano BIGINT, source VARCHAR)",
  );
  // Burn-rate alert thresholds live on the SLO row itself — see
  // GeneratedSloDefinition's doc comment for why there's no separate
  // alert_rules table locally.
  await conn.query(
    "CREATE TABLE IF NOT EXISTS slo_definitions (" +
      "slo_id VARCHAR, service_name VARCHAR, environment VARCHAR, target DOUBLE, " +
      "window_days INTEGER, burn_rate_fast_threshold DOUBLE, burn_rate_slow_threshold DOUBLE)",
  );

  const state: EngineState = {
    generateSpansJson: wasmModule.generate_spans_json,
    processGeneratedSpansJson: wasmModule.process_generated_spans_json,
    generateLogsJson: wasmModule.generate_logs_json,
    processGeneratedLogsJson: wasmModule.process_generated_logs_json,
    renderTraceSearchSql: wasmModule.render_trace_search_sql,
    renderTraceHistogramSql: wasmModule.render_trace_histogram_sql,
    renderLogSearchSql: wasmModule.render_log_search_sql,
    renderLogHistogramSql: wasmModule.render_log_histogram_sql,
    renderServiceSummarySql: wasmModule.render_service_summary_sql,
    computeServiceSummaries: wasmModule.compute_service_summaries,
    renderTopologySql: wasmModule.render_topology_sql,
    computeTopologyEdges: wasmModule.compute_topology_edges,
    generateMetricsJson: wasmModule.generate_metrics_json,
    processGeneratedMetricsJson: wasmModule.process_generated_metrics_json,
    renderMetricCatalogSql: wasmModule.render_metric_catalog_sql,
    renderMetricGroupPointsSql: wasmModule.render_metric_group_points_sql,
    generateChangeEventsJson: wasmModule.generate_change_events_json,
    generateSloDefinitionsJson: wasmModule.generate_slo_definitions_json,
    renderChangeEventsSql: wasmModule.render_change_events_sql,
    renderResponseTimeHistogramSql: wasmModule.render_response_time_histogram_sql,
    conn,
  };
  const existingSpanCount = Number(
    (await conn.query("SELECT count(*) AS n FROM spans")).toArray()[0]?.n ?? 0,
  );
  if (existingSpanCount === 0) {
    await seedData(state, currentSeed);
  } else {
    seededSeries = await loadExistingMetricSeries(conn);
  }
  // Independent of the spans-table check above: an OPFS-persisted database
  // from before this table existed would otherwise never get SLOs seeded.
  await seedSloDefinitionsIfEmpty(state, currentSeed);
  if (liveTickTimer !== null) clearInterval(liveTickTimer);
  liveTickTimer = setInterval(() => {
    void appendLiveTick(state);
  }, PLAYGROUND_LIVE_TICK_INTERVAL_MS);

  const initDurationMs = performance.now() - initStartedAt;
  await emitSystemLog(
    conn,
    9,
    "INFO",
    `engine initialized in ${initDurationMs.toFixed(1)}ms (opfs_available=${opfsAvailable}, reseeded=${existingSpanCount === 0})`,
  );

  return state;
}

function getEngine(): Promise<EngineState> {
  if (!statePromise) statePromise = initEngine();
  return statePromise;
}

/**
 * Fetches every span of one trace (trace-detail page's waterfall shape)
 * from the playground's local `spans` table and assembles full frontend
 * Span objects at read time. Root spans (empty parent_span_id) are
 * reported as SERVER kind; end times are derived from start + duration.
 */
async function executeTraceDetail(traceId: string): Promise<TraceDetailSpan[]> {
  const { conn } = await getEngine();
  const queryApi = new DuckDbTraceQueryApi(conn);
  const rows = await queryApi.findTrace(traceId);
  return rows.map((row) => {
    const startNs = Number(row.start_time_unix_nano);
    const durationNs = Number(row.duration_ns);
    const parentSpanId = String(row.parent_span_id);
    return {
      span_id: String(row.span_id),
      trace_id: String(row.trace_id),
      parent_span_id: parentSpanId === "" ? undefined : parentSpanId,
      tenant_id: DEMO_TENANT_ID,
      service_name: String(row.service_name),
      service_namespace: "observable-playground",
      service_version: "",
      operation_name: String(row.operation_name),
      span_kind: (parentSpanId === "" ? "SERVER" : "INTERNAL") as TraceDetailSpan["span_kind"],
      start_time_unix_nano: startNs,
      end_time_unix_nano: startNs + durationNs,
      duration_ns: durationNs,
      status_code: String(row.status_code) as TraceDetailSpan["status_code"],
      status_message: "",
      attributes: {},
      resource_attributes: {},
      environment: String(row.environment),
      host_id: "",
      workload: "",
      deployment_id: "",
    };
  });
}

async function executeTraceTable(ir: unknown): Promise<{ rows: NlqTraceRow[]; sql: string }> {
  const { renderTraceSearchSql, conn } = await getEngine();
  const sql = renderTraceSearchSql(JSON.stringify(ir));
  const queryApi = new DuckDbTraceQueryApi(conn);
  const rawRows = await queryApi.executePlanned(sql);
  const rows: NlqTraceRow[] = rawRows.map((row) => ({
    trace_id: String(row.trace_id),
    root_service: String(row.root_service),
    root_operation: String(row.root_operation),
    duration_ms: Number(row.duration_ms),
    status_code: String(row.status_code),
    environment: row.environment != null ? String(row.environment) : undefined,
    start_time_unix_nano: String(row.start_time_unix_nano),
  }));
  return { rows, sql };
}

async function executeTraceHistogram(
  fromNs: string,
  toNs: string,
  bucketCount: number,
  service: string | undefined,
): Promise<TraceHistogramBucket[]> {
  const { renderTraceHistogramSql, conn } = await getEngine();
  const planJson = renderTraceHistogramSql(fromNs, toNs, bucketCount, service);
  const plan: { sql: string; from_ns: string; interval_ns: string } = JSON.parse(planJson);
  const result = await conn.query(plan.sql);

  const counts = new Map<number, number>();
  for (const row of result.toArray()) {
    counts.set(Number(row.bucket_idx), Number(row.cnt));
  }

  const fromNsBig = BigInt(plan.from_ns);
  const intervalNsBig = BigInt(plan.interval_ns);
  const buckets: TraceHistogramBucket[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const startNs = fromNsBig + BigInt(i) * intervalNsBig;
    const endNs = startNs + intervalNsBig;
    buckets.push({
      start_ms: Number(startNs / 1_000_000n),
      end_ms: Number(endNs / 1_000_000n),
      count: counts.get(i) ?? 0,
    });
  }
  return buckets;
}

function mapLogRows(raw: Record<string, unknown>[]): NlqLogRow[] {
  return raw.map((row) => ({
    tenant_id: DEMO_TENANT_ID,
    log_id: String(row.log_id),
    timestamp_unix_nano: String(row.timestamp_unix_nano),
    observed_timestamp_unix_nano: String(row.observed_timestamp_unix_nano),
    severity_number: Number(row.severity_number),
    severity_text: String(row.severity_text),
    body: String(row.body),
    trace_id: String(row.trace_id),
    span_id: String(row.span_id),
    service_name: String(row.service_name),
    environment: String(row.environment),
    host_id: String(row.host_id),
    attributes: {},
    resource_attributes: {},
  }));
}

const LOG_COLUMNS =
  "log_id, timestamp_unix_nano, observed_timestamp_unix_nano, severity_number, severity_text, body, trace_id, span_id, service_name, environment, host_id";

async function executeLogTable(ir: unknown): Promise<{ rows: NlqLogRow[]; sql: string }> {
  const { renderLogSearchSql, conn } = await getEngine();
  const sql = renderLogSearchSql(JSON.stringify(ir));
  const queryApi = new DuckDbLogQueryApi(conn);
  return { rows: mapLogRows(await queryApi.executePlanned(sql)), sql };
}

/**
 * Log search (correlated-logs panel / log list shapes) over the playground's
 * local `logs` table. Filters are optional and ANDed; results are newest-first.
 */
async function executeLogsSearch(params: {
  traceId?: string;
  spanId?: string;
  service?: string;
  severity?: number;
  from?: string;
  to?: string;
  limit: number;
  facets?: string[];
}): Promise<{ logs: NlqLogRow[]; total: number; facets: Record<string, LogFacetValue[]> }> {
  const { conn } = await getEngine();
  const queryApi = new DuckDbLogQueryApi(conn);
  const { rows, total, facets } = await queryApi.search({ ...params, tenantId: DEMO_TENANT_ID });
  return { logs: mapLogRows(rows), total, facets };
}

/**
 * Surrounding-log context for one log record: the pivot record plus the
 * `window` records immediately before and after it in timestamp order.
 */
async function executeLogsContext(logId: string, window: number): Promise<NlqLogRow[]> {
  const { conn } = await getEngine();
  const pivotResult = await conn.query(
    `SELECT timestamp_unix_nano FROM logs WHERE log_id = '${escapeSqlString(logId)}'`,
  );
  const pivot = pivotResult.toArray();
  if (pivot.length === 0) return [];
  const pivotTs = BigInt(String(pivot[0].timestamp_unix_nano));
  const half = Math.max(1, Math.floor(window));
  // Nearest records around the pivot by timestamp ordering (the pivot's
  // own timestamp is inclusive on the "before" side).
  const before = await conn.query(
    `SELECT ${LOG_COLUMNS} FROM logs WHERE timestamp_unix_nano <= ${pivotTs} ORDER BY timestamp_unix_nano DESC LIMIT ${half}`,
  );
  const after = await conn.query(
    `SELECT ${LOG_COLUMNS} FROM logs WHERE timestamp_unix_nano > ${pivotTs} ORDER BY timestamp_unix_nano ASC LIMIT ${half}`,
  );
  return mapLogRows([...before.toArray(), ...after.toArray()]);
}

/**
 * Live-tail poll: records newer than the caller's cursor (`sinceUnixNano`),
 * oldest-first so callers can append in order.
 */
async function executeLogsTail(
  service: string | undefined,
  environment: string | undefined,
  severity: number | undefined,
  sinceUnixNano: string | undefined,
  limit: number,
): Promise<NlqLogRow[]> {
  const { conn } = await getEngine();
  const conditions: string[] = [];
  if (sinceUnixNano && /^\d+$/.test(sinceUnixNano.trim())) {
    conditions.push(`timestamp_unix_nano > ${BigInt(sinceUnixNano.trim())}`);
  }
  if (service) conditions.push(`service_name = '${escapeSqlString(service)}'`);
  if (environment && environment !== "all") {
    conditions.push(`environment = '${escapeSqlString(environment)}'`);
  }
  if (severity !== undefined) conditions.push(`severity_number >= ${Math.floor(severity)}`);
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  const result = await conn.query(
    `SELECT ${LOG_COLUMNS} FROM logs${where} ORDER BY timestamp_unix_nano ASC LIMIT ${Math.max(1, Math.floor(limit))}`,
  );
  return mapLogRows(result.toArray());
}

async function executeLogHistogram(
  fromNs: string,
  toNs: string,
  bucketCount: number,
  service: string | undefined,
): Promise<LogHistogramBucket[]> {
  const { renderLogHistogramSql, conn } = await getEngine();
  const planJson = renderLogHistogramSql(fromNs, toNs, bucketCount, service);
  const plan: { sql: string; from_ns: string; interval_ns: string } = JSON.parse(planJson);
  const result = await conn.query(plan.sql);

  const counts = new Map<number, Map<number, number>>();
  for (const row of result.toArray()) {
    const idx = Number(row.bucket_idx);
    const severity = Number(row.severity_number);
    const cnt = Number(row.cnt);
    if (!counts.has(idx)) counts.set(idx, new Map());
    counts.get(idx)!.set(severity, cnt);
  }

  const fromNsBig = BigInt(plan.from_ns);
  const intervalNsBig = BigInt(plan.interval_ns);
  const buckets: LogHistogramBucket[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const startNs = fromNsBig + BigInt(i) * intervalNsBig;
    const endNs = startNs + intervalNsBig;
    const bucketCounts: Record<number, number> = {};
    for (const [severity, cnt] of counts.get(i) ?? []) {
      bucketCounts[severity] = cnt;
    }
    buckets.push({
      start_ms: Number(startNs / 1_000_000n),
      end_ms: Number(endNs / 1_000_000n),
      counts: bucketCounts,
    });
  }
  return buckets;
}

// Fixed fast/slow windows matching the canonical SRE burn-rate thresholds
// seeded onto each SLO definition (generator.rs::generate_slo_definitions).
const SLO_FAST_WINDOW_MINUTES = 60;
const SLO_SLOW_WINDOW_MINUTES = 360;

interface SpanCounts {
  bad: number;
  total: number;
}

async function fetchSpanCountsByService(
  conn: EngineState["conn"],
  cutoffNs: bigint,
): Promise<Map<string, SpanCounts>> {
  const rows = (
    await conn.query(
      "SELECT service_name, count(*) FILTER (WHERE status_code = 'ERROR') AS bad_count, " +
        `count(*) AS total_count FROM spans WHERE start_time_unix_nano >= ${cutoffNs} GROUP BY service_name`,
    )
  ).toArray();
  const result = new Map<string, SpanCounts>();
  for (const row of rows) {
    result.set(String(row.service_name), {
      bad: Number(row.bad_count),
      total: Number(row.total_count),
    });
  }
  return result;
}

/**
 * Real burn-rate inputs (ADR-047 §3 sub-slice B) for every seeded local
 * SLO: bad/total span counts over the fixed fast/slow windows, joined
 * with the SLO's target/thresholds. Fed to `compute_service_summaries`,
 * which runs the same `calculate_burn_rate`/`evaluate_burn_rate` logic
 * `alert-evaluator` does.
 */
async function computeSloBurnRateRows(conn: EngineState["conn"], nowMs: number): Promise<unknown[]> {
  const sloRows = (await conn.query("SELECT * FROM slo_definitions")).toArray();
  if (sloRows.length === 0) return [];

  const nowNs = BigInt(Math.floor(nowMs)) * 1_000_000n;
  const fastCutoffNs = nowNs - BigInt(SLO_FAST_WINDOW_MINUTES) * 60_000_000_000n;
  const slowCutoffNs = nowNs - BigInt(SLO_SLOW_WINDOW_MINUTES) * 60_000_000_000n;

  const [fastCounts, slowCounts] = await Promise.all([
    fetchSpanCountsByService(conn, fastCutoffNs),
    fetchSpanCountsByService(conn, slowCutoffNs),
  ]);

  return sloRows.map((row) => {
    const serviceName = String(row.service_name);
    const fast = fastCounts.get(serviceName) ?? { bad: 0, total: 0 };
    const slow = slowCounts.get(serviceName) ?? { bad: 0, total: 0 };
    return {
      service_name: serviceName,
      target: Number(row.target),
      window_days: Number(row.window_days),
      fast_window_minutes: SLO_FAST_WINDOW_MINUTES,
      slow_window_minutes: SLO_SLOW_WINDOW_MINUTES,
      fast_threshold: Number(row.burn_rate_fast_threshold),
      slow_threshold: Number(row.burn_rate_slow_threshold),
      fast_bad_count: fast.bad,
      fast_total_count: fast.total,
      slow_bad_count: slow.bad,
      slow_total_count: slow.total,
    };
  });
}

async function executeServiceSummaries(
  fromNs: string,
  toNs: string,
  environment: string | undefined,
): Promise<ServiceSummary[]> {
  const { renderServiceSummarySql, computeServiceSummaries, conn } = await getEngine();
  const sql = renderServiceSummarySql(fromNs, toNs, environment);
  const queryApi = new DuckDbServiceQueryApi(conn);
  const rawRows = await queryApi.executePlanned(sql);
  const rows = rawRows.map((row) => ({
    service_name: String(row.service_name),
    request_count: Number(row.request_count),
    error_count: Number(row.error_count),
    p95_latency_ns: Number(row.p95_latency_ns) || 0,
  }));

  const sloRows = await computeSloBurnRateRows(conn, Date.now());
  const durationSecs = Number(BigInt(toNs) - BigInt(fromNs)) / 1_000_000_000;
  const summariesJson = computeServiceSummaries(JSON.stringify(rows), durationSecs, JSON.stringify(sloRows));
  return JSON.parse(summariesJson);
}

async function executeTopology(
  fromNs: string,
  toNs: string,
  environment: string | undefined,
  service: string | undefined,
): Promise<TopologyEdge[]> {
  const { renderTopologySql, computeTopologyEdges, conn } = await getEngine();
  const sql = renderTopologySql(fromNs, toNs, environment, service);
  const queryApi = new DuckDbServiceQueryApi(conn);
  const rawRows = await queryApi.executePlanned(sql);
  const rows = rawRows.map((row) => ({
    caller: String(row.caller),
    callee: String(row.callee),
    request_count: Number(row.request_count),
    error_count: Number(row.error_count),
    p95_latency_ns: Number(row.p95_latency_ns) || 0,
  }));

  const edgesJson = computeTopologyEdges(JSON.stringify(rows));
  return JSON.parse(edgesJson);
}

async function executeServiceNames(): Promise<string[]> {
  const { conn } = await getEngine();
  const queryApi = new DuckDbServiceQueryApi(conn);
  return (await queryApi.listNames()).map((row) => String(row.service_name));
}

async function executeMetricCatalog(service: string | undefined): Promise<MetricCatalogEntry[]> {
  const { renderMetricCatalogSql, conn } = await getEngine();
  const sql = renderMetricCatalogSql(service);
  const queryApi = new DuckDbMetricsQueryApi(conn);
  const rows = await queryApi.executePlanned(sql);
  return rows.map((row) => ({
    tenant_id: DEMO_TENANT_ID,
    metric_name: String(row.metric_name),
    description: String(row.description),
    unit: String(row.unit),
    metric_type: String(row.metric_type),
    is_monotonic: Boolean(row.is_monotonic),
    aggregation_temporality: String(row.aggregation_temporality),
    service_name: String(row.service_name),
    environment: String(row.environment),
    series_count: Number(row.series_count),
  }));
}

async function executeMetricGroupPoints(metric: MetricCatalogEntry): Promise<MetricPoint[]> {
  const { renderMetricGroupPointsSql, conn } = await getEngine();
  const sql = renderMetricGroupPointsSql(
    metric.metric_name,
    metric.service_name,
    metric.environment || "default",
    metric.metric_type,
    metric.unit || "",
  );
  const queryApi = new DuckDbMetricsQueryApi(conn);
  const rows = await queryApi.executePlanned(sql);
  return rows.map((row) => ({
    tenant_id: DEMO_TENANT_ID,
    metric_series_id: String(row.metric_series_id),
    metric_name: String(row.metric_name),
    service_name: String(row.service_name),
    time_unix_nano: Number(row.time_unix_nano),
    start_time_unix_nano: row.start_time_unix_nano != null ? Number(row.start_time_unix_nano) : undefined,
    value_double: Number(row.value_double),
  }));
}

async function executeChangeEvents(
  fromNs: string,
  toNs: string,
  service: string | undefined,
  environment: string | undefined,
  eventType: string | undefined,
  limit: number,
): Promise<ChangeEvent[]> {
  const { renderChangeEventsSql, conn } = await getEngine();
  const sql = renderChangeEventsSql(service, environment, eventType, fromNs, toNs, limit);
  const result = await conn.query(sql);
  return result.toArray().map((row) => {
    const occurredAtMs = Number(BigInt(String(row.occurred_at_unix_nano)) / 1_000_000n);
    const serviceName = String(row.service_name);
    const description = String(row.description);
    const source = String(row.source);
    return {
      change_event_id: String(row.change_event_id),
      tenant_id: DEMO_TENANT_ID,
      project_id: null,
      event_type: String(row.event_type),
      service_name: serviceName === "" ? null : serviceName,
      environment: String(row.environment),
      title: String(row.title),
      description: description === "" ? null : description,
      occurred_at: new Date(occurredAtMs).toISOString(),
      source: source === "" ? null : source,
      created_by: null,
      metadata: null,
    };
  });
}

async function executeResponseTimeHistogram(
  fromNs: string,
  toNs: string,
  bucketCount: number,
  serviceName: string,
): Promise<ResponseTimeHistoryBucket[]> {
  const { renderResponseTimeHistogramSql, conn } = await getEngine();
  const planJson = renderResponseTimeHistogramSql(fromNs, toNs, bucketCount, serviceName);
  const plan: { sql: string; from_ns: string; interval_ns: string } = JSON.parse(planJson);
  const result = await conn.query(plan.sql);

  const counts = new Map<number, { p50Ns: number; p95Ns: number; spanCount: number }>();
  for (const row of result.toArray()) {
    counts.set(Number(row.bucket_idx), {
      p50Ns: Number(row.p50_latency_ns) || 0,
      p95Ns: Number(row.p95_latency_ns) || 0,
      spanCount: Number(row.span_count),
    });
  }

  const fromNsBig = BigInt(plan.from_ns);
  const intervalNsBig = BigInt(plan.interval_ns);
  const intervalSecs = Number(intervalNsBig) / 1_000_000_000;
  const buckets: ResponseTimeHistoryBucket[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const startNs = fromNsBig + BigInt(i) * intervalNsBig;
    const endNs = startNs + intervalNsBig;
    const bucket = counts.get(i);
    buckets.push({
      start_ms: Number(startNs / 1_000_000n),
      end_ms: Number(endNs / 1_000_000n),
      p50_ms: (bucket?.p50Ns ?? 0) / 1_000_000,
      p95_ms: (bucket?.p95Ns ?? 0) / 1_000_000,
      request_rate: (bucket?.spanCount ?? 0) / intervalSecs,
    });
  }
  return buckets;
}

async function resetPlayground(seed: number): Promise<void> {
  const state = await getEngine();
  currentSeed = seed;
  liveTickSeq = 0;
  await state.conn.query("DELETE FROM spans");
  await state.conn.query("DELETE FROM logs");
  await state.conn.query("DELETE FROM metric_series");
  await state.conn.query("DELETE FROM metric_points");
  await state.conn.query("DELETE FROM change_events");
  await state.conn.query("DELETE FROM slo_definitions");
  await seedData(state, seed);
  await seedSloDefinitionsIfEmpty(state, seed);
}

/** Reuses `DuckDbLogQueryApi.search` — same path every other log query goes through, just under `SYSTEM_TENANT_ID`. */
async function executeSystemTelemetryQuery(limit: number): Promise<SystemLogRow[]> {
  const { conn } = await getEngine();
  const queryApi = new DuckDbLogQueryApi(conn);
  const { rows } = await queryApi.search({ tenantId: SYSTEM_TENANT_ID, limit });
  return mapSystemLogRows(rows);
}

workerSelf.onmessage = async (event) => {
  const { requestId } = event.data;
  const dispatchStartedAt = performance.now();
  try {
    if (event.data.type === "nlq-execute-trace-table") {
      const { rows, sql } = await executeTraceTable(event.data.ir);
      workerSelf.postMessage({ type: "nlq-result", requestId, rows, sql });
    } else if (event.data.type === "trace-detail") {
      const spans = await executeTraceDetail(event.data.traceId);
      workerSelf.postMessage({ type: "trace-detail-result", requestId, spans });
    } else if (event.data.type === "logs-search") {
      const { traceId, spanId, service, severity, from, to, limit, facets } = event.data;
      const {
        logs,
        total,
        facets: resultFacets,
      } = await executeLogsSearch({
        traceId,
        spanId,
        service,
        severity,
        from,
        to,
        limit,
        facets,
      });
      workerSelf.postMessage({ type: "logs-search-result", requestId, logs, total, facets: resultFacets });
    } else if (event.data.type === "logs-context") {
      const { logId, window: windowParam } = event.data;
      const logs = await executeLogsContext(logId, windowParam);
      workerSelf.postMessage({ type: "logs-result", requestId, logs });
    } else if (event.data.type === "logs-tail") {
      const { service, environment, severity, sinceUnixNano, limit } = event.data;
      const logs = await executeLogsTail(service, environment, severity, sinceUnixNano, limit);
      workerSelf.postMessage({ type: "logs-result", requestId, logs });
    } else if (event.data.type === "trace-histogram") {
      const { fromNs, toNs, bucketCount, service } = event.data;
      const buckets = await executeTraceHistogram(fromNs, toNs, bucketCount, service);
      workerSelf.postMessage({ type: "histogram-result", requestId, buckets });
    } else if (event.data.type === "nlq-execute-log-table") {
      const { rows, sql } = await executeLogTable(event.data.ir);
      workerSelf.postMessage({ type: "nlq-log-result", requestId, rows, sql });
    } else if (event.data.type === "log-histogram") {
      const { fromNs, toNs, bucketCount, service } = event.data;
      const buckets = await executeLogHistogram(fromNs, toNs, bucketCount, service);
      workerSelf.postMessage({ type: "log-histogram-result", requestId, buckets });
    } else if (event.data.type === "service-summaries") {
      const { fromNs, toNs, environment } = event.data;
      const items = await executeServiceSummaries(fromNs, toNs, environment);
      workerSelf.postMessage({ type: "service-summaries-result", requestId, items });
    } else if (event.data.type === "topology") {
      const { fromNs, toNs, environment, service } = event.data;
      const edges = await executeTopology(fromNs, toNs, environment, service);
      workerSelf.postMessage({ type: "topology-result", requestId, edges });
    } else if (event.data.type === "service-names") {
      const names = await executeServiceNames();
      workerSelf.postMessage({ type: "service-names-result", requestId, names });
    } else if (event.data.type === "metric-catalog") {
      const metrics = await executeMetricCatalog(event.data.service);
      workerSelf.postMessage({ type: "metric-catalog-result", requestId, metrics });
    } else if (event.data.type === "metric-group-points") {
      const points = await executeMetricGroupPoints(event.data.metric);
      workerSelf.postMessage({ type: "metric-group-points-result", requestId, points });
    } else if (event.data.type === "change-events") {
      const { fromNs, toNs, service, environment, eventType, limit } = event.data;
      const items = await executeChangeEvents(fromNs, toNs, service, environment, eventType, limit);
      workerSelf.postMessage({ type: "change-events-result", requestId, items });
    } else if (event.data.type === "response-time-histogram") {
      const { fromNs, toNs, bucketCount, serviceName } = event.data;
      const buckets = await executeResponseTimeHistogram(fromNs, toNs, bucketCount, serviceName);
      workerSelf.postMessage({ type: "response-time-histogram-result", requestId, buckets });
    } else if (event.data.type === "reset") {
      await resetPlayground(event.data.seed);
      workerSelf.postMessage({ type: "reset-done", requestId });
    } else if (event.data.type === "system-telemetry-query") {
      const logs = await executeSystemTelemetryQuery(event.data.limit ?? 100);
      workerSelf.postMessage({ type: "system-telemetry-result", requestId, logs });
    }

    // ADR-047 §4: self-instrumentation — record this request's own query
    // cost, the same way any other self-telemetry log is written.
    const { conn } = await getEngine();
    const dispatchDurationMs = performance.now() - dispatchStartedAt;
    await emitSystemLog(
      conn,
      9,
      "INFO",
      `query '${event.data.type}' completed in ${dispatchDurationMs.toFixed(1)}ms`,
    );
  } catch (err) {
    workerSelf.postMessage({
      type: "nlq-error",
      requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
