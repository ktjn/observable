import { useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IncidentDetailResponse, IncidentEventItem, IncidentFindingItem } from "../../api/incidents";
import type { TopologyEdge } from "../../api/services";
import { ActionFeedback, type ActionFeedbackStatus } from "../../components/ui/action-feedback";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ConfirmDialog } from "../../components/ui/confirm-dialog";
import { DataFreshness } from "../../components/ui/data-freshness";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Input } from "../../components/ui/input";
import { LoadingState } from "../../components/ui/loading-state";
import { MetricCard } from "../../components/ui/metric-card";
import { Panel } from "../../components/ui/panel";
import { CopyableText } from "../../components/ui/copy-button";
import { useAccessContext } from "../../hooks/useAccessContext";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useTimeDisplay, type TimeFormat } from "../../lib/timeDisplay";
import { formatTimestamp, isoToNs } from "../../utils/formatTimestamp";

import { TopologyMap } from "../../components/topology/TopologyMap";
import { useRuntime } from "../../hooks/useRuntime";
import { readReturnContext, parsePathAndSearch } from "../../components/ScopeBar";
import type { RootSearch } from "../../router";

/** The zone timeline times are displayed in: UTC formats show UTC, local ones the viewer's zone. */
function displayZone(format: TimeFormat): string {
  if (format.includes("utc") || format.startsWith("unix")) return "UTC";
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
}

function severityColor(severity: string): "bad" | "warn" | "neutral" {
  switch (severity) {
    case "critical":
      return "bad";
    case "warning":
      return "warn";
    default:
      return "neutral";
  }
}

function statusColor(status: string): "bad" | "warn" | "good" | "neutral" {
  switch (status) {
    case "triggered":
      return "bad";
    case "acknowledged":
    case "investigating":
      return "warn";
    case "resolved":
      return "good";
    default:
      return "neutral";
  }
}

