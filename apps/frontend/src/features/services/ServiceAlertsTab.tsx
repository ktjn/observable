import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { AlertRuleItem } from "../../api/alerts";
import type { IncidentItem } from "../../api/incidents";
import { saveReturnContext } from "../../components/ScopeBar";
import { Badge } from "../../components/ui/badge";
import { ErrorState } from "../../components/ui/error-state";
import { LoadingState } from "../../components/ui/loading-state";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useRuntime } from "../../hooks/useRuntime";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatTimestamp } from "../../utils/formatTimestamp";

function severityTone(severity: string): "bad" | "warn" | "neutral" {
  switch (severity) {
    case "critical":
      return "bad";
    case "high":
    case "warning":
      return "warn";
    default:
      return "neutral";
  }
}

function statusTone(status: string): "bad" | "warn" | "good" | "neutral" {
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

function ruleMatchesService(rule: AlertRuleItem, targetService: string): boolean {
  const lower = targetService.toLowerCase();
  if (rule.service_name) {
    return rule.service_name.toLowerCase() === lower;
  }
  return rule.name.toLowerCase().includes(lower) || rule.metric_name.toLowerCase().includes(lower);
}

function incidentMatchesService(
  incident: IncidentItem,
  targetService: string,
  matchingRuleIds: Set<string>,
): boolean {
  const lower = targetService.toLowerCase();
  const extended = incident as IncidentItem & {
    service_name?: string;
    impacted_service?: string;
    affected_services?: string[];
  };
  if (extended.service_name) {
    return extended.service_name.toLowerCase() === lower;
  }
  if (extended.impacted_service) {
    return extended.impacted_service.toLowerCase() === lower;
  }
  if (extended.affected_services?.length) {
    return extended.affected_services.some((s) => s.toLowerCase() === lower);
  }
  if (incident.triggered_by_rule_id && matchingRuleIds.has(incident.triggered_by_rule_id)) {
    return true;
  }
  return incident.title.toLowerCase().includes(lower);
}

export function ServiceAlertsTab({ serviceName }: { serviceName?: string }) {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const { format } = useTimeDisplay();

  const {
    data: rulesData,
    isLoading: rulesLoading,
    isError: rulesError,
    error: rulesErr,
    refetch: refetchRules,
  } = useQuery({
    queryKey: ["alert-rules", tenantId],
    queryFn: () => runtime.alerts.list(tenantId),
  });

  const {
    data: incidentsData,
    isLoading: incidentsLoading,
    isError: incidentsError,
    error: incidentsErr,
    refetch: refetchIncidents,
  } = useQuery({
    queryKey: ["incidents", tenantId],
    queryFn: () => runtime.incidents.list(tenantId),
  });

  const allRules = rulesData?.items ?? [];
  const scopedRules = serviceName ? allRules.filter((r) => ruleMatchesService(r, serviceName)) : allRules;
  const sortedRules = [...scopedRules].sort((a, b) => {
    const firingA = a.firing || a.state === "active" ? 1 : 0;
    const firingB = b.firing || b.state === "active" ? 1 : 0;
    return firingB - firingA || a.name.localeCompare(b.name);
  });
  const matchingRuleIds = new Set(scopedRules.map((r) => r.rule_id));
  const firingRules = sortedRules.filter((r: AlertRuleItem) => r.firing || r.state === "active");

  const allIncidents = incidentsData?.items ?? [];
  const openIncidents = allIncidents.filter((i: IncidentItem) => {
    if (i.status === "resolved") return false;
    return serviceName ? incidentMatchesService(i, serviceName, matchingRuleIds) : true;
  });

  return (
    <div className="space-y-6 p-4">
      <section aria-label="Firing alert rules">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Firing Alert Rules</h3>
          {!rulesLoading && !rulesError && (
            <span className="text-xs text-[var(--muted)]">
              {firingRules.length > 0 ? `${firingRules.length} firing` : "No firing rules."}
            </span>
          )}
        </div>
        {rulesLoading ? (
          <LoadingState>Loading alert rules…</LoadingState>
        ) : rulesError ? (
          <ErrorState
            title="Failed to load alert rules"
            description={rulesErr instanceof Error ? rulesErr.message : undefined}
            onRetry={() => refetchRules()}
          />
        ) : sortedRules.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No alert rules configured.</p>
        ) : (
          <table className="w-full text-sm" aria-label="Service alert rules table">
            <thead>
              <tr className="border-b text-left">
                <th className="pb-2 pr-4">Name</th>
                <th className="pb-2 pr-4">State</th>
                <th className="pb-2 pr-4">Metric</th>
                <th className="pb-2 pr-4">Severity</th>
                <th className="pb-2 pr-4">Last Fired</th>
              </tr>
            </thead>
            <tbody>
              {sortedRules.map((rule) => {
                const isFiring = Boolean(rule.firing || rule.state === "active");
                return (
                  <tr
                    key={rule.rule_id}
                    className={
                      isFiring ? "modern-table-row border-l-2 border-l-[var(--bad)]" : "modern-table-row"
                    }
                  >
                    <td className="py-2 pr-4 font-medium">
                      <Link
                        to="/alerts/$ruleId"
                        params={{ ruleId: rule.rule_id }}
                        className="hover:underline"
                      >
                        {rule.name}
                      </Link>
                    </td>
                    <td className="py-2 pr-4">
                      <Badge tone={isFiring ? "bad" : rule.silenced ? "warn" : "good"}>
                        {isFiring ? "Firing" : rule.silenced ? "Silenced" : "OK"}
                      </Badge>
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs text-[var(--muted)]">{rule.metric_name}</td>
                    <td className="py-2 pr-4">
                      <Badge tone={severityTone(rule.severity)}>{rule.severity}</Badge>
                    </td>
                    <td className="py-2 pr-4 text-[var(--muted)]">
                      {rule.last_fired_at
                        ? formatTimestamp(new Date(rule.last_fired_at).getTime() * 1_000_000, format)
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section aria-label="Open incidents">
        <h3 className="mb-3 text-sm font-semibold">Open Incidents</h3>
        {incidentsLoading ? (
          <LoadingState>Loading incidents…</LoadingState>
        ) : incidentsError ? (
          <ErrorState
            title="Failed to load incidents"
            description={incidentsErr instanceof Error ? incidentsErr.message : undefined}
            onRetry={() => refetchIncidents()}
          />
        ) : openIncidents.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No open incidents.</p>
        ) : (
          <table className="w-full text-sm" aria-label="Open incidents table">
            <thead>
              <tr className="border-b text-left">
                <th className="pb-2 pr-4">Title</th>
                <th className="pb-2 pr-4">Severity</th>
                <th className="pb-2 pr-4">Status</th>
                <th className="pb-2 pr-4">Triggered</th>
              </tr>
            </thead>
            <tbody>
              {openIncidents.map((incident) => (
                <tr key={incident.incident_id} className="modern-table-row border-l-2 border-l-[var(--bad)]">
                  <td className="py-2 pr-4">
                    <Link
                      to="/incidents/$incidentId"
                      params={{ incidentId: incident.incident_id }}
                      onClick={() => saveReturnContext(window.location.pathname + window.location.search)}
                      className="font-medium hover:underline"
                    >
                      {incident.title}
                    </Link>
                  </td>
                  <td className="py-2 pr-4">
                    <Badge tone={severityTone(incident.severity)}>{incident.severity}</Badge>
                  </td>
                  <td className="py-2 pr-4">
                    <Badge tone={statusTone(incident.status)}>{incident.status}</Badge>
                  </td>
                  <td className="py-2 pr-4 text-[var(--muted)]">
                    {formatTimestamp(new Date(incident.triggered_at).getTime() * 1_000_000, format)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
