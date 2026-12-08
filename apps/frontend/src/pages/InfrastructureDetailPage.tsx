import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  formatNetworkRate,
  inferParentEntityType,
  type InfrastructureEntitySummary,
  type InfrastructureEntityType,
} from "../api/infrastructure";
import { formatTimestamp } from "../utils/formatTimestamp";
import { useTimeDisplay } from "../lib/timeDisplay";
import { Badge } from "../components/ui/badge";
import { CopyableText } from "../components/ui/copy-button";
import { DataFreshness } from "../components/ui/data-freshness";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { Panel } from "../components/ui/panel";
import { UtilizationBar } from "../components/ui/utilization-bar";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { liveViewQueryOptions } from "../hooks/useLiveRefresh";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

function decodeEntityId(rawId: string | undefined): string {
  if (!rawId) return "";
  try {
    return decodeURIComponent(rawId);
  } catch {
    return rawId;
  }
}

function splitHrefTarget(
  href: string,
  preset: string | null,
  fromMs: number,
  toMs: number,
): { to: string; search: Record<string, string> } {
  try {
    const parsed = new URL(href, "http://localhost");
    const search: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      search[key] = value;
    });
    if (!search.preset && !search.from) {
      if (preset) {
        search.preset = preset;
      } else {
        search.from = String(fromMs);
        search.to = String(toMs);
      }
    }
    return { to: parsed.pathname, search };
  } catch {
    return { to: href, search: {} };
  }
}

