import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ChangeEvent, ChangeEventType } from "../../api/changeEvents";
import type { DeploymentMarker } from "../../api/deployments";
import { useRuntime } from "../../hooks/useRuntime";
import { useGlobalServiceFilter } from "../../hooks/useGlobalServiceFilter";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { EmptyState } from "../../components/ui/empty-state";
import { ErrorState } from "../../components/ui/error-state";
import { Histogram, type HistogramBucket } from "../../components/ui/histogram";
import { LoadingState } from "../../components/ui/loading-state";
import { Select, SelectOption } from "../../components/ui/select";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { useTenantContext } from "../../hooks/useTenantContext";
import { useTimeDisplay } from "../../lib/timeDisplay";
import { formatBucketLabel } from "../../utils/formatBucketLabel";
import { formatTimestamp } from "../../utils/formatTimestamp";
import { MetricCard } from "../../components/ui/metric-card";

const EVENT_TYPES: ChangeEventType[] = ["config_change", "feature_flag", "migration", "incident", "other"];

type TimelineItem = {
  id: string;
  title: string;
  description: string | null;
  kind: ChangeEventType | "deployment";
  service_name: string | null;
  environment: string;
  occurred_at: string;
  source: string | null;
  created_by: string | null;
  metadata: Record<string, unknown> | null;
};

function eventTypeTone(kind: TimelineItem["kind"]): "good" | "bad" | "warn" | "info" {
  switch (kind) {
    case "incident":
      return "bad";
    case "deployment":
      return "good";
    case "feature_flag":
      return "info";
    case "migration":
      return "warn";
    default:
      return "info";
  }
}

function deploymentToItem(dep: DeploymentMarker): TimelineItem {
  return {
    id: `dep:${dep.deployment_id}`,
    title: `Deploy ${dep.service_version} (${dep.status})`,
    description: dep.commit_sha ? `Commit ${dep.commit_sha}` : null,
    kind: "deployment",
    service_name: dep.service_name,
    environment: dep.environment,
    occurred_at: dep.started_at,
    source: "deployment",
    created_by: dep.deployed_by,
    metadata: dep.metadata,
  };
}

function buildEventHistogram(
  items: TimelineItem[],
  fromMs: number,
  toMs: number,
): HistogramBucket<"Events">[] {
  const bucketCount = 24;
  const span = Math.max(1, toMs - fromMs);
  const step = span / bucketCount;
  const buckets: HistogramBucket<"Events">[] = Array.from({ length: bucketCount }, (_, i) => ({
    startMs: fromMs + i * step,
    endMs: fromMs + (i + 1) * step,
    total: 0,
    categories: { Events: 0 },
  }));
  for (const item of items) {
    const ms = new Date(item.occurred_at).getTime();
    if (!Number.isFinite(ms)) continue;
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ms - fromMs) / step)));
    buckets[idx].total += 1;
    buckets[idx].categories.Events += 1;
  }
  return buckets;
}

