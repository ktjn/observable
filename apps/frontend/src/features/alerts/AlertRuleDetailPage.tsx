import { useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { assessRunbookGuidance, type AlertRuleDetailResponse, type FiringItem } from "../../api/alerts";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { DataFreshness } from "../../components/ui/data-freshness";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { Panel } from "../../components/ui/panel";
import { CopyButton, CopyableText } from "../../components/ui/copy-button";
import { liveViewQueryOptions } from "../../hooks/useLiveRefresh";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useRuntime } from "../../hooks/useRuntime";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatTimestamp, isoToNs } from "../../utils/formatTimestamp";

export function formatFiringValue(value: number): string {
  if (value !== 0 && Math.abs(value) < 1) {
    return Number(value.toFixed(4)).toString();
  }
  return value.toFixed(2);
}

export function buildAlertScopedTarget(rule: {
  condition?: Record<string, unknown>;
  firings?: FiringItem[];
  firing_items?: FiringItem[];
  created_at?: string;
  service_name?: string;
  environment?: string;
  incident_id?: string;
}) {
  const cond = (rule.condition ?? {}) as Record<string, unknown>;
  const service =
    rule.service_name ||
    (typeof cond.service_name === "string" ? cond.service_name : undefined) ||
    (typeof cond.service === "string" ? cond.service : undefined);
  const env = rule.environment || (typeof cond.environment === "string" ? cond.environment : undefined);
  const windowSecs = typeof cond.window_secs === "number" ? cond.window_secs : 900;
  const firstFiring = (rule.firings?.[0] ?? rule.firing_items?.[0]) as
    | { occurred_at?: string; fired_at?: string; last_evaluated_at?: string }
    | undefined;
  const firedAtIso =
    firstFiring?.occurred_at ?? firstFiring?.fired_at ?? firstFiring?.last_evaluated_at ?? rule.created_at;
  const firedAtMs = firedAtIso ? Date.parse(firedAtIso) : Date.now();
  const toMs = Number.isFinite(firedAtMs) ? firedAtMs : Date.now();
  const fromMs = toMs - windowSecs * 1000;

  const params = new URLSearchParams();
  if (service) params.set("service", service);
  if (env) params.set("env", env);
  params.set("from", String(fromMs));
  params.set("to", String(toMs));
  const qs = params.toString();

  const incidentId =
    rule.incident_id || (typeof cond.incident_id === "string" ? cond.incident_id : undefined);

  if (incidentId) {
    return {
      kind: "incident" as const,
      label: "Open scoped incident",
      href: `/incidents/${encodeURIComponent(incidentId)}?${qs}`,
      service,
      env,
      fromMs,
      toMs,
    };
  }
  if (service) {
    return {
      kind: "service" as const,
      label: "Open scoped service view",
      href: `/services/${encodeURIComponent(service)}?${qs}`,
      service,
      env,
      fromMs,
      toMs,
    };
  }
  return {
    kind: "incidents" as const,
    label: "Open scoped incidents",
    href: `/incidents?${qs}`,
    service,
    env,
    fromMs,
    toMs,
  };
}

function splitScopedTarget(href: string): { to: string; search: Record<string, string> } {
  try {
    const parsed = new URL(href, "http://localhost");
    const search: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      search[key] = value;
    });
    return { to: parsed.pathname, search };
  } catch {
    return { to: href, search: {} };
  }
}

