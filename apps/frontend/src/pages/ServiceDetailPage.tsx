import { useEffect, useMemo, useRef } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import type { ResponseTimeHistoryResponse, ServiceSummary } from "../api/services";
import { getServiceReliabilityReport } from "../api/reliability";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/empty-state";
import { DataFreshness } from "../components/ui/data-freshness";
import { saveReturnContext, recordRecentEntry } from "../components/ScopeBar";
import { ErrorState } from "../components/ui/error-state";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { ErrorRateCell, LatencyCell } from "../components/ui/metric-cells";
import { Panel } from "../components/ui/panel";
import { StateLabel, type ServiceState } from "../components/ui/state";
import { TimeSeriesGraph, type TimeSeriesSeries } from "../components/ui/time-series-graph";
import { ServiceMetricsWorkspace } from "../features/metrics/ServiceMetricsWorkspace";
import { ServiceInfraPanel } from "../components/ServiceInfraPanel";
import { ServiceDeploymentsTab } from "../features/services/ServiceDeploymentsTab";
import { ServiceAlertsTab } from "../features/services/ServiceAlertsTab";
import { ServiceReliabilityTab } from "../features/services/ServiceReliabilityTab";
import { useGlobalDateRange } from "../hooks/useGlobalDateRange";
import { useReadonlyViewSubscription } from "../hooks/useReadonlyViewSubscription";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";
import { createStarterWorkbenchState, encodeWorkbenchState } from "../features/workbench/workbenchState";
import { deriveViewTimeRange, type ViewSubscriptionDefinition } from "../runtime/viewSubscriptionProtocol";
import { LogExplorer } from "./LogSearch";
import { TraceExplorer } from "./TraceSearch";

export default function ServiceDetailPage() {
  const { serviceId } = useParams({ strict: false });
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();
  // Every hook has to run on every render: this component previously returned
  // early when serviceId was missing, before useLocation/useGlobalDateRange/
  // useQuery, so the hook count changed between renders and React threw
  // "rendered fewer hooks than expected" as soon as serviceId appeared.
  const serviceName = serviceId ? decodeURIComponent(serviceId) : "";
  const location = useLocation();
  const activeTab = signalTabFromPath(location.pathname);
  const { fromMs, toMs } = useGlobalDateRange();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["service-summary", tenantId, serviceName, environment ?? "all", fromMs, toMs],
    queryFn: () =>
      runtime.services.summary(tenantId, serviceName, {
        environment: environment ?? undefined,
        from: fromMs,
        to: toMs,
      }),
    placeholderData: keepPreviousData,
    enabled: serviceId !== undefined,
  });

  if (!serviceId) {
    return <LoadingState>Loading service overview…</LoadingState>;
  }

  if (isLoading) {
    return <LoadingState>Loading service overview…</LoadingState>;
  }

  if (isError) {
    return (
      <section className="page-stack">
        <Link to="/services" className="secondary-link">
          Back to services
        </Link>
        <ErrorState
          title="Failed to load service summary"
          description={error instanceof Error ? error.message : "Could not load service overview."}
          onRetry={() => void refetch()}
        />
      </section>
    );
  }

  if (!data) {
    return (
      <section className="page-stack">
        <Link to="/services" className="secondary-link">
          Back to services
        </Link>
        <EmptyState title="Service not found" metadata={[serviceName]} />
      </section>
    );
  }

  return <ServiceDetailView service={data.service} activeTab={activeTab} fromMs={fromMs} toMs={toMs} />;
}

const UTC_MINUTE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