export default function ChangeEventsPage() {
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();
  const { fromMs, toMs, preset, setCustomRange, clearCustomRange } = useGlobalDateRange();
  const { service: globalService } = useGlobalServiceFilter();
  const { format } = useTimeDisplay();

  const [serviceFilter, setServiceFilter] = useState(globalService ?? "");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<ChangeEventType | "all">("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [includeDeployments, setIncludeDeployments] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    setServiceFilter(globalService ?? "");
  }, [globalService]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim().toLowerCase());
    }, 200);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [
      "change-events-explorer",
      tenantId,
      environment ?? "all",
      fromMs,
      toMs,
      serviceFilter,
      typeFilter,
    ],
    queryFn: () =>
      runtime.changeEvents.list(tenantId, {
        service_name: serviceFilter || undefined,
        environment: environment ?? undefined,
        event_type: typeFilter === "all" ? undefined : typeFilter,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 200,
      }),
    placeholderData: keepPreviousData,
  });

  const deployQuery = useQuery({
    queryKey: ["change-events-deployments", tenantId, environment ?? "all", fromMs, toMs, serviceFilter],
    queryFn: () =>
      runtime.deployments.list(tenantId, {
        service_name: serviceFilter || undefined,
        environment: environment ?? undefined,
        start_time: new Date(fromMs).toISOString(),
        end_time: new Date(toMs).toISOString(),
        limit: 100,
      }),
    enabled: includeDeployments && typeof runtime.deployments?.list === "function",
    placeholderData: keepPreviousData,
  });

  const combinedItems = useMemo<TimelineItem[]>(() => {
    const changeItems: TimelineItem[] = (data?.items ?? []).map((ev: ChangeEvent) => ({
      id: ev.change_event_id,
      title: ev.title,
      description: ev.description,
      kind: ev.event_type,
      service_name: ev.service_name,
      environment: ev.environment,
      occurred_at: ev.occurred_at,
      source: ev.source,
      created_by: ev.created_by,
      metadata: ev.metadata,
    }));
    const deployItems = includeDeployments ? (deployQuery.data?.items ?? []).map(deploymentToItem) : [];
    return [...changeItems, ...deployItems].sort(
      (a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime(),
    );
  }, [data, includeDeployments, deployQuery.data]);

  const sources = useMemo(
    () => [...new Set(combinedItems.map((i) => i.source).filter((s): s is string => Boolean(s)))].sort(),
    [combinedItems],
  );

  const visibleItems = useMemo(() => {
    return combinedItems.filter((item) => {
      if (sourceFilter !== "all" && item.source !== sourceFilter) return false;
      if (debouncedSearch) {
        const hay =
          `${item.title} ${item.description ?? ""} ${item.service_name ?? ""} ${item.source ?? ""}`.toLowerCase();
        if (!hay.includes(debouncedSearch)) return false;
      }
      return true;
    });
  }, [combinedItems, sourceFilter, debouncedSearch]);

  const histogramBuckets = useMemo(
    () => buildEventHistogram(visibleItems, fromMs, toMs),
    [visibleItems, fromMs, toMs],
  );
  const selectedItem = visibleItems.find((i) => i.id === selectedId) ?? null;

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Explorer</div>
          <h1>Change Events</h1>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search events…"
          aria-label="Search change events"
          className="min-w-[200px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--brand)] focus:outline-none"
        />
        <input
          type="search"
          value={serviceFilter}
          onChange={(e) => setServiceFilter(e.target.value)}
          placeholder="Filter by service…"
          aria-label="Filter by service"
          className="min-w-[160px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--brand)] focus:outline-none"
        />
        <Select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as ChangeEventType | "all")}
          aria-label="Filter by event type"
          className="max-w-[160px]"
        >
          <SelectOption value="all">All types</SelectOption>
          {EVENT_TYPES.map((t) => (
            <SelectOption key={t} value={t}>
              {t}
            </SelectOption>
          ))}
        </Select>
        <Select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          aria-label="Filter by source"
          className="max-w-[160px]"
        >
          <SelectOption value="all">All sources</SelectOption>
          {sources.map((src) => (
            <SelectOption key={src} value={src}>
              {src}
            </SelectOption>
          ))}
        </Select>
        <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text)] cursor-pointer">
          <input
            type="checkbox"
            checked={includeDeployments}
            onChange={(e) => setIncludeDeployments(e.target.checked)}
          />
          Include deployments
        </label>
      </div>

      {isLoading ? (
        <LoadingState>Loading change events…</LoadingState>
      ) : error ? (
        <ErrorState
          title="Failed to load change events"
          description={String(error)}
          onRetry={() => void refetch()}
        />
      ) : (
        <>
          <Histogram
            buckets={histogramBuckets}
            categoryOrder={["Events"]}
            categoryColors={{ Events: "fill-[var(--brand)]" }}
            format={(ms) => formatBucketLabel(ms, format)}
            onRangeSelect={setCustomRange}
            onResetZoom={clearCustomRange}
            selectedRange={preset === null ? { fromMs, toMs } : undefined}
            ariaLabel="Change events timeline"
            title="Event timeline"
            subtitle="Changes & deployments"
          />

          <section
            className="grid gap-3"
            style={{ gridTemplateColumns: "repeat(3, minmax(100px, 1fr))" }}
            aria-label="Change events summary"
          >
            <MetricCard label="Total Events" value={String(visibleItems.length)} tone="info" />
            <MetricCard
              label="Config Changes"
              value={String(visibleItems.filter((e) => e.kind === "config_change").length)}
              tone="info"
            />
            <MetricCard
              label="Incidents"
              value={String(visibleItems.filter((e) => e.kind === "incident").length)}
              tone={visibleItems.some((e) => e.kind === "incident") ? "bad" : "good"}
            />
          </section>

          {visibleItems.length === 0 ? (
            <EmptyState
              title="No change events found"
              description="No change events match the current filters and time range."
            />
          ) : (
            <div className="flex items-start gap-4 max-[900px]:flex-col">
              <div className="flex-1 min-w-0 overflow-x-auto">
                <table className="w-full text-sm" aria-label="Change events">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="pb-2 pr-4">Title</th>
                      <th className="pb-2 pr-4">Type</th>
                      <th className="pb-2 pr-4">Service</th>
                      <th className="pb-2 pr-4">Environment</th>
                      <th className="pb-2 pr-4">Occurred</th>
                      <th className="pb-2 pr-4">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((ev) => (
                      <tr
                        key={ev.id}
                        onClick={() => setSelectedId((prev) => (prev === ev.id ? null : ev.id))}
                        className={`modern-table-row cursor-pointer ${
                          selectedId === ev.id ? "bg-[var(--surface-subtle)]" : ""
                        }`}
                      >
                        <td className="py-2 pr-4">
                          <div className="font-semibold text-[var(--text-strong)]">{ev.title}</div>
                          {ev.description && (
                            <div className="text-xs text-[var(--muted)]">{ev.description}</div>
                          )}
                        </td>
                        <td className="py-2 pr-4">
                          <Badge tone={eventTypeTone(ev.kind)}>{ev.kind}</Badge>
                        </td>
                        <td
                          className="py-2 pr-4"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {ev.service_name ? (
                            <Link
                              to="/services/$serviceId"
                              params={{ serviceId: ev.service_name }}
                              className="text-[var(--brand)] hover:underline"
                            >
                              {ev.service_name}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="py-2 pr-4">{ev.environment}</td>
                        <td className="py-2 pr-4 text-[var(--muted)]">
                          {formatTimestamp(new Date(ev.occurred_at).getTime() * 1_000_000, format)}
                        </td>
                        <td className="py-2 pr-4 text-[var(--muted)]">{ev.source ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {selectedItem && (
                <aside
                  aria-label="Selected change event"
                  className="w-[320px] shrink-0 border border-[var(--border)] bg-[var(--surface)] p-4 max-[900px]:w-full"
                >
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold uppercase text-[var(--muted)]">
                        {selectedItem.kind}
                      </div>
                      <h2 className="m-0 text-sm font-bold text-[var(--text-strong)]">
                        {selectedItem.title}
                      </h2>
                    </div>
                    <Button
                      variant="secondary"
                      className="min-h-7 px-2 text-xs"
                      onClick={() => setSelectedId(null)}
                    >
                      Close
                    </Button>
                  </div>
                  <dl className="grid grid-cols-[90px_1fr] gap-x-2 gap-y-1.5 text-xs">
                    <dt className="text-[var(--muted)]">Service</dt>
                    <dd className="m-0">{selectedItem.service_name ?? "—"}</dd>
                    <dt className="text-[var(--muted)]">Environment</dt>
                    <dd className="m-0">{selectedItem.environment}</dd>
                    <dt className="text-[var(--muted)]">Actor</dt>
                    <dd className="m-0">{selectedItem.created_by ?? "—"}</dd>
                    <dt className="text-[var(--muted)]">Source</dt>
                    <dd className="m-0">{selectedItem.source ?? "—"}</dd>
                    <dt className="text-[var(--muted)]">Occurred</dt>
                    <dd className="m-0">
                      {formatTimestamp(new Date(selectedItem.occurred_at).getTime() * 1_000_000, format)}
                    </dd>
                  </dl>
                  {selectedItem.description && (
                    <p className="mt-3 text-xs text-[var(--text)]">{selectedItem.description}</p>
                  )}
                  {selectedItem.metadata && (
                    <pre className="mt-3 max-h-48 overflow-auto border border-[var(--border)] bg-[var(--surface-inset)] p-2 font-mono text-[11px]">
                      {JSON.stringify(selectedItem.metadata, null, 2)}
                    </pre>
                  )}
                </aside>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