function severityColor(severity: string): "bad" | "warn" | "neutral" {
  switch (severity.toLowerCase()) {
    case "critical":
      return "bad";
    case "high":
    case "warning":
    case "warn":
      return "warn";
    default:
      return "neutral";
  }
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function stateColor(state: string): "bad" | "warn" | "good" | "neutral" {
  switch (state) {
    case "active":
      return "bad";
    case "pending":
      return "warn";
    case "resolved":
      return "good";
    default:
      return "neutral";
  }
}

function ConditionSummary({
  alertType,
  condition,
}: {
  alertType?: string;
  condition: Record<string, unknown>;
}) {
  const {
    metric_name,
    operator,
    threshold,
    slo_id,
    window_secs,
    service_name,
    baseline_offset_secs,
    threshold_percent,
  } = condition;
  if (slo_id) {
    return (
      <>
        SLO burn-rate (<CopyableText value={String(slo_id)} label="Copy SLO id" mono />)
      </>
    );
  }
  if (
    alertType === "deadman" ||
    (window_secs !== undefined && threshold_percent === undefined && !operator)
  ) {
    const windowLabel = typeof window_secs === "number" ? `${window_secs}s` : "window";
    const sourceLabel = typeof service_name === "string" && service_name ? ` from ${service_name}` : "";
    return <>{`No data for ${windowLabel}${sourceLabel}`}</>;
  }
  if (
    alertType === "change_detection" ||
    (threshold_percent !== undefined && baseline_offset_secs !== undefined)
  ) {
    return (
      <>{`${metric_name ?? "metric"} changed ≥ ${threshold_percent}% over ${window_secs ?? "?"}s (baseline -${baseline_offset_secs ?? "?"}s)`}</>
    );
  }
  if (metric_name && operator && threshold !== undefined) {
    const opSymbol: Record<string, string> = {
      gt: ">",
      gte: "≥",
      lt: "<",
      lte: "≤",
      eq: "=",
    };
    return <>{`${metric_name} ${opSymbol[operator as string] ?? operator} ${threshold}`}</>;
  }
  return <>{JSON.stringify(condition)}</>;
}

export function AlertRuleDetailPage() {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { format } = useTimeDisplay();
  const { ruleId } = useParams({ from: "/alerts/$ruleId" });

  const { data, isLoading, isError, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["alertRule", tenantId, ruleId],
    queryFn: () => runtime.alerts.get(tenantId, ruleId),
    ...liveViewQueryOptions,
  });

  const queryClient = useQueryClient();
  const [editingRunbook, setEditingRunbook] = useState(false);
  const [runbookDraft, setRunbookDraft] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const runbookMutation = useMutation({
    mutationFn: (url: string | null) => runtime.alerts.setRunbook(tenantId, ruleId, url),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["alertRule", tenantId, ruleId] });
      setEditingRunbook(false);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Failed to save runbook URL.");
    },
  });

  const silenceMutation = useMutation({
    mutationFn: (silenced: boolean) => runtime.alerts.silence(tenantId, ruleId, silenced),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ["alertRule", tenantId, ruleId] });
      queryClient.invalidateQueries({ queryKey: ["alert-rules", tenantId] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Failed to update silence state.");
    },
  });

  if (isLoading) {
    return <LoadingState>Loading alert rule…</LoadingState>;
  }

  if (isError) {
    return (
      <section className="page-stack">
        <ErrorState
          title="Failed to load alert rule"
          description={error instanceof Error ? error.message : undefined}
          onRetry={() => refetch()}
        />
      </section>
    );
  }

  if (!data) {
    return <Panel>Alert rule not found.</Panel>;
  }

  const scopedTarget = buildAlertScopedTarget(data);
  const scopedLink = splitScopedTarget(scopedTarget.href);
  const ruleExtras = data as AlertRuleDetailResponse & {
    service_name?: string;
    notification_channels?: string[];
    auto_trigger_incident?: boolean;
  };
  const condMetric = typeof data.condition.metric_name === "string" ? data.condition.metric_name : undefined;
  const serviceName = scopedTarget.service;
  const channels = ruleExtras.notification_channels ?? [];
  const autoTrigger = ruleExtras.auto_trigger_incident;
  const numericFirings = [...data.firings]
    .filter(
      (f): f is FiringItem & { value: number } => typeof f.value === "number" && Number.isFinite(f.value),
    )
    .sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
  const thresholdVal = typeof data.condition.threshold === "number" ? data.condition.threshold : null;

  function submitRunbook() {
    const trimmed = runbookDraft.trim();
    if (trimmed && !isValidHttpUrl(trimmed)) {
      setActionError("Enter a valid http(s) URL for the runbook.");
      return;
    }
    setActionError(null);
    runbookMutation.mutate(trimmed || null);
  }

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase text-[var(--muted)]">
            <span>Alert Rule</span>
            <Link to="/alerts" className="text-[var(--brand)] normal-case hover:underline">
              Back to alerts
            </Link>
          </div>
          <h1>{data.name}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DataFreshness dataUpdatedAt={dataUpdatedAt} viewMode="live" />
          <Link
            to={scopedLink.to as "/incidents"}
            search={scopedLink.search}
            data-testid="alert-scoped-target-link"
            className="text-xs font-semibold text-[var(--brand)] hover:underline"
          >
            {scopedTarget.label} →
          </Link>
          <Badge tone={severityColor(data.severity)}>{data.severity}</Badge>
          {data.silenced && <Badge tone="neutral">silenced</Badge>}
          {data.firing && <Badge tone="bad">firing</Badge>}
          <Button
            variant="secondary"
            onClick={() => silenceMutation.mutate(!data.silenced)}
            disabled={silenceMutation.isPending}
          >
            {data.silenced ? "Unsilence" : "Silence"}
          </Button>
        </div>
      </div>

      {actionError && (
        <div role="alert" className="text-sm font-semibold text-[var(--bad)]">
          {actionError}
        </div>
      )}

      <Panel>
        <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
          <div>
            <div className="field-label">Type</div>
            <div className="mt-1 font-mono">{data.alert_type}</div>
          </div>
          <div>
            <div className="field-label">Condition</div>
            <div className="mt-1 font-mono">
              <ConditionSummary alertType={data.alert_type} condition={data.condition} />
            </div>
          </div>
          <div>
            <div className="field-label">Owner</div>
            <div className="mt-1 text-xs">
              {data.owner_id
                ? `${data.owner_kind ? `${data.owner_kind}: ` : ""}${data.owner_id}`
                : "Unassigned"}
            </div>
          </div>
          <div>
            <div className="field-label">Service</div>
            <div className="mt-1 text-xs">
              {serviceName ? (
                <Link
                  to="/services/$serviceId"
                  params={{ serviceId: serviceName }}
                  className="text-[var(--brand)] hover:underline"
                >
                  {serviceName}
                </Link>
              ) : (
                <span className="text-[var(--muted)]">—</span>
              )}
            </div>
          </div>
          <div>
            <div className="field-label">Notification channels</div>
            <div className="mt-1 text-xs">
              {channels.length > 0 ? channels.join(", ") : <span className="text-[var(--muted)]">—</span>}
            </div>
          </div>
          <div>
            <div className="field-label">Auto-trigger incident</div>
            <div className="mt-1 text-xs">
              {typeof autoTrigger === "boolean" ? (
                autoTrigger ? (
                  "Enabled"
                ) : (
                  "Disabled"
                )
              ) : (
                <span className="text-[var(--muted)]">—</span>
              )}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-3">
            <div className="field-label">Runbook</div>
            <div className="mt-1 flex items-center gap-2">
              {editingRunbook ? (
                <>
                  <Input
                    type="url"
                    className="flex-1"
                    value={runbookDraft}
                    onChange={(e) => setRunbookDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        submitRunbook();
                      }
                      if (e.key === "Escape") {
                        setRunbookDraft(data.runbook_url ?? "");
                        setActionError(null);
                        setEditingRunbook(false);
                      }
                    }}
                    placeholder="https://..."
                    aria-label="Runbook URL"
                  />
                  <Button onClick={submitRunbook} disabled={runbookMutation.isPending}>
                    Save
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setRunbookDraft(data.runbook_url ?? "");
                      setActionError(null);
                      setEditingRunbook(false);
                    }}
                  >
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  {data.runbook_url ? (
                    <span className="group inline-flex items-center gap-1">
                      <a
                        href={data.runbook_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--brand)] hover:underline"
                      >
                        {data.runbook_url}
                      </a>
                      <CopyButton value={data.runbook_url} label="Copy runbook URL" />
                    </span>
                  ) : (
                    <span className="text-[var(--muted)]">—</span>
                  )}
                  <button
                    type="button"
                    aria-label="Edit runbook URL"
                    onClick={() => {
                      setRunbookDraft(data.runbook_url ?? "");
                      setEditingRunbook(true);
                    }}
                    className="text-xs text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    ✎
                  </button>
                  {(() => {
                    const guidance = assessRunbookGuidance(data);
                    if (!guidance.flaggedToOwner) return null;
                    return (
                      <span
                        data-testid="runbook-guidance-flag"
                        role="status"
                        className="ml-2 text-xs font-semibold text-[var(--warn)]"
                      >
                        {guidance.status === "missing"
                          ? "Guidance missing — flagged to owner"
                          : "Guidance past review — flagged to owner"}
                      </span>
                    );
                  })()}
                </>
              )}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-3 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-3 text-xs">
            <span className="field-label">Investigate signal</span>
            <Link
              to="/metrics"
              search={{
                service: serviceName,
                metric: condMetric,
                from: scopedTarget.fromMs,
                to: scopedTarget.toMs,
              }}
              className="text-[var(--brand)] hover:underline"
            >
              View metric →
            </Link>
            <Link
              to="/logs"
              search={{
                service: serviceName,
                from: scopedTarget.fromMs,
                to: scopedTarget.toMs,
              }}
              className="text-[var(--brand)] hover:underline"
            >
              View logs →
            </Link>
            <Link
              to="/traces"
              search={{
                service: serviceName,
                from: scopedTarget.fromMs,
                to: scopedTarget.toMs,
              }}
              className="text-[var(--brand)] hover:underline"
            >
              View traces →
            </Link>
          </div>
        </div>
      </Panel>

      {numericFirings.length > 0 && (
        <Panel eyebrow="Trend" title="Evaluated values">
          <FiringTrendSvg firings={numericFirings} threshold={thresholdVal} />
        </Panel>
      )}

      <Panel eyebrow="Last 20 firings">
        {data.firings.length === 0 ? (
          <EmptyState title="No firings recorded." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Firing history">
              <thead>
                <tr className="border-b text-left">
                  <th className="pb-2 pr-4">State</th>
                  <th className="pb-2 pr-4">Value</th>
                  <th className="pb-2 pr-4">Occurred At</th>
                  <th className="pb-2 pr-4">Resolved At</th>
                </tr>
              </thead>
              <tbody>
                {data.firings.map((firing: FiringItem) => (
                  <tr key={firing.firing_id} className="modern-table-row">
                    <td className="py-2 pr-4">
                      <div className="flex flex-col gap-0.5">
                        <Badge tone={stateColor(firing.state)}>{firing.state}</Badge>
                        {firing.suppressed_by_rule_name && (
                          <span className="text-xs text-[var(--muted)]">
                            Suppressed by: {firing.suppressed_by_rule_name}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-4 font-mono">
                      {firing.value != null ? formatFiringValue(firing.value) : "—"}
                    </td>
                    <td className="py-2 pr-4 text-[var(--muted)]">
                      {formatTimestamp(isoToNs(firing.occurred_at), format)}
                    </td>
                    <td className="py-2 pr-4 text-[var(--muted)]">
                      {firing.resolved_at ? formatTimestamp(isoToNs(firing.resolved_at), format) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </section>
  );
}

function FiringTrendSvg({
  firings,
  threshold,
}: {
  firings: Array<FiringItem & { value: number }>;
  threshold: number | null;
}) {
  const width = 480;
  const height = 108;
  const padLeft = 64;
  const padRight = 12;
  const padY = 14;
  const vals = firings.map((f) => f.value);
  const allVals = threshold !== null ? [...vals, threshold] : vals;
  const min = Math.min(...allVals);
  const max = Math.max(...allVals);
  const range = Math.max(1e-6, max - min);
  const yFor = (v: number) => height - padY - ((v - min) / range) * (height - padY * 2);
  const pts = firings.map((f, i) => {
    const x =
      firings.length === 1
        ? (padLeft + width - padRight) / 2
        : padLeft + (i / Math.max(1, firings.length - 1)) * (width - padLeft - padRight);
    return { x, y: yFor(f.value), firing: f };
  });
  const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const thresholdY = threshold !== null ? yFor(threshold) : null;

  return (
    <div className="space-y-2">
      <svg
        role="img"
        aria-label="Firing trend chart"
        viewBox={`0 0 ${width} ${height}`}
        className="h-28 w-full"
      >
        <text x={2} y={padY + 4} fill="var(--muted)" fontSize={10}>
          {`max ${formatFiringValue(max)}`}
        </text>
        <text x={2} y={height - padY} fill="var(--muted)" fontSize={10}>
          {`min ${formatFiringValue(min)}`}
        </text>
        {thresholdY !== null && threshold !== null && (
          <>
            <line
              x1={padLeft}
              y1={thresholdY}
              x2={width - padRight}
              y2={thresholdY}
              stroke="var(--warn)"
              strokeDasharray="4 3"
              strokeWidth={1}
            />
            <text
              x={width - padRight}
              y={Math.max(10, thresholdY - 3)}
              textAnchor="end"
              fill="var(--warn)"
              fontSize={10}
            >
              {`thr ${formatFiringValue(threshold)}`}
            </text>
          </>
        )}
        {pts.length > 1 && <polyline fill="none" stroke="var(--brand)" strokeWidth={2} points={polyline} />}
        {pts.map((p) => (
          <circle
            key={p.firing.firing_id}
            cx={p.x}
            cy={p.y}
            r={3.5}
            fill={p.firing.state === "active" ? "var(--bad)" : "var(--brand)"}
          >
            <title>{`${formatFiringValue(p.firing.value)} (${p.firing.state})`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--muted)]">
        {threshold !== null && (
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-3 border-t border-dashed border-[var(--warn)]"
              aria-hidden="true"
            />
            Threshold
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[var(--bad)]" aria-hidden="true" />
          Active
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-[var(--brand)]" aria-hidden="true" />
          Resolved
        </span>
      </div>
    </div>
  );
}