function formatUtcMinute(ms: number): string {
  const parts = UTC_MINUTE_FORMAT.formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function computeDelta<T>(buckets: T[] | undefined, getValue: (b: T) => number): number | undefined {
  if (!buckets || buckets.length < 4) return undefined;
  const half = Math.floor(buckets.length / 2);
  const prevAvg = buckets.slice(0, half).reduce((s, b) => s + getValue(b), 0) / half;
  const currAvg = buckets.slice(half).reduce((s, b) => s + getValue(b), 0) / (buckets.length - half);
  if (prevAvg === 0) return undefined;
  return (currAvg - prevAvg) / prevAvg;
}

function deriveServiceHealthState(service: ServiceSummary): ServiceState {
  if (service.error_rate >= 1.0) return "unavailable";
  if (service.slo_breaching || service.error_rate > 0.05 || service.p95_latency_ms > 500) {
    return "degraded";
  }
  return "normal";
}

function ServiceDetailView({
  service,
  activeTab,
  fromMs,
  toMs,
}: {
  service: ServiceSummary;
  activeTab: ServiceSignalTab;
  fromMs: number;
  toMs: number;
}) {
  const { tenantId, environment } = useTenantContext();
  const { preset } = useGlobalDateRange();
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const seenStatusSnapshotRef = useRef(false);

  const {
    data: historyData,
    isError: historyError,
    error: historyErr,
    refetch: refetchHistory,
    isFetching: isFetchingHistory,
    dataUpdatedAt,
  } = useQuery({
    queryKey: ["service-response-time", tenantId, service.service_name, environment ?? "all", fromMs, toMs],
    queryFn: () =>
      runtime.services.responseTimeHistory(tenantId, service.service_name, {
        environment: environment ?? undefined,
        from: fromMs,
        to: toMs,
        buckets: 60,
      }),
    retry: 1,
    placeholderData: keepPreviousData,
  });

  const viewTimeRange = useMemo(() => deriveViewTimeRange({ preset, fromMs, toMs }), [preset, fromMs, toMs]);
  const statusSubKey = useMemo(
    () => ["service-detail-status", tenantId, service.service_name, environment ?? "all"] as const,
    [tenantId, service.service_name, environment],
  );
  const watermarkSubKey = useMemo(
    () => ["service-detail-spans-watermark", tenantId, service.service_name] as const,
    [tenantId, service.service_name],
  );
  const subscriptionViews = useMemo<readonly ViewSubscriptionDefinition[]>(
    () => [
      {
        viewId: "service-detail-status",
        query: {
          kind: "service-status",
          ...(environment && environment !== "all" ? { environment } : {}),
        },
        timeRange: viewTimeRange,
        queryKey: statusSubKey,
        applyData: (_current, pushed) => {
          if (seenStatusSnapshotRef.current) {
            void queryClient.invalidateQueries({
              queryKey: ["service-summary", tenantId, service.service_name],
            });
            void queryClient.invalidateQueries({
              queryKey: ["deployments", tenantId, service.service_name],
            });
            void queryClient.invalidateQueries({
              queryKey: ["change-events", tenantId, service.service_name],
            });
          } else {
            seenStatusSnapshotRef.current = true;
          }
          return pushed;
        },
        applyDelta: (current, changes) => {
          if (changes.some((c) => c.key === service.service_name)) {
            void queryClient.invalidateQueries({
              queryKey: ["service-summary", tenantId, service.service_name],
            });
            void queryClient.invalidateQueries({
              queryKey: ["deployments", tenantId, service.service_name],
            });
          }
          return current ?? {};
        },
      },
      {
        viewId: "service-detail-spans-watermark",
        query: {
          kind: "telemetry-watermark",
          signal: "spans",
          service: service.service_name,
        },
        timeRange: viewTimeRange,
        queryKey: watermarkSubKey,
        applyData: (current, pushed) => {
          const prevWm =
            typeof (current as { watermark_unix_nano?: unknown } | undefined)?.watermark_unix_nano ===
            "number"
              ? (current as { watermark_unix_nano: number }).watermark_unix_nano
              : 0;
          const nextWm =
            typeof (pushed as { watermark_unix_nano?: unknown } | undefined)?.watermark_unix_nano === "number"
              ? (pushed as { watermark_unix_nano: number }).watermark_unix_nano
              : 0;
          if (nextWm > prevWm) {
            void queryClient.invalidateQueries({
              queryKey: ["service-summary", tenantId, service.service_name],
            });
            void queryClient.invalidateQueries({
              queryKey: ["service-response-time", tenantId, service.service_name],
            });
          }
          return pushed;
        },
      },
    ],
    [environment, viewTimeRange, statusSubKey, watermarkSubKey, queryClient, tenantId, service.service_name],
  );
  const { status: subscriptionStatusValue, lastUpdatedAt: subscriptionLastUpdatedAt } =
    useReadonlyViewSubscription({
      tenantId,
      views: subscriptionViews,
    });

  const { data: reliabilityData } = useQuery({
    queryKey: ["service-reliability-report", tenantId, service.service_name, environment, fromMs, toMs],
    queryFn: () =>
      getServiceReliabilityReport(tenantId, service.service_name, {
        environment: environment ?? undefined,
        from: fromMs,
        to: toMs,
      }),
    retry: false,
    placeholderData: keepPreviousData,
  });

  const { data: openIncidentsData } = useQuery({
    queryKey: ["service-open-incidents", tenantId, service.service_name],
    queryFn: () =>
      runtime.incidents ? runtime.incidents.list(tenantId, "open") : Promise.resolve({ items: [] }),
  });

  const { data: topologyData } = useQuery({
    queryKey: ["service-topology", tenantId, service.service_name, environment ?? "all", fromMs, toMs],
    queryFn: () =>
      runtime.topology?.get
        ? runtime.topology.get(tenantId, {
            service: service.service_name,
            environment: environment ?? undefined,
            from: fromMs,
            to: toMs,
          })
        : Promise.resolve({ edges: [] }),
    enabled: Boolean(runtime.topology?.get),
    placeholderData: keepPreviousData,
  });

  const { data: catalogServicesData } = useQuery({
    queryKey: ["service-catalog-match", tenantId, service.service_name],
    queryFn: () =>
      runtime.catalog?.services
        ? runtime.catalog.services(tenantId, 0, service.service_name)
        : Promise.resolve({ items: [], total: 0 }),
    enabled: Boolean(runtime.catalog?.services),
  });

  const catalogMatch = (catalogServicesData?.items ?? []).find(
    (item) => item.operational_name === service.service_name,
  );
  const reviewEnvClass =
    environment && (environment === "staging" || environment === "dev" || environment === "development")
      ? "non_production"
      : "production";
  const catalogMatchId = catalogMatch?.id ?? null;
  const { data: catalogReview } = useQuery({
    queryKey: ["service-catalog-review", tenantId, catalogMatchId, reviewEnvClass],
    queryFn: ({ signal }) => {
      if (!catalogMatchId) {
        throw new Error("Missing catalog service id");
      }
      return runtime.catalog.review(tenantId, catalogMatchId, reviewEnvClass, signal);
    },
    enabled: Boolean(catalogMatchId && runtime.catalog?.review),
    retry: false,
  });

  const workbenchState = useMemo(() => {
    const starter = createStarterWorkbenchState();
    const blocks = starter.blocks.map((block) =>
      block.signal === "traces" ? { ...block, draft: `service_name = ${service.service_name}` } : block,
    );
    return encodeWorkbenchState({ ...starter, activeBlockId: "traces", blocks });
  }, [service.service_name]);

  const upstreamEdges = (topologyData?.edges ?? []).filter((e) => e.callee === service.service_name);
  const downstreamEdges = (topologyData?.edges ?? []).filter((e) => e.caller === service.service_name);
  const relatedIncidents = (openIncidentsData?.items ?? []).filter((inc) => {
    const incService =
      (inc as { service_name?: string; impacted_service?: string }).service_name ??
      (inc as { impacted_service?: string }).impacted_service;
    if (incService) {
      return incService.toLowerCase() === service.service_name.toLowerCase();
    }
    return inc.title.toLowerCase().includes(service.service_name.toLowerCase());
  });
  useEffect(() => {
    recordRecentEntry({
      pathAndSearch: `/services/${encodeURIComponent(service.service_name)}`,
      label: `Service: ${service.service_name}`,
      kind: "service",
    });
  }, [service.service_name]);

  const latencyTargetSlo = (reliabilityData?.slos ?? []).find(
    (slo) => (slo as { sli_type?: string }).sli_type === "latency",
  ) as { target?: number; target_latency_ms?: number; description?: string } | undefined;
  const approvedLatencyTargetMs =
    latencyTargetSlo?.target_latency_ms ??
    (latencyTargetSlo?.target != null && latencyTargetSlo.target > 1 ? latencyTargetSlo.target : null);
  const catalogHealthState =
    catalogReview?.live && catalogReview.health?.state ? (catalogReview.health.state as ServiceState) : null;
  const serviceHealthState = catalogHealthState ?? deriveServiceHealthState(service);
  const hasErrorSeries = Boolean(historyData?.buckets?.some((b) => typeof b.error_rate === "number"));

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Service Overview</div>
          <div className="flex flex-wrap items-center gap-3">
            <h1>{service.service_name}</h1>
            <span data-testid="service-health-state">
              <StateLabel
                state={serviceHealthState}
                subject={catalogHealthState ? "Catalog health" : "Telemetry signal"}
                reason={
                  serviceHealthState === "unavailable"
                    ? "100% error rate"
                    : serviceHealthState === "degraded"
                      ? `p95 ${Math.round(service.p95_latency_ms)}ms / ${(service.error_rate * 100).toFixed(1)}% errors`
                      : undefined
                }
              />
            </span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <DataFreshness
            dataUpdatedAt={Math.max(dataUpdatedAt, subscriptionLastUpdatedAt ?? 0)}
            viewMode={subscriptionStatusValue === "paused" ? "historical" : "live"}
            subscriptionStatus={subscriptionStatusValue}
          />
          {catalogMatch && (
            <Link
              to="/catalog/services/$serviceId"
              params={{ serviceId: catalogMatch.id }}
              className="secondary-link"
            >
              Catalog record →
            </Link>
          )}
          <Link to="/workbench" search={{ state: workbenchState }} className="secondary-link">
            Ask in Workbench →
          </Link>
          <Link to="/services" className="secondary-link">
            Back to services
          </Link>
        </div>
      </div>

      <Panel>
        <div className="grid gap-3 lg:grid-cols-2">
          <div
            data-testid="responsiveness-assessment"
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <div>
              <div className="text-xs font-bold uppercase text-[var(--muted)]">
                Interaction Responsiveness
              </div>
              <div className="text-xs text-[var(--muted)]">
                Observed P95 latency:{" "}
                <strong className="text-[var(--text)]">{Math.round(service.p95_latency_ms)}ms</strong>
                {approvedLatencyTargetMs != null
                  ? ` vs approved target ${approvedLatencyTargetMs}ms`
                  : " · No approved latency target"}
              </div>
            </div>
            {approvedLatencyTargetMs == null ? (
              <Badge tone="neutral">Unassessed — no approved target</Badge>
            ) : service.p95_latency_ms > approvedLatencyTargetMs ? (
              <Badge tone="bad">
                Slow — breaching target ({Math.round(service.p95_latency_ms)}ms &gt; {approvedLatencyTargetMs}
                ms)
              </Badge>
            ) : (
              <Badge tone="good">
                Meeting expectation ({Math.round(service.p95_latency_ms)}ms ≤ {approvedLatencyTargetMs}ms)
              </Badge>
            )}
          </div>

          <div
            data-testid="related-context-panel"
            className="flex flex-wrap items-center justify-between gap-3 text-xs lg:border-l lg:border-[var(--border)] lg:pl-3"
          >
            <div>
              <div className="font-bold uppercase text-[var(--muted)]">Related Context &amp; Commitments</div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {relatedIncidents.length > 0 ? (
                  relatedIncidents.map((inc) => (
                    <Link
                      key={inc.incident_id}
                      to="/incidents/$incidentId"
                      params={{ incidentId: inc.incident_id }}
                      onClick={() => saveReturnContext(window.location.pathname + window.location.search)}
                      className="font-semibold text-[var(--bad)] underline"
                    >
                      Incident: {inc.title}
                    </Link>
                  ))
                ) : (
                  <Link to="/incidents" className="text-[var(--brand)] hover:underline">
                    View open incidents
                  </Link>
                )}
                <span aria-hidden="true">·</span>
                <Link
                  to="/services/$serviceId/reliability"
                  params={{ serviceId: service.service_name }}
                  className="text-[var(--brand)] hover:underline"
                >
                  SLOs ({reliabilityData?.slos?.length ?? 0}) —{" "}
                  {service.slo_breaching ? "Breaching" : "Meeting commitments"}
                </Link>
                <span aria-hidden="true">·</span>
                <Link
                  to="/services/$serviceId/deployments"
                  params={{ serviceId: service.service_name }}
                  className="text-[var(--brand)] hover:underline"
                >
                  Recent changes
                </Link>
                <span aria-hidden="true">·</span>
                <Link
                  to="/services"
                  search={{ view: "topology", focusService: service.service_name }}
                  className="text-[var(--brand)] hover:underline"
                >
                  Dependencies &amp; topology
                </Link>
                <span aria-hidden="true">·</span>
                <Link
                  to="/catalog"
                  search={{ view: "overview" }}
                  className="text-[var(--brand)] hover:underline"
                >
                  Customer journeys
                </Link>
              </div>
            </div>
          </div>
        </div>
      </Panel>

      <section
        className="grid grid-cols-[repeat(4,minmax(140px,1fr))] gap-3 max-[860px]:grid-cols-2 max-[560px]:grid-cols-1"
        aria-label="Service performance summary"
      >
        <MetricCard
          label="Request Rate"
          value={`${service.request_rate.toFixed(2)} rps`}
          tone="info"
          sparkline={historyData?.buckets?.map((b) => b.request_rate)}
          delta={computeDelta(historyData?.buckets, (b) => b.request_rate)}
          deltaPositiveTone="good"
        />
        <MetricCard
          label="Error Rate"
          value={`${(service.error_rate * 100).toFixed(2)}%`}
          tone={service.error_rate > 0.05 ? "bad" : service.error_rate > 0 ? "warn" : "good"}
          sparkline={hasErrorSeries ? historyData?.buckets?.map((b) => (b.error_rate ?? 0) * 100) : undefined}
          delta={hasErrorSeries ? computeDelta(historyData?.buckets, (b) => b.error_rate ?? 0) : undefined}
          deltaPositiveTone="bad"
        />
        <MetricCard
          label="P95 Latency"
          value={`${Math.round(service.p95_latency_ms)}ms`}
          tone={service.p95_latency_ms >= 500 ? "bad" : service.p95_latency_ms >= 100 ? "warn" : "good"}
          sparkline={historyData?.buckets?.map((b) => b.p95_ms)}
          delta={computeDelta(historyData?.buckets, (b) => b.p95_ms)}
          deltaPositiveTone="bad"
        />
        <MetricCard
          label="Active Alerts"
          value={String(service.active_alert_count)}
          tone={service.active_alert_count > 0 ? "warn" : "good"}
        />
      </section>

      <ResponseTimeGraphSection
        serviceName={service.service_name}
        fromMs={fromMs}
        toMs={toMs}
        approvedLatencyTargetMs={approvedLatencyTargetMs}
        historyData={historyData}
        historyError={historyError}
        historyErr={historyErr}
        refetchHistory={refetchHistory}
        isFetchingHistory={isFetchingHistory}
      />

      <Panel eyebrow="Topology" title="Upstream & Downstream Dependencies">
        <div data-testid="service-dependencies-panel" className="grid gap-4 md:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase text-[var(--muted)]">
              Upstream callers ({upstreamEdges.length})
            </h3>
            {upstreamEdges.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">No observed upstream callers in window.</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {upstreamEdges.map((edge) => (
                  <li
                    key={`${edge.caller}-${edge.callee}`}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-1"
                  >
                    <Link
                      to="/services/$serviceId"
                      params={{ serviceId: edge.caller }}
                      className="font-semibold text-[var(--brand)] hover:underline"
                    >
                      {edge.caller}
                    </Link>
                    <span className="flex items-center gap-3 text-[var(--muted)]">
                      <span>{edge.request_count} reqs</span>
                      <ErrorRateCell value={edge.error_rate} />
                      <LatencyCell valueMs={edge.p95_latency_ms} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-2 text-xs font-bold uppercase text-[var(--muted)]">
              Downstream dependencies ({downstreamEdges.length})
            </h3>
            {downstreamEdges.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">No observed downstream dependencies in window.</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {downstreamEdges.map((edge) => (
                  <li
                    key={`${edge.caller}-${edge.callee}`}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-1"
                  >
                    <Link
                      to="/services/$serviceId"
                      params={{ serviceId: edge.callee }}
                      className="font-semibold text-[var(--brand)] hover:underline"
                    >
                      {edge.callee}
                    </Link>
                    <span className="flex items-center gap-3 text-[var(--muted)]">
                      <span>{edge.request_count} reqs</span>
                      <ErrorRateCell value={edge.error_rate} />
                      <LatencyCell valueMs={edge.p95_latency_ms} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Panel>

      <ServiceSignalTabs serviceName={service.service_name} activeTab={activeTab} />
    </section>
  );
}

type ServiceSignalTab =
  | "reliability"
  | "logs"
  | "metrics"
  | "traces"
  | "infrastructure"
  | "deployments"
  | "alerts";

function signalTabFromPath(pathname: string): ServiceSignalTab {
  if (pathname.endsWith("/reliability")) return "reliability";
  if (pathname.endsWith("/metrics")) return "metrics";
  if (pathname.endsWith("/traces")) return "traces";
  if (pathname.endsWith("/infrastructure")) return "infrastructure";
  if (pathname.endsWith("/deployments")) return "deployments";
  if (pathname.endsWith("/alerts")) return "alerts";
  return "logs";
}

function ServiceSignalTabs({ serviceName, activeTab }: { serviceName: string; activeTab: ServiceSignalTab }) {
  const tabLinks = [
    { tab: "reliability" as const, label: "Reliability", to: "/services/$serviceId/reliability" },
    { tab: "logs" as const, label: "Logs", to: "/services/$serviceId/logs" },
    { tab: "metrics" as const, label: "Metrics", to: "/services/$serviceId/metrics" },
    { tab: "traces" as const, label: "Traces", to: "/services/$serviceId/traces" },
    { tab: "infrastructure" as const, label: "Infrastructure", to: "/services/$serviceId/infrastructure" },
    { tab: "deployments" as const, label: "Deployments", to: "/services/$serviceId/deployments" },
    { tab: "alerts" as const, label: "Alerts", to: "/services/$serviceId/alerts" },
  ];

  return (
    <Panel className="overflow-hidden">
      <nav className="modern-signal-tabs" aria-label="Service signals">
        {tabLinks.map((link) => (
          <Link
            key={link.tab}
            to={link.to}
            params={{ serviceId: serviceName }}
            className={activeTab === link.tab ? "modern-signal-tab active" : "modern-signal-tab"}
            aria-current={activeTab === link.tab ? "page" : undefined}
          >
            {link.label}
          </Link>
        ))}
      </nav>
      {activeTab === "logs" && <ServiceLogsTab serviceName={serviceName} />}
      {activeTab === "metrics" && (
        <ServiceMetricsWorkspace initialService={serviceName} lockedService showHeader={false} />
      )}
      {activeTab === "traces" && <ServiceTracesTab serviceName={serviceName} />}
      {activeTab === "infrastructure" && <ServiceInfraPanel serviceName={serviceName} />}
      {activeTab === "deployments" && <ServiceDeploymentsTab serviceName={serviceName} />}
      {activeTab === "reliability" && <ServiceReliabilityTab serviceName={serviceName} />}
      {activeTab === "alerts" && <ServiceAlertsTab serviceName={serviceName} />}
    </Panel>
  );
}

function ServiceLogsTab({ serviceName }: { serviceName: string }) {
  return (
    <LogExplorer
      initialService={serviceName}
      serviceName={serviceName}
      lockedService
      showHeader={false}
      showServiceColumn={false}
      showPromote={false}
      tableAriaLabel="Service logs"
    />
  );
}

function ServiceTracesTab({ serviceName }: { serviceName: string }) {
  return (
    <TraceExplorer
      initialService={serviceName}
      serviceName={serviceName}
      lockedService
      showHeader={false}
      showServiceColumn={false}
      showPromote={false}
      showFacets
      tableAriaLabel="Service traces"
    />
  );
}

function ResponseTimeGraphSection({
  serviceName,
  fromMs,
  toMs,
  approvedLatencyTargetMs,
  historyData,
  historyError,
  historyErr,
  refetchHistory,
  isFetchingHistory,
}: {
  serviceName: string;
  fromMs: number;
  toMs: number;
  approvedLatencyTargetMs: number | null;
  historyData: ResponseTimeHistoryResponse | undefined;
  historyError: boolean;
  historyErr: unknown;
  refetchHistory: () => Promise<unknown>;
  isFetchingHistory: boolean;
}) {
  const { preset, compareRange, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();
  const isPinned = preset === null;

  const { data: baselineData, isError: baselineError } = useQuery({
    queryKey: [
      "service-response-time-baseline",
      tenantId,
      serviceName,
      environment ?? "all",
      compareRange?.fromMs ?? null,
      compareRange?.toMs ?? null,
    ],
    queryFn: () => {
      if (!compareRange) {
        throw new Error("Missing compare range");
      }
      return runtime.services.responseTimeHistory(tenantId, serviceName, {
        environment: environment ?? undefined,
        from: compareRange.fromMs,
        to: compareRange.toMs,
        buckets: 60,
      });
    },
    enabled: Boolean(compareRange),
    placeholderData: keepPreviousData,
  });

  const { data: deploymentData } = useQuery({
    queryKey: ["deployments", tenantId, serviceName, environment ?? "all", fromMs, toMs],
    queryFn: () =>
      runtime.deployments.list(tenantId, {
        service_name: serviceName,
        environment: environment ?? undefined,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 20,
      }),
    retry: 1,
    placeholderData: keepPreviousData,
  });

  const { data: changeEventData } = useQuery({
    queryKey: ["change-events", tenantId, serviceName, environment ?? "all", fromMs, toMs],
    queryFn: () =>
      runtime.changeEvents.list(tenantId, {
        service_name: serviceName,
        environment: environment ?? undefined,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 20,
      }),
    retry: 1,
    placeholderData: keepPreviousData,
  });

  if (historyError) {
    return (
      <ErrorState
        title="Failed to load response time history"
        description="Latency and request-rate series could not be retrieved for this period."
        error={historyErr instanceof Error ? historyErr.message : String(historyErr)}
        onRetry={() => refetchHistory()}
      />
    );
  }

  if (!historyData?.buckets?.length) {
    return (
      <EmptyState
        compact
        title="No response-time traffic in this window"
        description="Latency, throughput, and error rate charts appear once spans arrive in this range."
      />
    );
  }

  const p95Series: TimeSeriesSeries = {
    key: "p95",
    label: "P95",
    color: "var(--ds-color-data-series-1)",
    aggregation: "p95",
    unit: "ms",
    formatY: (v) => `${Math.round(v)}ms`,
    points: historyData.buckets.map((b) => ({ timestampMs: b.start_ms, value: b.p95_ms })),
  };

  const p50Series: TimeSeriesSeries = {
    key: "p50",
    label: "P50",
    color: "var(--ds-color-data-series-2)",
    aggregation: "p50",
    unit: "ms",
    formatY: (v) => `${Math.round(v)}ms`,
    points: historyData.buckets.map((b) => ({ timestampMs: b.start_ms, value: b.p50_ms })),
  };

  const isMissingBucket = (b: { request_rate: number; p50_ms: number; p95_ms: number }) =>
    b.request_rate === 0 && b.p50_ms === 0 && b.p95_ms === 0;

  const rateSeries: TimeSeriesSeries = {
    key: "request_rate",
    label: "Req/s",
    color: "var(--ds-color-data-series-3)",
    dashed: true,
    aggregation: "rate",
    unit: "rps",
    formatY: (v) => `${v.toFixed(1)} rps`,
    points: historyData.buckets.map((b) => ({
      timestampMs: b.start_ms,
      value: isMissingBucket(b) ? null : b.request_rate,
    })),
  };

  const hasErrorSeries = historyData.buckets.some((b) => typeof b.error_rate === "number");
  const errorSeries: TimeSeriesSeries = {
    key: "error_rate",
    label: "Error %",
    color: "var(--bad)",
    aggregation: "rate",
    unit: "%",
    formatY: (v) => `${v.toFixed(2)}%`,
    points: historyData.buckets.map((b) => ({
      timestampMs: b.start_ms,
      value: isMissingBucket(b) ? null : (b.error_rate ?? 0) * 100,
    })),
  };

  const responseTimeSeries: TimeSeriesSeries[] = [p95Series, p50Series];
  const throughputSeries: TimeSeriesSeries[] = [rateSeries];
  if (compareRange && baselineData?.buckets?.length) {
    const offsetMs = fromMs - compareRange.fromMs;
    responseTimeSeries.push({
      key: "p95_baseline",
      label: "P95 Baseline",
      color: "var(--ds-color-data-series-1)",
      dashed: true,
      aggregation: "p95",
      unit: "ms",
      formatY: (v) => `${Math.round(v)}ms`,
      points: baselineData.buckets.map((b) => ({
        timestampMs: b.start_ms + offsetMs,
        value: b.p95_ms,
      })),
    });
    throughputSeries.push({
      key: "request_rate_baseline",
      label: "Req/s Baseline",
      color: "var(--ds-color-data-series-3)",
      dashed: true,
      aggregation: "rate",
      unit: "rps",
      formatY: (v) => `${v.toFixed(1)} rps`,
      points: baselineData.buckets.map((b) => ({
        timestampMs: b.start_ms + offsetMs,
        value: isMissingBucket(b) ? null : b.request_rate,
      })),
    });
  }

  const observedBuckets = historyData.buckets.filter((b) => b.request_rate > 0).length;
  const totalBuckets = historyData.buckets.length;
  const partialCoverage = observedBuckets < totalBuckets;

  const currentSpan = toMs - fromMs;
  const baselineSpan = compareRange ? compareRange.toMs - compareRange.fromMs : currentSpan;
  const lengthMismatch = Boolean(compareRange && Math.abs(baselineSpan - currentSpan) > 1000);
  const baselineObserved = baselineData?.buckets?.filter((b) => b.request_rate > 0).length ?? 0;
  const baselineTotal = baselineData?.buckets?.length ?? 0;
  const baselineMissingData = Boolean(
    compareRange && (baselineError || baselineTotal === 0 || baselineObserved < baselineTotal),
  );

  return (
    <div className="grid gap-1.5">
      <div
        data-testid="service-histogram-disclosure"
        className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]"
      >
        <span>
          Evaluated period: <strong className="text-[var(--text)]">{formatUtcMinute(fromMs)}</strong>
          {" – "}
          <strong className="text-[var(--text)]">{formatUtcMinute(toMs)} UTC</strong>
          {" · "}
          Environment: <strong className="text-[var(--text)]">{environment ?? "All environments"}</strong>
        </span>
        <div className="flex items-center gap-2">
          <span className={partialCoverage ? "font-semibold text-[var(--warn)]" : undefined}>
            {partialCoverage
              ? `Partial coverage: ${observedBuckets} of ${totalBuckets} intervals contain observed traffic (missing demand shown as gaps)`
              : `Full interval coverage (${totalBuckets} intervals)`}
          </span>
          {isPinned && (
            <span role="status" className="inline-flex items-center gap-2">
              <span>Inspection pinned</span>
              <Button variant="secondary" onClick={() => void refetchHistory()} disabled={isFetchingHistory}>
                {isFetchingHistory ? "Refreshing…" : "Refresh now"}
              </Button>
            </span>
          )}
        </div>
      </div>
      {compareRange && (
        <div
          data-testid="baseline-comparison-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-xs text-[var(--muted)]"
        >
          <span>
            Baseline ({compareRange.mode}):{" "}
            <strong className="text-[var(--text)]">
              {formatUtcMinute(compareRange.fromMs)}–{formatUtcMinute(compareRange.toMs)} UTC
            </strong>
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {lengthMismatch && (
              <span className="font-semibold text-[var(--warn)]">
                Period length differs ({Math.round(currentSpan / 60_000)}m vs{" "}
                {Math.round(baselineSpan / 60_000)}m)
              </span>
            )}
            {baselineMissingData && (
              <span className="font-semibold text-[var(--warn)]">
                {baselineError
                  ? "Baseline data unavailable"
                  : baselineTotal === 0
                    ? "Baseline has missing data (no intervals)"
                    : `Baseline has missing data (${baselineObserved} of ${baselineTotal} intervals observed)`}
              </span>
            )}
          </div>
        </div>
      )}
      <TimeSeriesGraph
        series={responseTimeSeries}
        deploymentMarkers={deploymentData?.items ?? []}
        changeEvents={changeEventData?.items ?? []}
        referenceLines={
          approvedLatencyTargetMs != null
            ? [{ value: approvedLatencyTargetMs, label: `Target ${approvedLatencyTargetMs}ms` }]
            : []
        }
        rangeStartMs={fromMs}
        rangeEndMs={toMs}
        eyebrow="Performance"
        title="Response Time"
        ariaLabel="Service response time graph"
        onRangeSelect={setCustomRange}
        isZoomed={isPinned}
        onResetZoom={clearCustomRange}
      />
      <TimeSeriesGraph
        series={throughputSeries}
        deploymentMarkers={deploymentData?.items ?? []}
        changeEvents={changeEventData?.items ?? []}
        rangeStartMs={fromMs}
        rangeEndMs={toMs}
        eyebrow="Performance"
        title="Throughput"
        ariaLabel="Service throughput graph"
        onRangeSelect={setCustomRange}
        isZoomed={isPinned}
        onResetZoom={clearCustomRange}
      />
      {hasErrorSeries && (
        <TimeSeriesGraph
          series={[errorSeries]}
          deploymentMarkers={deploymentData?.items ?? []}
          changeEvents={changeEventData?.items ?? []}
          rangeStartMs={fromMs}
          rangeEndMs={toMs}
          eyebrow="Reliability"
          title="Error Rate"
          ariaLabel="Service error rate graph"
          onRangeSelect={setCustomRange}
          isZoomed={isPinned}
          onResetZoom={clearCustomRange}
        />
      )}
    </div>
  );
}
