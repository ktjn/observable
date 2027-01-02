import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { DataFreshness } from "../../components/ui/data-freshness";
import { Input } from "../../components/ui/input";
import { MetricCard } from "../../components/ui/metric-card";
import { LoadingState } from "../../components/ui/loading-state";
import { ErrorState } from "../../components/ui/error-state";
import { Panel } from "../../components/ui/panel";
import { Select, SelectOption } from "../../components/ui/select";
import { TablePanel } from "../../components/ui/table-panel";
import { CopyableText } from "../../components/ui/copy-button";
import { useAuth } from "../../hooks/useAuth";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useTenantSwitch } from "../../hooks/useTenantSwitch";
import { useRuntime } from "../../hooks/useRuntime";
import { HttpTransportError } from "../../runtime/httpTransport";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { AdminSurfaceNav } from "./AdminSurfaceNav";
import {
  buildUsageReportCsv,
  formatCompactCount,
  formatInterval,
  isTenantAdminRole,
  roleLabel,
  roleTone,
} from "./admin-utils";

type BillingPeriodOption = "global" | "24h" | "7d" | "30d" | "mtd";

export function BillingReportPage() {
  const { tenantId, tenantName, environment } = useTenantContext();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const switchToTenant = useTenantSwitch();
  const { fromMs, toMs } = useGlobalDateRange();
  const { format } = useTimeDisplay();
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriodOption>("global");
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [newTenantName, setNewTenantName] = useState("");
  const [createTenantError, setCreateTenantError] = useState<string | null>(null);
  const [createdTenant, setCreatedTenant] = useState<{ id: string; name: string } | null>(null);

  const createTenantMutation = useMutation({
    mutationFn: (name: string) => runtime.tenants.create({ name }),
    onSuccess: (created) => {
      setNewTenantName("");
      setCreateTenantError(null);
      setCreatedTenant({ id: created.id, name: created.name });
      void queryClient.invalidateQueries({ queryKey: ["tenants"] });
      void queryClient.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (err: unknown) => {
      setCreatedTenant(null);
      const status = err instanceof HttpTransportError ? err.status : undefined;
      if (status === 409) {
        setCreateTenantError("A tenant with that name already exists.");
      } else if (status === 422) {
        setCreateTenantError("Tenant name must be 1–64 characters.");
      } else if (status === 403) {
        setCreateTenantError("Tenant admin role required.");
      } else {
        setCreateTenantError("Failed to create tenant.");
      }
    },
  });

  const { periodFromMs, periodToMs } = useMemo(() => {
    if (billingPeriod === "global") {
      return { periodFromMs: fromMs, periodToMs: toMs };
    }
    const now = Date.now();
    if (billingPeriod === "24h") return { periodFromMs: now - 86_400_000, periodToMs: now };
    if (billingPeriod === "7d") return { periodFromMs: now - 7 * 86_400_000, periodToMs: now };
    if (billingPeriod === "30d") return { periodFromMs: now - 30 * 86_400_000, periodToMs: now };
    const startOfMonth = new Date(now);
    startOfMonth.setUTCDate(1);
    startOfMonth.setUTCHours(0, 0, 0, 0);
    return { periodFromMs: startOfMonth.getTime(), periodToMs: now };
  }, [billingPeriod, fromMs, toMs]);

  const { data: meData } = useAuth();

  const { data: tenantsData } = useQuery({
    queryKey: ["tenants"],
    queryFn: () => runtime.tenants.list(),
    retry: false,
  });

  const { data: environmentsData } = useQuery({
    queryKey: ["environments", tenantId],
    queryFn: () => runtime.tenants.listEnvironments(tenantId),
    enabled: !!tenantId,
    retry: false,
  });

  const memberships = meData?.tenants ?? [];
  const currentMembership = memberships.find((membership) => membership.tenant_id === tenantId);
  const tenantNameById = new Map((tenantsData?.tenants ?? []).map((tenant) => [tenant.id, tenant.name]));
  const environments = environmentsData?.environments ?? [];
  const usageTenantId = currentMembership?.tenant_id ?? tenantId;

  const { data, dataUpdatedAt, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ["tenant-usage-report", usageTenantId, periodFromMs, periodToMs],
    queryFn: () => runtime.usage.report(usageTenantId, { from: periodFromMs, to: periodToMs }),
    enabled: !!meData,
    retry: false,
    placeholderData: keepPreviousData,
  });

  if (!meData) {
    return <LoadingState>Loading admin console…</LoadingState>;
  }

  const telemetry = data?.telemetry_summary;
  const control = data?.control_plane_summary;
  const totalVolume = telemetry ? telemetry.spans + telemetry.logs + telemetry.metric_points : 0;

  function handleExportCsv() {
    if (!data) return;
    const csv = buildUsageReportCsv(data);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `usage-report-${usageTenantId}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setExportNote("Usage report exported");
  }

  return (
    <section className="page-stack">
      <div className="page-header flex-wrap gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Administration</div>
          <div className="flex flex-wrap items-center gap-3">
            <h1>Admin Console</h1>
            <DataFreshness dataUpdatedAt={dataUpdatedAt} />
          </div>
          <p className="mt-2 max-w-3xl text-sm text-[var(--muted)]">
            Read-only tenant context, RBAC scope, and usage summary for the selected workspace. Selected
            environment: {environment ?? "All envs"}. Billing interval:{" "}
            {formatInterval(periodFromMs, periodToMs, format)}.{" "}
            <Link to="/admin/identity" className="text-[var(--brand)] hover:underline">
              Identity provider settings →
            </Link>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Billing period"
            value={billingPeriod}
            onChange={(e) => setBillingPeriod(e.target.value as BillingPeriodOption)}
            className="w-auto"
          >
            <SelectOption value="global">Global range</SelectOption>
            <SelectOption value="24h">Last 24h</SelectOption>
            <SelectOption value="7d">Last 7d</SelectOption>
            <SelectOption value="30d">Last 30d</SelectOption>
            <SelectOption value="mtd">Month to date</SelectOption>
          </Select>
          <Button variant="secondary" disabled={isFetching} onClick={() => void refetch()}>
            {isFetching ? "Refreshing…" : "Refresh"}
          </Button>
          <Button variant="secondary" disabled={!data} onClick={handleExportCsv}>
            Export CSV
          </Button>
        </div>
      </div>

      {exportNote && (
        <p className="text-xs font-medium text-[var(--good)]" role="status">
          {exportNote}
        </p>
      )}

      <AdminSurfaceNav />

      <Panel title="Tenant context" eyebrow="Workspace">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard label="Tenant" value={tenantName} tone="info" />
          <MetricCard label="Environment" value={environment ?? "All envs"} tone="info" />
          <MetricCard label="Accessible tenants" value={memberships.length} tone="info" />
          <MetricCard
            label="Current role"
            value={roleLabel(currentMembership?.role)}
            tone={isTenantAdminRole(currentMembership?.role) ? "good" : "info"}
          />
        </div>
      </Panel>

      <Panel title="Tenant access" eyebrow="RBAC">
        <TablePanel>
          <table className="min-w-full border-collapse text-left text-sm">
            <thead className="bg-[var(--surface-subtle)] text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Tenant
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Role
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Scope
                </th>
              </tr>
            </thead>
            <tbody>
              {memberships.map((membership) => {
                const tenantNameForId = tenantNameById.get(membership.tenant_id) ?? membership.tenant_id;
                const isCurrentTenant = membership.tenant_id === tenantId;

                return (
                  <tr
                    key={membership.tenant_id}
                    className={isCurrentTenant ? "bg-[var(--surface-subtle)]/60" : undefined}
                  >
                    <td className="px-3 py-2 font-medium text-[var(--text-strong)]">
                      {tenantNameForId}
                      {isCurrentTenant && (
                        <span className="ml-2 text-[11px] uppercase tracking-wide text-[var(--muted)]">
                          current
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={roleTone(membership.role)}>{roleLabel(membership.role)}</Badge>
                    </td>
                    <td className="px-3 py-2 text-[var(--muted)]">
                      <CopyableText value={membership.tenant_id} label="Copy tenant id" mono />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TablePanel>
        <div className="mt-3 text-xs text-[var(--muted)]">
          {environments.length} environment{environments.length === 1 ? "" : "s"} available in the selected
          tenant.
        </div>
        {isTenantAdminRole(currentMembership?.role) && (
          <div className="mt-4 border-t border-[var(--border)] pt-4">
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = newTenantName.trim();
                if (!trimmed) {
                  setCreateTenantError("Tenant name must be 1–64 characters.");
                  return;
                }
                setCreateTenantError(null);
                setCreatedTenant(null);
                createTenantMutation.mutate(trimmed);
              }}
            >
              <Input
                aria-label="New tenant name"
                placeholder="e.g. home"
                value={newTenantName}
                onChange={(e) => setNewTenantName(e.target.value)}
                className="w-60"
              />
              <Button type="submit" disabled={createTenantMutation.isPending}>
                {createTenantMutation.isPending ? "Creating…" : "Create tenant"}
              </Button>
            </form>
            {createTenantError && (
              <p className="mt-2 text-xs text-[var(--danger)]" role="alert">
                {createTenantError}
              </p>
            )}
            {createdTenant && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" role="status">
                <span className="font-medium text-[var(--good)]">Tenant {createdTenant.name} created.</span>
                <Button variant="secondary" onClick={() => void switchToTenant(createdTenant)}>
                  Switch to {createdTenant.name}
                </Button>
              </div>
            )}
          </div>
        )}
      </Panel>

      <Panel title="Environment scope" eyebrow="Discovery">
        <div className="flex flex-wrap gap-2">
          {environments.map((entry) => (
            <Badge key={entry.environment} tone={entry.environment === environment ? "good" : "neutral"}>
              {entry.environment}
            </Badge>
          ))}
          {environments.length === 0 && (
            <span className="text-sm text-[var(--muted)]">
              No environments returned for the selected tenant.
            </span>
          )}
        </div>
      </Panel>

      {isError && !data && (
        <ErrorState
          title="Usage report unavailable"
          description="Failed to load the tenant usage report. Quota, usage, and telemetry-volume panels are unavailable."
          onRetry={() => refetch()}
        />
      )}

      {isLoading && <LoadingState>Loading usage report…</LoadingState>}

      {data && telemetry && control && (
        <>
          <Panel title="Quota posture" eyebrow="Limits & Retention">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard
                label="Retention window"
                value={data.retention_days != null ? `${data.retention_days} days` : "—"}
                tone="info"
              />
              <MetricCard
                label="Ingest quota"
                value={data.ingest_quota_per_sec != null ? `${data.ingest_quota_per_sec} req/s` : "—"}
                tone="info"
              />
              <MetricCard
                label="Active metric series"
                value={formatCompactCount(telemetry.active_metric_series ?? telemetry.metric_series_created)}
                tone="info"
              />
              <MetricCard
                label="Token operations"
                value={formatCompactCount(control.token_operations ?? 0)}
                tone="info"
              />
            </div>
            {totalVolume > 0 && (
              <section className="mt-4 space-y-1.5" aria-label="Telemetry mix breakdown">
                <div className="flex justify-between text-xs text-[var(--muted)]">
                  <span>Telemetry mix ({formatCompactCount(totalVolume)} events)</span>
                  <span>
                    Spans {Math.round((telemetry.spans / totalVolume) * 100)}% · Logs{" "}
                    {Math.round((telemetry.logs / totalVolume) * 100)}% · Metrics{" "}
                    {Math.round((telemetry.metric_points / totalVolume) * 100)}%
                  </span>
                </div>
                <div className="flex h-2 w-full overflow-hidden rounded bg-[var(--surface-inset)]">
                  <div
                    className="bg-[var(--brand)]"
                    style={{ width: `${(telemetry.spans / totalVolume) * 100}%` }}
                  />
                  <div
                    className="bg-[var(--good)]"
                    style={{ width: `${(telemetry.logs / totalVolume) * 100}%` }}
                  />
                  <div
                    className="bg-[var(--warn)]"
                    style={{ width: `${(telemetry.metric_points / totalVolume) * 100}%` }}
                  />
                </div>
              </section>
            )}
          </Panel>

          <Panel title="Usage summary" eyebrow={`Tenant: ${tenantName}`}>
            <section
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
              aria-label="Usage summary"
            >
              <MetricCard
                label="Cost index"
                value={formatCompactCount(data.estimated_cost_index)}
                tone="info"
              />
              <MetricCard label="Query reads" value={formatCompactCount(control.query_reads)} tone="info" />
              <MetricCard
                label="Credential checks"
                value={formatCompactCount(control.credential_checks)}
                tone="info"
              />
              <MetricCard
                label="Metric series"
                value={formatCompactCount(telemetry.metric_series_created)}
                tone="info"
              />
            </section>
          </Panel>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title="Telemetry volume" eyebrow="Hot-path data" className="h-full">
              <section className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Telemetry volume">
                <MetricCard label="Spans" value={formatCompactCount(telemetry.spans)} tone="info" />
                <MetricCard label="Logs" value={formatCompactCount(telemetry.logs)} tone="info" />
                <MetricCard
                  label="Metric points"
                  value={formatCompactCount(telemetry.metric_points)}
                  tone="info"
                />
                <MetricCard
                  label="Metric series created"
                  value={formatCompactCount(telemetry.metric_series_created)}
                  tone="info"
                />
              </section>
            </Panel>

            <Panel title="Control-plane activity" eyebrow="Tenant work" className="h-full">
              <section className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Control-plane activity">
                <MetricCard label="Query reads" value={formatCompactCount(control.query_reads)} tone="info" />
                <MetricCard label="Query rows" value={formatCompactCount(control.query_rows)} tone="info" />
                <MetricCard
                  label="Credential checks"
                  value={formatCompactCount(control.credential_checks)}
                  tone="info"
                />
                <MetricCard
                  label="Credential allowances"
                  value={formatCompactCount(control.credential_allows)}
                  tone={control.credential_allows > 0 ? "good" : "info"}
                />
                <MetricCard
                  label="Credential denials"
                  value={formatCompactCount(control.credential_denies)}
                  tone={control.credential_denies > 0 ? "warn" : "good"}
                />
              </section>
            </Panel>
          </div>

          {telemetry.top_cardinality_metrics && telemetry.top_cardinality_metrics.length > 0 && (
            <Panel title="Cardinality diagnostics" eyebrow="Top metric series">
              <TablePanel>
                <table className="min-w-full border-collapse text-left text-sm">
                  <thead className="bg-[var(--surface-subtle)] text-[var(--muted)]">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-semibold">
                        Metric name
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold text-right">
                        Active series
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {telemetry.top_cardinality_metrics.map((item) => (
                      <tr key={item.metric_name}>
                        <td className="px-3 py-2 font-mono text-xs text-[var(--text-strong)]">
                          {item.metric_name}
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-[var(--text)]">
                          {item.series_count}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TablePanel>
            </Panel>
          )}
        </>
      )}
    </section>
  );
}
