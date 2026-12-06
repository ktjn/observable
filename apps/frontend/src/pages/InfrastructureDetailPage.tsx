import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { InfrastructureEntitySummary, InfrastructureEntityType } from "../api/infrastructure";
import { formatTimestamp } from "../utils/formatTimestamp";
import { useTimeDisplay } from "../lib/timeDisplay";
import { Badge } from "../components/ui/badge";
import { CopyableText } from "../components/ui/copy-button";
import { EmptyState } from "../components/ui/empty-state";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { Panel } from "../components/ui/panel";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";

export default function InfrastructureDetailPage() {
  const { entityType, entityId } = useParams({ strict: false });
  const { format } = useTimeDisplay();
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();

  const canonicalEntityId = entityId ? decodeURIComponent(entityId) : "";

  const { data, isLoading, isError } = useQuery({
    queryKey: ["infrastructure-detail", tenantId, entityType, canonicalEntityId],
    queryFn: () =>
      runtime.infrastructure.get(tenantId, entityType as InfrastructureEntityType, canonicalEntityId),
    enabled: !!entityType && !!entityId,
  });

  if (!entityType || !entityId) {
    return <LoadingState>Loading infrastructure detail…</LoadingState>;
  }

  if (isLoading) {
    return <LoadingState>Loading infrastructure detail…</LoadingState>;
  }

  if (isError || !data) {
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

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Infrastructure</div>
          <h1>{entity.display_name}</h1>
        </div>
        <Link to="/infrastructure" className="secondary-link">
          Back to inventory
        </Link>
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
        <MetricCard
          label="Related services"
          value={entity.related_services.length > 0 ? String(entity.related_services.length) : "Unavailable"}
          tone="info"
        />
      </section>

      <div className="detail-grid">
        <Panel eyebrow="Relationship" title="Hierarchy">
          <dl className="definition-grid">
            <div>
              <dt>Parent relationship</dt>
              <dd>{formatParent(entity)}</dd>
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
            <EmptyState title="Unavailable" />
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
              <dd style={toToneStyle(resourceTone(entity.error_rate, 0.001, 0.01))}>
                {formatNullablePercent(entity.error_rate)}
              </dd>
            </div>
            <div>
              <dt>Restart count</dt>
              <dd>{formatNullableInteger(entity.restart_count)}</dd>
            </div>
            <div>
              <dt>CPU usage</dt>
              <dd style={toToneStyle(resourceTone(entity.cpu_usage, 0.6, 0.8))}>
                {formatNullablePercent(entity.cpu_usage)}
              </dd>
            </div>
            <div>
              <dt>Memory usage</dt>
              <dd style={toToneStyle(resourceTone(entity.memory_usage, 0.6, 0.8))}>
                {formatNullablePercent(entity.memory_usage)}
              </dd>
            </div>
            <div>
              <dt>Disk usage</dt>
              <dd style={toToneStyle(resourceTone(entity.disk_usage, 0.6, 0.8))}>
                {formatNullablePercent(entity.disk_usage)}
              </dd>
            </div>
            <div>
              <dt>Network I/O</dt>
              <dd>{formatNullableBytes(entity.network_io)}</dd>
            </div>
          </dl>
        </Panel>

        <Panel eyebrow="Actions" title="Entry points">
          <section className="grid grid-cols-2 gap-2.5" aria-label="Infrastructure action links">
            <a
              href={links.logs}
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Logs
            </a>
            <a
              href={links.traces}
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Traces
            </a>
            <a
              href={links.metrics}
              className="min-h-[54px] border border-[var(--border)] grid place-items-center text-[var(--text)] no-underline font-bold hover:border-[var(--brand)] hover:text-[var(--brand-strong)]"
            >
              Metrics
            </a>
          </section>
        </Panel>
      </div>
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

function formatNullableBytes(value: number | null) {
  if (value === null) return "Unavailable";
  if (value >= 1_048_576) return `${(value / 1_048_576).toFixed(1)} MB/s`;
  if (value >= 1_024) return `${(value / 1_024).toFixed(1)} KB/s`;
  return `${value.toFixed(0)} B/s`;
}

function resourceTone(value: number | null, warnAt: number, badAt: number): "bad" | "warn" | null {
  if (value === null) return null;
  if (value >= badAt) return "bad";
  if (value >= warnAt) return "warn";
  return null;
}

function toToneStyle(tone: "bad" | "warn" | null): React.CSSProperties {
  if (tone === "bad") return { color: "var(--bad)" };
  if (tone === "warn") return { color: "var(--warn)" };
  return {};
}

function healthTone(healthState: InfrastructureEntitySummary["health_state"]) {
  if (healthState === "breach") return "bad";
  if (healthState === "watch") return "warn";
  return "good";
}

function HealthStatus({ healthState }: { healthState: InfrastructureEntitySummary["health_state"] }) {
  if (healthState === "breach") return <Badge tone="bad">Breach</Badge>;
  if (healthState === "watch") return <Badge tone="warn">Watch</Badge>;
  return <Badge tone="good">Healthy</Badge>;
}