function parseTimestampMs(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

function eventGlyph(eventType: string): string {
  switch (eventType) {
    case "triggered":
      return "▸";
    case "alert_fired":
      return "!";
    case "alert_resolved":
      return "✓";
    case "acknowledged":
      return "◎";
    case "escalated":
      return "!";
    case "mitigated":
      return "✓";
    case "milestone":
      return "◆";
    case "exception":
      return "!";
    case "comment":
      return "·";
    case "status_change":
      return "→";
    case "deployment_linked":
      return "↑";
    default:
      return "·";
  }
}

function safeFormatTimestamp(iso: string | null | undefined, format: TimeFormat): string {
  if (!iso) return "—";
  if (!Number.isFinite(Date.parse(iso))) return iso;
  try {
    return formatTimestamp(isoToNs(iso), format);
  } catch {
    return iso;
  }
}

export function buildPostmortemMarkdown(data: IncidentDetailResponse): string {
  const lines: string[] = [
    `# Incident Postmortem: ${data.title}`,
    "",
    `- **Incident ID:** ${data.incident_id}`,
    `- **Severity:** ${data.severity}`,
    `- **Status:** ${data.status}`,
    `- **Triggered:** ${data.triggered_at}`,
    `- **Resolved:** ${data.resolved_at ?? "Open"}`,
    `- **Owner:** ${data.owner ?? data.acknowledged_by ?? "Unassigned"}`,
    `- **Impacted service:** ${data.impacted_service ?? "Unknown"}`,
    `- **Related deployment:** ${data.related_deployment_id ?? "None"}`,
    "",
    "## Business Impact",
    data.impact_summary?.trim() ? data.impact_summary : "Unknown",
    "",
    "## Timeline",
    ...data.timeline.map(
      (ev) => `- \`${ev.event_time}\` **${ev.event_type}** (${ev.actor}): ${ev.message ?? ""}`,
    ),
  ];
  if ((data.findings ?? []).length > 0) {
    lines.push("", "## Findings");
    for (const f of data.findings ?? []) {
      lines.push(`- **${f.title}** [${f.kind}]${f.summary ? ` — ${f.summary}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

const LINKED_EVENT_TYPES = new Set(["alert_fired", "alert_resolved"]);

function formatElapsedMs(startMs: number | undefined, endMs: number | undefined): string {
  if (startMs === undefined || endMs === undefined || endMs < startMs) return "—";
  const totalMinutes = Math.floor((endMs - startMs) / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

type TimelineCategory = "all" | "notes" | "status" | "alerts";

export function IncidentDetailPage() {
  const { tenantId } = useTenantContext();
  const { canMutateIncidents, isElevated, elevation } = useAccessContext();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const { format } = useTimeDisplay();
  const { incidentId } = useParams({ from: "/incidents/$incidentId" });
  const [commentText, setCommentText] = useState("");
  const [assigneeText, setAssigneeText] = useState("");
  const [deploymentIdText, setDeploymentIdText] = useState("");
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [escalateTarget, setEscalateTarget] = useState("secondary-oncall");
  const [escalateReason, setEscalateReason] = useState("Responder escalation");
  const [confirmResolveOpen, setConfirmResolveOpen] = useState(false);
  const [timelineCategory, setTimelineCategory] = useState<TimelineCategory>("all");
  const [timelineNewestFirst, setTimelineNewestFirst] = useState(false);
  const [selectedTopoService, setSelectedTopoService] = useState<string | null>(null);
  const [topoEdgePopover, setTopoEdgePopover] = useState<{
    edge: TopologyEdge;
    x: number;
    y: number;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    status: ActionFeedbackStatus;
    message: string;
    detail?: string;
    retry?: () => void;
  }>({ status: "idle", message: "" });

  const { data, dataUpdatedAt, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["incident", tenantId, incidentId],
    queryFn: () => runtime.incidents.get(tenantId, incidentId),
    retry: (failureCount, err) =>
      !/(?:401|403|404|unauthorized|forbidden|not found)/i.test(String(err)) && failureCount < 3,
  });

  const acknowledgeMutation = useMutation({
    mutationFn: () => runtime.incidents.acknowledge(tenantId, incidentId),
    onMutate: () => {
      setFeedback({ status: "pending", message: "Acknowledging incident…" });
    },
    onSuccess: () => {
      setFeedback({ status: "success", message: "Incident acknowledged" });
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
      queryClient.invalidateQueries({ queryKey: ["incidents", tenantId] });
    },
    onError: (err) => {
      setFeedback({
        status: "error",
        message: "Acknowledgement failed",
        detail: err instanceof Error ? err.message : String(err),
        retry: () => acknowledgeMutation.mutate(),
      });
    },
  });

  const statusMutation = useMutation({
    mutationFn: (newStatus: string) => runtime.incidents.updateStatus(tenantId, incidentId, newStatus),
    onMutate: (newStatus) => {
      setFeedback({ status: "pending", message: `Updating incident status to ${newStatus}…` });
    },
    onSuccess: (_data, newStatus) => {
      setFeedback({ status: "success", message: `Incident marked ${newStatus}` });
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
      queryClient.invalidateQueries({ queryKey: ["incidents", tenantId] });
    },
    onError: (err, newStatus) => {
      setFeedback({
        status: "error",
        message: "Status update failed",
        detail: err instanceof Error ? err.message : String(err),
        retry: () => statusMutation.mutate(newStatus),
      });
    },
  });

  const resolveMutation = useMutation({
    mutationFn: () => runtime.incidents.resolve(tenantId, incidentId),
    onMutate: () => {
      setFeedback({ status: "pending", message: "Resolving incident…" });
    },
    onSuccess: () => {
      setConfirmResolveOpen(false);
      setFeedback({
        status: "success",
        message: isElevated ? "Incident resolved (recorded under elevated access)" : "Incident resolved",
      });
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
      queryClient.invalidateQueries({ queryKey: ["incidents", tenantId] });
    },
    onError: (err) => {
      setConfirmResolveOpen(false);
      setFeedback({
        status: "error",
        message: "Resolution failed",
        detail: err instanceof Error ? err.message : String(err),
        retry: () => setConfirmResolveOpen(true),
      });
    },
  });

  const commentMutation = useMutation({
    mutationFn: (message: string) => runtime.incidents.addComment(tenantId, incidentId, message),
    onSuccess: () => {
      setCommentText("");
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
    },
    onError: (err) => {
      setFeedback({
        status: "error",
        message: "Failed to add timeline note",
        detail: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const assignMutation = useMutation({
    mutationFn: (actor: string) =>
      runtime.incidents.acknowledge(tenantId, incidentId, {
        actor,
        message: `Assigned incident to ${actor}`,
      }),
    onMutate: (actor) => {
      setFeedback({ status: "pending", message: `Assigning incident to ${actor}…` });
    },
    onSuccess: (_data, actor) => {
      setAssigneeText("");
      setFeedback({ status: "success", message: `Assigned to ${actor}` });
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
      queryClient.invalidateQueries({ queryKey: ["incidents", tenantId] });
    },
    onError: (err, actor) => {
      setFeedback({
        status: "error",
        message: "Assignment failed",
        detail: err instanceof Error ? err.message : String(err),
        retry: () => assignMutation.mutate(actor),
      });
    },
  });

  const escalateMutation = useMutation({
    mutationFn: (payload: { target: string; reason: string }) =>
      runtime.incidents.escalate(tenantId, incidentId, payload),
    onMutate: () => {
      setFeedback({ status: "pending", message: "Escalating incident…" });
    },
    onSuccess: (_data, payload) => {
      setEscalateOpen(false);
      setFeedback({ status: "success", message: `Incident escalated to ${payload.target}` });
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
    },
    onError: (err, payload) => {
      setFeedback({
        status: "error",
        message: "Escalation failed",
        detail: err instanceof Error ? err.message : String(err),
        retry: () => escalateMutation.mutate(payload),
      });
    },
  });

  const linkDeploymentMutation = useMutation({
    mutationFn: (deploymentId: string) =>
      runtime.incidents.linkDeployment(tenantId, incidentId, deploymentId),
    onMutate: (deploymentId) => {
      setFeedback({ status: "pending", message: `Linking deployment ${deploymentId}…` });
    },
    onSuccess: (_data, deploymentId) => {
      setDeploymentIdText("");
      setFeedback({ status: "success", message: `Linked deployment ${deploymentId}` });
      queryClient.invalidateQueries({ queryKey: ["incident", tenantId, incidentId] });
    },
    onError: (err, deploymentId) => {
      setFeedback({
        status: "error",
        message: "Failed to link deployment",
        detail: err instanceof Error ? err.message : String(err),
        retry: () => linkDeploymentMutation.mutate(deploymentId),
      });
    },
  });

  const triggeredAtMs = data ? new Date(data.triggered_at).getTime() : 0;
  const resolvedAtMs = data?.resolved_at ? new Date(data.resolved_at).getTime() : null;

  const {
    data: topologyData,
    isLoading: topoLoading,
    isError: topoError,
    refetch: refetchTopo,
  } = useQuery({
    queryKey: ["topology-impact", tenantId, data?.impacted_service, triggeredAtMs, resolvedAtMs],
    queryFn: () => {
      if (!data?.impacted_service) {
        return Promise.resolve({ edges: [] });
      }
      return runtime.topology.get(tenantId, {
        service: data.impacted_service,
        from: Math.max(0, triggeredAtMs - 15 * 60_000),
        to: resolvedAtMs ?? Date.now(),
      });
    },
    enabled: !!data?.impacted_service,
  });

  if (isLoading) {
    return <LoadingState>Loading incident…</LoadingState>;
  }

  if (isError) {
    const errText = error instanceof Error ? error.message : String(error);
    if (/(?:401|403|404|unauthorized|forbidden|not found)/i.test(errText)) {
      return (
        <EmptyState
          data-testid="incident-withheld"
          title="Incident unavailable"
          description="This incident does not exist or you do not have permission to view it."
        />
      );
    }
    return (
      <ErrorState
        title="Failed to load incident"
        description="The incident details could not be retrieved."
        error={errText}
        onRetry={() => refetch()}
      />
    );
  }

  if (!data) {
    return (
      <EmptyState
        data-testid="incident-withheld"
        title="Incident unavailable"
        description="This incident does not exist or you do not have permission to view it."
      />
    );
  }

  const returnTo = readReturnContext();
  const trigMs = parseTimestampMs(data.triggered_at);
  const ackMs = parseTimestampMs(data.acknowledged_at);
  const resMs = parseTimestampMs(data.resolved_at);
  const durationLabel = formatElapsedMs(trigMs, resMs ?? (trigMs !== undefined ? Date.now() : undefined));
  const ttaLabel = formatElapsedMs(trigMs, ackMs);
  const ttrLabel = formatElapsedMs(trigMs, resMs);

  const visibleTimeline = [...data.timeline]
    .filter((ev) => {
      if (timelineCategory === "all") return true;
      if (timelineCategory === "notes") return ev.event_type === "comment";
      if (timelineCategory === "alerts") return LINKED_EVENT_TYPES.has(ev.event_type);
      return ev.event_type !== "comment" && !LINKED_EVENT_TYPES.has(ev.event_type);
    })
    .sort((a, b) => {
      const dt = (Date.parse(a.event_time) - Date.parse(b.event_time)) * (timelineNewestFirst ? -1 : 1);
      if (dt !== 0) return dt;
      return a.event_type.localeCompare(b.event_type) || a.actor.localeCompare(b.actor);
    });

  return (
    <section className="page-stack">
      <div className="page-header flex-wrap gap-3">
        <div>
          <div className="mb-1">
            {returnTo ? (
              (() => {
                const target = parsePathAndSearch(returnTo);
                return (
                  <Link
                    to={target.to}
                    search={target.search}
                    className="text-xs text-[var(--brand)] hover:underline"
                  >
                    ← Back to previous view
                  </Link>
                );
              })()
            ) : (
              <Link to="/incidents" className="text-xs text-[var(--brand)] hover:underline">
                ← All incidents
              </Link>
            )}
          </div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Incident</div>
          <h1>
            <CopyableText value={data.title} label="Copy incident title" />
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DataFreshness dataUpdatedAt={dataUpdatedAt} viewMode="live" />
          {canMutateIncidents && data.status === "triggered" && (
            <Button
              variant="secondary"
              disabled={acknowledgeMutation.isPending}
              onClick={() => acknowledgeMutation.mutate()}
            >
              {acknowledgeMutation.isPending ? "Acknowledging…" : "Acknowledge"}
            </Button>
          )}
          {canMutateIncidents && data.status !== "investigating" && data.status !== "resolved" && (
            <Button
              variant="secondary"
              disabled={statusMutation.isPending}
              onClick={() => statusMutation.mutate("investigating")}
            >
              Investigate
            </Button>
          )}
          {canMutateIncidents && data.status !== "mitigated" && data.status !== "resolved" && (
            <Button
              variant="secondary"
              disabled={statusMutation.isPending}
              onClick={() => statusMutation.mutate("mitigated")}
            >
              Mark mitigated
            </Button>
          )}
          {canMutateIncidents && data.status !== "resolved" && (
            <Button
              variant="secondary"
              disabled={escalateMutation.isPending}
              onClick={() => setEscalateOpen((prev) => !prev)}
            >
              {escalateMutation.isPending ? "Escalating…" : "Escalate"}
            </Button>
          )}
          {canMutateIncidents && data.status === "resolved" && (
            <Button
              variant="secondary"
              disabled={statusMutation.isPending}
              onClick={() => statusMutation.mutate("investigating")}
            >
              Reopen
            </Button>
          )}
          {canMutateIncidents && data.status !== "resolved" && (
            <Button
              variant="primary"
              disabled={resolveMutation.isPending}
              onClick={() => setConfirmResolveOpen(true)}
            >
              Resolve
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              const md = buildPostmortemMarkdown(data);
              const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement("a");
              anchor.href = url;
              anchor.download = `${data.incident_id}-postmortem.md`;
              anchor.click();
              URL.revokeObjectURL(url);
              setFeedback({ status: "success", message: "Postmortem exported" });
            }}
          >
            Export postmortem
          </Button>
          <Badge tone={severityColor(data.severity)}>{data.severity}</Badge>
          <Badge tone={statusColor(data.status)}>
            {data.status.charAt(0).toUpperCase() + data.status.slice(1)}
          </Badge>
        </div>
      </div>

      {escalateOpen && canMutateIncidents && data.status !== "resolved" && (
        <Panel>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              escalateMutation.mutate({
                target: escalateTarget.trim() || "secondary-oncall",
                reason: escalateReason.trim() || "Responder escalation",
              });
            }}
          >
            <label className="flex flex-col gap-1 text-xs">
              <span className="field-label">Escalation target</span>
              <Input
                type="text"
                aria-label="Escalation target"
                className="w-48"
                value={escalateTarget}
                onChange={(e) => setEscalateTarget(e.target.value)}
                disabled={escalateMutation.isPending}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs flex-1 min-w-48">
              <span className="field-label">Escalation reason</span>
              <Input
                type="text"
                aria-label="Escalation reason"
                value={escalateReason}
                onChange={(e) => setEscalateReason(e.target.value)}
                disabled={escalateMutation.isPending}
              />
            </label>
            <div className="flex items-center gap-2">
              <Button type="submit" variant="primary" disabled={escalateMutation.isPending}>
                Send escalation
              </Button>
              <Button type="button" variant="secondary" onClick={() => setEscalateOpen(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <ActionFeedback
        status={feedback.status}
        message={feedback.message}
        detail={feedback.detail}
        onRetry={feedback.retry}
        onDismiss={
          feedback.status === "success" || feedback.status === "error"
            ? () => setFeedback({ status: "idle", message: "" })
            : undefined
        }
      />

      <ConfirmDialog
        open={confirmResolveOpen}
        title="Resolve incident"
        description={`Resolve "${data.title}"?`}
        consequences="Resolving this incident marks it closed and stops active incident tracking. Ensure customer impact is mitigated before continuing."
        elevatedContext={
          isElevated ? { scope: elevation?.scope, justification: elevation?.justification } : null
        }
        confirmLabel="Confirm resolve"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={resolveMutation.isPending}
        onConfirm={() => resolveMutation.mutate()}
        onCancel={() => setConfirmResolveOpen(false)}
      />

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Incident response summary">
        <MetricCard label="Duration" value={durationLabel} tone="info" />
        <MetricCard label="Time to Acknowledge" value={ttaLabel} tone="info" />
        <MetricCard
          label="Time to Resolve"
          value={ttrLabel}
          tone={resMs !== undefined ? "good" : "neutral"}
        />
        <MetricCard label="Timeline Events" value={data.timeline.length} tone="info" />
      </section>

      <Panel>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <div className="field-label">Triggered</div>
            <div className="mt-1">{safeFormatTimestamp(data.triggered_at, format)}</div>
          </div>
          <div>
            <div className="field-label">Resolved</div>
            <div className="mt-1">{safeFormatTimestamp(data.resolved_at, format)}</div>
          </div>
          <div>
            <div className="field-label">Owner</div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {data.owner || data.acknowledged_by ? (
                <span>{data.owner ?? data.acknowledged_by}</span>
              ) : (
                <Badge tone={data.severity === "critical" ? "bad" : "neutral"}>Unassigned</Badge>
              )}
              {canMutateIncidents && data.status !== "resolved" && (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (assigneeText.trim()) assignMutation.mutate(assigneeText.trim());
                  }}
                >
                  <Input
                    type="text"
                    aria-label="Assign owner"
                    className="w-32"
                    placeholder="Assign owner…"
                    value={assigneeText}
                    onChange={(e) => setAssigneeText(e.target.value)}
                    disabled={assignMutation.isPending}
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={!assigneeText.trim() || assignMutation.isPending}
                  >
                    Assign
                  </Button>
                </form>
              )}
            </div>
          </div>
          <div>
            <div className="field-label">Impacted services</div>
            <div className="mt-1 flex flex-wrap gap-2">
              {(() => {
                const services = data.affected_services?.length
                  ? data.affected_services
                  : data.impacted_service
                    ? [data.impacted_service]
                    : [];
                return services.length > 0 ? (
                  services.map((svc) => (
                    <Link
                      key={svc}
                      to="/services/$serviceId"
                      params={{ serviceId: svc }}
                      search={(prev: RootSearch) => ({
                        ...prev,
                        from: parseTimestampMs(data.triggered_at) ?? prev.from,
                        to: parseTimestampMs(data.resolved_at) ?? prev.to,
                      })}
                      className="text-[var(--brand)] hover:underline"
                    >
                      {svc}
                    </Link>
                  ))
                ) : (
                  <span className="text-[var(--muted)]">Unknown</span>
                );
              })()}
            </div>
          </div>
          <div className="col-span-2">
            <div className="field-label">Related deployment</div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {data.related_deployment_id ? (
                <Badge tone="neutral">{data.related_deployment_id}</Badge>
              ) : (
                <span className="text-[var(--muted)]">None linked</span>
              )}
              {canMutateIncidents && data.status !== "resolved" && (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (deploymentIdText.trim()) {
                      linkDeploymentMutation.mutate(deploymentIdText.trim());
                    }
                  }}
                >
                  <Input
                    type="text"
                    aria-label="Deployment ID"
                    className="w-36"
                    placeholder="dep-123…"
                    value={deploymentIdText}
                    onChange={(e) => setDeploymentIdText(e.target.value)}
                    disabled={linkDeploymentMutation.isPending}
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={!deploymentIdText.trim() || linkDeploymentMutation.isPending}
                  >
                    Link deployment
                  </Button>
                </form>
              )}
            </div>
          </div>
          <div className="col-span-2">
            <div className="field-label">Business impact</div>
            <div className="mt-1" data-testid="incident-business-impact">
              {data.impact_summary?.trim() ? (
                <span>{data.impact_summary}</span>
              ) : (
                <span className="text-[var(--muted)]">Unknown</span>
              )}
            </div>
          </div>
          <div className="col-span-2">
            <div className="field-label">Escalation route</div>
            <div className="mt-1">
              {data.runbook_url ? (
                <a
                  href={data.runbook_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[var(--brand)] hover:underline"
                >
                  {data.runbook_url}
                </a>
              ) : (
                <span>Primary on-call escalation</span>
              )}
            </div>
          </div>
          {data.triggered_by_rule_id && (
            <div className="col-span-2">
              <div className="field-label">Triggered by rule</div>
              <div className="mt-1">
                <Link
                  to="/alerts/$ruleId"
                  params={{ ruleId: data.triggered_by_rule_id }}
                  className="text-[var(--brand)] hover:underline"
                >
                  {data.rule_name ?? data.triggered_by_rule_id}
                </Link>
              </div>
            </div>
          )}
        </div>
      </Panel>

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold m-0">Timeline</h3>
            <fieldset
              className="m-0 min-w-0 border-0 p-0 flex flex-wrap items-center gap-1"
              aria-label="Filter timeline events"
            >
              {(
                [
                  { id: "all", label: "All" },
                  { id: "notes", label: "Notes" },
                  { id: "status", label: "Status" },
                  { id: "alerts", label: "Alerts" },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setTimelineCategory(cat.id)}
                  className={[
                    "px-2 py-0.5 text-xs border rounded transition-colors",
                    timelineCategory === cat.id
                      ? "border-[var(--brand)] text-[var(--brand)] font-semibold"
                      : "border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]",
                  ].join(" ")}
                >
                  {cat.label}
                </button>
              ))}
            </fieldset>
            <Button
              variant="ghost"
              className="h-6 px-2 text-xs"
              onClick={() => setTimelineNewestFirst((prev) => !prev)}
            >
              {timelineNewestFirst ? "Newest first" : "Oldest first"}
            </Button>
          </div>
          {/* OBS-19-05: reviewers in different zones see which zone the times are shown in. */}
          <span className="text-xs text-[var(--muted)]" data-testid="timeline-time-zone">
            Times in {displayZone(format)}
          </span>
        </div>
        {canMutateIncidents && (
          <form
            className="mb-4 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (commentText.trim()) {
                commentMutation.mutate(commentText.trim());
              }
            }}
          >
            <Input
              type="text"
              aria-label="Add a timeline note or comment"
              className="flex-1"
              placeholder="Add a timeline note or comment..."
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              disabled={commentMutation.isPending}
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={!commentText.trim() || commentMutation.isPending}
            >
              Add Note
            </Button>
          </form>
        )}
        <div className="space-y-3">
          {visibleTimeline.map((event: IncidentEventItem & { clock_uncertain?: boolean }) => {
            const showLink = LINKED_EVENT_TYPES.has(event.event_type) && data.triggered_by_rule_id !== null;
            const parsedEventMs = Date.parse(event.event_time);
            const isoEventTime = Number.isFinite(parsedEventMs)
              ? new Date(parsedEventMs).toISOString()
              : undefined;
            const isClockUncertain =
              Boolean(event.clock_uncertain) ||
              (Number.isFinite(parsedEventMs) && parsedEventMs > Date.now() + 60_000);
            return (
              <div key={`${event.event_time}-${event.event_type}-${event.actor}`} className="flex gap-3">
                <div className="font-mono text-base leading-none text-[var(--muted)] w-4 flex-shrink-0">
                  {eventGlyph(event.event_type)}
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium capitalize">
                      {event.event_type.replace(/_/g, " ")}
                    </span>
                    <time
                      className="text-xs text-[var(--muted)]"
                      dateTime={isoEventTime}
                      title={isoEventTime ?? event.event_time}
                    >
                      {safeFormatTimestamp(event.event_time, format)}
                    </time>
                    {isClockUncertain && <Badge tone="warn">Clock uncertain</Badge>}
                  </div>
                  {event.message && <p className="text-sm text-[var(--muted)] mt-0.5">{event.message}</p>}
                  <div className="flex items-center gap-3">
                    <p className="text-xs text-[var(--muted)]">by {event.actor}</p>
                    {showLink && data.triggered_by_rule_id && (
                      <Link
                        to="/alerts/$ruleId"
                        params={{ ruleId: data.triggered_by_rule_id }}
                        className="text-xs text-[var(--brand)] hover:underline"
                      >
                        → View rule
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {visibleTimeline.length === 0 && <p className="text-sm text-[var(--muted)]">No timeline events.</p>}
        </div>
      </Panel>

      {(data.findings ?? []).length > 0 && (
        <Panel>
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold">Investigation Findings &amp; Cause Assessment</h3>
          </div>
          <div className="space-y-2.5" data-testid="incident-findings">
            {(data.findings ?? []).map((finding: IncidentFindingItem) => {
              const isConfirmed =
                finding.kind === "confirmed_cause" &&
                finding.verified === true &&
                (finding.evidence_refs?.length ?? 0) > 0;
              const tone = isConfirmed
                ? "good"
                : finding.kind === "observed_fact" || finding.kind === "relationship"
                  ? "neutral"
                  : "warn";
              const label = isConfirmed
                ? "Confirmed cause"
                : finding.kind === "observed_fact"
                  ? "Observed evidence"
                  : finding.kind === "relationship"
                    ? "Relationship"
                    : "Unverified hypothesis";
              return (
                <div
                  key={finding.id}
                  data-finding-kind={isConfirmed ? "confirmed_cause" : finding.kind}
                  data-finding-verified={String(isConfirmed)}
                  className="flex flex-col gap-1 rounded border border-[var(--border)] p-2.5 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{finding.title}</span>
                    <Badge tone={tone}>{label}</Badge>
                  </div>
                  {finding.summary && <p className="text-xs text-[var(--muted)]">{finding.summary}</p>}
                  {(finding.evidence_refs?.length ?? 0) > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
                      <span>Evidence:</span>
                      {(finding.evidence_refs ?? []).map((ref) => {
                        if (ref.startsWith("trace:")) {
                          const traceId = ref.slice("trace:".length);
                          return (
                            <Link
                              key={ref}
                              to="/traces/$traceId"
                              params={{ traceId }}
                              className="text-[var(--brand)] hover:underline font-mono"
                            >
                              {ref}
                            </Link>
                          );
                        }
                        if (ref.startsWith("log:")) {
                          return (
                            <Link
                              key={ref}
                              to="/logs"
                              search={(prev: RootSearch) => ({
                                ...prev,
                                service: data.impacted_service ?? prev.service,
                                from: parseTimestampMs(data.triggered_at) ?? prev.from,
                                to: parseTimestampMs(data.resolved_at) ?? prev.to,
                              })}
                              className="text-[var(--brand)] hover:underline font-mono"
                            >
                              {ref}
                            </Link>
                          );
                        }
                        if (ref.startsWith("metric:")) {
                          return (
                            <Link
                              key={ref}
                              to="/metrics"
                              search={(prev: RootSearch) => ({
                                ...prev,
                                service: data.impacted_service ?? prev.service,
                                from: parseTimestampMs(data.triggered_at) ?? prev.from,
                                to: parseTimestampMs(data.resolved_at) ?? prev.to,
                              })}
                              className="text-[var(--brand)] hover:underline font-mono"
                            >
                              {ref}
                            </Link>
                          );
                        }
                        return (
                          <span key={ref} className="font-mono">
                            {ref}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      {data.impacted_service && (
        <Panel>
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold">Impacted Services</h3>
              <CopyableText
                value={data.impacted_service}
                label="Copy impacted service"
                className="mt-0.5 text-xs text-[var(--muted)]"
              />
            </div>
            <div className="flex gap-3 text-xs">
              <Link
                to="/services/$serviceId"
                params={{ serviceId: data.impacted_service }}
                search={(prev: RootSearch) => ({
                  ...prev,
                  from: parseTimestampMs(data.triggered_at) ?? prev.from,
                  to: parseTimestampMs(data.resolved_at) ?? prev.to,
                })}
                className="text-[var(--brand)] hover:underline"
              >
                → Service Detail
              </Link>
              <Link
                to="/logs"
                search={(prev: RootSearch) => ({
                  ...prev,
                  service: data.impacted_service ?? prev.service,
                  from: parseTimestampMs(data.triggered_at) ?? prev.from,
                  to: parseTimestampMs(data.resolved_at) ?? prev.to,
                })}
                className="text-[var(--brand)] hover:underline"
              >
                → Observed Errors
              </Link>
              <Link
                to="/services"
                search={(prev: RootSearch) => ({
                  ...prev,
                  service: data.impacted_service ?? undefined,
                })}
                className="text-[var(--brand)] hover:underline"
              >
                → View in Topology
              </Link>
            </div>
          </div>
          {topoLoading ? (
            <LoadingState>Loading topology…</LoadingState>
          ) : topoError ? (
            <div className="flex items-center gap-3 text-sm text-[var(--muted)]">
              <span>Could not load topology data.</span>
              <Button variant="secondary" onClick={() => void refetchTopo()}>
                Retry
              </Button>
            </div>
          ) : (
            <div className="relative" style={{ height: 320 }}>
              {topoEdgePopover && (
                <div
                  className="absolute z-10 flex flex-col gap-1 rounded border border-[var(--border)] bg-[var(--surface)] p-2 text-xs shadow-md"
                  style={{ left: topoEdgePopover.x, top: topoEdgePopover.y }}
                >
                  <div className="font-semibold text-[var(--text-strong)]">
                    {topoEdgePopover.edge.caller} → {topoEdgePopover.edge.callee}
                  </div>
                  <Link
                    to="/traces"
                    search={{ service: topoEdgePopover.edge.caller }}
                    className="text-[var(--brand)] hover:underline"
                  >
                    View Traces
                  </Link>
                  <Link
                    to="/logs"
                    search={{ service: topoEdgePopover.edge.caller }}
                    className="text-[var(--brand)] hover:underline"
                  >
                    View Logs
                  </Link>
                </div>
              )}
              <TopologyMap
                edges={topologyData?.edges ?? []}
                allServices={Array.from(
                  new Set([
                    data.impacted_service,
                    ...(topologyData?.edges.flatMap((e) => [e.caller, e.callee]) ?? []),
                  ]),
                )}
                focusedService={selectedTopoService ?? data.impacted_service}
                onNodeClick={(svc) => {
                  setTopoEdgePopover(null);
                  setSelectedTopoService((prev) => (prev === svc ? null : svc));
                }}
                onEdgeClick={(edge, x, y) => setTopoEdgePopover({ edge, x, y })}
                onBackgroundClick={() => {
                  setTopoEdgePopover(null);
                  setSelectedTopoService(null);
                }}
              />
              {selectedTopoService && (
                <div
                  data-testid="incident-topology-selected"
                  className="mt-2 flex flex-wrap items-center gap-3 rounded border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-xs"
                >
                  <strong className="text-[var(--text-strong)]">{selectedTopoService}</strong>
                  <Link
                    to="/services/$serviceId"
                    params={{ serviceId: selectedTopoService }}
                    className="text-[var(--brand)] hover:underline"
                  >
                    Inspect service
                  </Link>
                  <Link
                    to="/traces"
                    search={{ service: selectedTopoService }}
                    className="text-[var(--brand)] hover:underline"
                  >
                    Traces
                  </Link>
                  <Link
                    to="/logs"
                    search={{ service: selectedTopoService }}
                    className="text-[var(--brand)] hover:underline"
                  >
                    Logs
                  </Link>
                </div>
              )}
              {(topologyData?.edges ?? []).length === 0 && (
                <p className="text-xs text-[var(--muted)] mt-2">
                  No observed call relationships during this incident.
                </p>
              )}
            </div>
          )}
        </Panel>
      )}
    </section>
  );
}