export default function InfrastructureDetailPage() {
  const { entityType, entityId } = useParams({ strict: false });
  const { format } = useTimeDisplay();
  const { preset, fromMs, toMs } = useGlobalDateRange();
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();

  const canonicalEntityId = decodeEntityId(entityId);

  const { data, isLoading, isError, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: [
      "infrastructure-detail",
      tenantId,
      entityType,
      canonicalEntityId,
      environment ?? "all",
      fromMs,
      toMs,
    ],
    queryFn: () =>
      runtime.infrastructure.get(tenantId, entityType as InfrastructureEntityType, canonicalEntityId, {
        environment: environment ?? undefined,
        from: fromMs,
        to: toMs,
      }),
    enabled: !!entityType && !!entityId,
    ...liveViewQueryOptions,
  });

  const { data: inventoryData } = useQuery({
    queryKey: ["infrastructure-children", tenantId, canonicalEntityId, environment ?? "all"],
    queryFn: () =>
      typeof runtime.infrastructure.list === "function"
        ? runtime.infrastructure.list(tenantId, {
            parent_id: canonicalEntityId,
            environment: environment ?? undefined,
          })
        : Promise.resolve({ items: [] }),
    enabled: Boolean(data) && typeof runtime.infrastructure.list === "function",
  });

  if (!entityType || !entityId) {
    return <LoadingState>Loading infrastructure detail…</LoadingState>;
  }

  if (isLoading) {
    return <LoadingState>Loading infrastructure detail…</LoadingState>;
  }

  if (isError) {
    return (
      <section className="page-stack">
        <div className="page-header">
          <div>
            <div className="text-xs font-bold uppercase text-[var(--muted)]">Infrastructure</div>
            <h1>Infrastructure detail unavailable</h1>
          </div>
          <Link to="/infrastructure" className="secondary-link">
            Back to inventory
          </Link>
        </div>
        <ErrorState
          title="Failed to load infrastructure entity"
          description={error instanceof Error ? error.message : "Could not load entity details."}
          onRetry={() => refetch()}
        />
      </section>
    );
  }

  if (!data) {
    return (
      <section className="page-stack">
        <div className="page-header">
          <div>
            <div className="text-xs font-bold uppercase text-[var(--muted)]">Infrastructure</div>
            <h1>Infrastructure entity not found</h1>
          </div>
          <Link to="/infrastructure" className="secondary-link">
            Back to inventory
          </Link>
        </div>
        <EmptyState title="Infrastructure entity not found" metadata={[canonicalEntityId]} />
      </section>
    );
  }

  const { entity, links } = data;
  const logsTarget = splitHrefTarget(links.logs, preset, fromMs, toMs);
  const tracesTarget = splitHrefTarget(links.traces, preset, fromMs, toMs);
  const metricsTarget = splitHrefTarget(links.metrics, preset, fromMs, toMs);
  const parentType = inferParentEntityType(entity.entity_type);
  const childEntities = (inventoryData?.items ?? []).filter(
    (item) => item.parent_id === entity.entity_id && item.entity_id !== entity.entity_id,
  );

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Infrastructure</div>
          <h1>{entity.display_name}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <DataFreshness dataUpdatedAt={dataUpdatedAt} viewMode="live" />
          <Link to="/infrastructure" className="secondary-link">
            Back to inventory
          </Link>
        </div>
      </div>

      <section
        className="grid grid-cols-4 gap-3 max-[860px]:grid-cols-2 max-[560px]:grid-cols-1"
        aria-label="Infrastructure summary"
      >
        <MetricCard label="Type" value={entity.entity_type} tone="info" />
        <MetricCard label="Environment" value={formatNullableText(entity.environment)} tone="info" />
        <MetricCard
          label="Health"
          value={<HealthStatus healthState={entity.health_state} />}
          tone={healthTone(entity.health_state)}
        />
        <MetricCard label="Related services" value={String(entity.related_services.length)} tone="info" />
      </section>

      <div className="detail-grid">
        <Panel eyebrow="Relationship" title="Hierarchy">
          <dl className="definition-grid">
            <div>
              <dt>Parent relationship</dt>
              <dd>
                {entity.parent_id && parentType ? (
                  <Link
                    to="/infrastructure/$entityType/$entityId"
                    params={{ entityType: parentType, entityId: entity.parent_id }}
                    className="font-semibold text-[var(--brand)] hover:underline"
                  >
                    {formatParent(entity)}
                  </Link>
                ) : (
                  formatParent(entity)
                )}
              </dd>
            </div>
            <div>
              <dt>Entity ID</dt>
              <dd>
                <CopyableText value={entity.entity_id} label="Copy entity id" mono />
              </dd>
            </div>
            <div>
              <dt>Last seen</dt>
              <dd>{formatTimestamp(entity.last_seen_unix_nano, format)}</dd>
            </div>
          </dl>
        </Panel>

        <Panel eyebrow="Related" title="Services">
          {entity.related_services.length > 0 ? (
            <section className="grid grid-cols-2 gap-2.5" aria-label="Related services">
              {entity.related_services.map((service) => (
                <Link
                  key={service}
                  to="/services/$serviceId"
                  params={{ serviceId: service }}
                  className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
                >
                  {service}
                </Link>
              ))}
            </section>
          ) : (
            <EmptyState title="No related services" compact />
          )}
        </Panel>

        <Panel eyebrow="Investigate" title="Resource signals">
          <dl className="definition-grid">
            <div>
              <dt>Log rate</dt>
              <dd>{formatNullablePerMinute(entity.log_rate_per_minute)}</dd>
            </div>
            <div>
              <dt>Error rate</dt>
              <dd className={toToneClass(resourceTone(entity.error_rate, 0.001, 0.01))}>
                {formatNullablePercent(entity.error_rate)}
              </dd>
            </div>
            <div>
              <dt>Restart count</dt>
              <dd>{formatNullableInteger(entity.restart_count)}</dd>
            </div>
            <div>
              <dt>CPU usage</dt>
              <dd className={toToneClass(resourceTone(entity.cpu_usage, 0.6, 0.8))}>
                {entity.cpu_usage === null ? "Unavailable" : <UtilizationBar value={entity.cpu_usage} />}
              </dd>
            </div>
            <div>
              <dt>Memory usage</dt>
              <dd className={toToneClass(resourceTone(entity.memory_usage, 0.6, 0.8))}>
                {entity.memory_usage === null ? (
                  "Unavailable"
                ) : (
                  <UtilizationBar value={entity.memory_usage} />
                )}
              </dd>
            </div>
            <div>
              <dt>Disk usage</dt>
              <dd className={toToneClass(resourceTone(entity.disk_usage, 0.6, 0.8))}>
                {entity.disk_usage === null ? "Unavailable" : <UtilizationBar value={entity.disk_usage} />}
              </dd>
            </div>
            <div>
              <dt>Network I/O</dt>
              <dd>{formatNetworkRate(entity.network_io)}</dd>
            </div>
          </dl>
        </Panel>

        <Panel eyebrow="Actions" title="Entry points">
          <section className="grid grid-cols-2 gap-2.5" aria-label="Infrastructure action links">
            <Link
              to={logsTarget.to as "/logs"}
              search={logsTarget.search}
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Logs
            </Link>
            <Link
              to={tracesTarget.to as "/traces"}
              search={tracesTarget.search}
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Traces
            </Link>
            <Link
              to={metricsTarget.to as "/metrics"}
              search={metricsTarget.search}
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Metrics
            </Link>
            <Link
              to="/alerts"
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Alerts
            </Link>
          </section>
        </Panel>
      </div>

      {childEntities.length > 0 && (
        <Panel eyebrow="Hierarchy" title="Child Entities">
          <div data-testid="infra-child-entities" className="grid gap-1.5">
            {childEntities.map((child) => (
              <div
                key={`${child.entity_type}:${child.entity_id}`}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-1 text-xs"
              >
                <Link
                  to="/infrastructure/$entityType/$entityId"
                  params={{ entityType: child.entity_type, entityId: child.entity_id }}
                  className="font-semibold text-[var(--brand)] hover:underline"
                >
                  {child.display_name}
                </Link>
                <div className="flex items-center gap-3">
                  <span className="text-[var(--muted)]">{child.entity_type}</span>
                  <HealthStatus healthState={child.health_state} />
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </section>
  );
}

function formatParent(entity: InfrastructureEntitySummary) {
  return entity.parent_display_name ?? entity.parent_id ?? "Unavailable";
}

function formatNullableText(value: string | null) {
  return value ?? "Unavailable";
}

function formatNullableInteger(value: number | null) {
  return value === null ? "Unavailable" : String(value);
}

function formatNullablePerMinute(value: number | null) {
  return value === null ? "Unavailable" : `${value.toFixed(2)}/min`;
}

function formatNullablePercent(value: number | null) {
  return value === null ? "Unavailable" : `${(value * 100).toFixed(2)}%`;
}

function resourceTone(value: number | null, warnAt: number, badAt: number): "bad" | "warn" | null {
  if (value === null) return null;
  if (value >= badAt) return "bad";
  if (value >= warnAt) return "warn";
  return null;
}

function toToneClass(tone: "bad" | "warn" | null): string | undefined {
  if (tone === "bad") return "text-[var(--bad)] font-semibold";
  if (tone === "warn") return "text-[var(--warn)] font-semibold";
  return undefined;
}

function healthTone(healthState: InfrastructureEntitySummary["health_state"]) {
  if (healthState === "breach") return "bad";
  if (healthState === "watch") return "warn";
  if (healthState === "healthy") return "good";
  return "info";
}

function HealthStatus({ healthState }: { healthState: InfrastructureEntitySummary["health_state"] }) {
  if (healthState === "breach") return <Badge tone="bad">Breach</Badge>;
  if (healthState === "watch") return <Badge tone="warn">Watch</Badge>;
  if (healthState === "healthy") return <Badge tone="good">Healthy</Badge>;
  return <Badge tone="neutral">Unknown</Badge>;
}
