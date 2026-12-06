import { useEffect, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { CommandPalette as DesignedCommandPalette } from "@ktjn/designed-react";
import type { CommandPaletteItem } from "@ktjn/designed-react";
import type { RuntimeApi } from "../../runtime/types";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  tenantId?: string;
  runtime?: RuntimeApi;
}

interface NavResult {
  type: "nav";
  label: string;
  path: string;
}

interface TraceResult {
  type: "trace";
  traceId: string;
}

interface ServiceResult {
  type: "service";
  id: string;
  label: string;
  path: string;
}

interface IncidentResult {
  type: "incident";
  id: string;
  title: string;
}

interface ResourceResult {
  type: "resource";
  category: "Dashboard" | "Alert" | "Infra";
  id: string;
  label: string;
  path: string;
}

type Result = NavResult | TraceResult | ServiceResult | IncidentResult | ResourceResult;

const PAGE_ENTRIES: NavResult[] = [
  { type: "nav", label: "Home", path: "/" },
  { type: "nav", label: "Getting Started", path: "/getting-started" },
  { type: "nav", label: "Service Health", path: "/catalog?view=overview" },
  { type: "nav", label: "Services", path: "/services" },
  { type: "nav", label: "Customer Experience", path: "/services?focus=experience" },
  { type: "nav", label: "Reporting", path: "/catalog?view=review" },
  { type: "nav", label: "Catalog", path: "/catalog" },
  { type: "nav", label: "Investigation", path: "/traces" },
  { type: "nav", label: "Traces", path: "/traces" },
  { type: "nav", label: "Compare Traces", path: "/traces/compare" },
  { type: "nav", label: "Logs", path: "/logs" },
  { type: "nav", label: "Metrics", path: "/metrics" },
  { type: "nav", label: "Infrastructure", path: "/infrastructure" },
  { type: "nav", label: "Alerts & SLOs", path: "/alerts" },
  { type: "nav", label: "Incidents", path: "/incidents" },
  { type: "nav", label: "Dashboards", path: "/dashboards" },
  { type: "nav", label: "Change Events", path: "/change-events" },
  { type: "nav", label: "Query Workbench", path: "/workbench" },
  { type: "nav", label: "Admin", path: "/admin" },
  { type: "nav", label: "Admin Members", path: "/admin/members" },
  { type: "nav", label: "Fleet Management", path: "/admin/fleet" },
  { type: "nav", label: "Identity Settings", path: "/admin/identity" },
  { type: "nav", label: "Ingest Setup", path: "/setup" },
  { type: "nav", label: "LLM Setup", path: "/setup/llm" },
  { type: "nav", label: "API Tokens", path: "/setup/tokens" },
];

const TRACE_ID_RE = /^[0-9a-f]{16,32}$/i;

function getResults(
  query: string,
  services: ServiceResult[],
  incidents: SearchableIncidentResult[],
  resources: ResourceResult[],
): Result[] {
  const q = query.trim();

  if (q === "") {
    return PAGE_ENTRIES;
  }

  const lower = q.toLowerCase();
  const matchedIncidents = incidents.filter(
    (inc) => inc.incident_id_matches(lower) || inc.title.toLowerCase().includes(lower),
  );
  const matchedServices = services.filter((svc) => svc.label.toLowerCase().includes(lower));
  const matchedResources = resources.filter((res) => res.label.toLowerCase().includes(lower));
  const matchedPages: Result[] = PAGE_ENTRIES.filter((e) => e.label.toLowerCase().includes(lower));

  const results: Result[] = [
    ...matchedServices.slice(0, 8),
    ...matchedIncidents.slice(0, 8),
    ...matchedResources.slice(0, 12),
    ...matchedPages,
  ];

  if (TRACE_ID_RE.test(q) && matchedIncidents.length === 0) {
    results.unshift({ type: "trace", traceId: q });
  }

  return results;
}

interface SearchableIncidentResult extends IncidentResult {
  incident_id_matches: (lowerQuery: string) => boolean;
}

function resultLabel(result: Result): string {
  if (result.type === "nav" || result.type === "service" || result.type === "resource") {
    return result.label;
  }
  if (result.type === "incident") return `Incident: ${result.title} (${result.id})`;
  return `Go to trace: ${result.traceId}`;
}

function resultCategory(result: Result): string {
  if (result.type === "nav") return "Page";
  if (result.type === "service") return "Service";
  if (result.type === "incident") return "Incident";
  if (result.type === "resource") return result.category;
  return "Trace";
}

function resultKey(result: Result): string {
  if (result.type === "nav") return `nav-${result.label}-${result.path}`;
  if (result.type === "service") return `svc-${result.id}`;
  if (result.type === "incident") return `inc-${result.id}`;
  if (result.type === "resource") return `res-${result.category}-${result.id}`;
  return `trace-${result.traceId}`;
}

interface PaletteItem extends CommandPaletteItem {
  category: string;
  result: Result;
}

export function CommandPalette({ open, onClose, tenantId, runtime }: CommandPaletteProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [serviceResults, setServiceResults] = useState<ServiceResult[]>([]);
  const [incidentResults, setIncidentResults] = useState<SearchableIncidentResult[]>([]);
  const [resourceResults, setResourceResults] = useState<ResourceResult[]>([]);

  useEffect(() => {
    if (!open || !runtime || !tenantId) return;
    const ac = new AbortController();
    setIsSearching(true);

    Promise.allSettled([
      runtime.catalog?.services
        ? runtime.catalog.services(tenantId, 0, "", ac.signal)
        : Promise.resolve(null),
      runtime.services?.list ? runtime.services.list(tenantId, {}) : Promise.resolve(null),
      runtime.incidents?.list ? runtime.incidents.list(tenantId) : Promise.resolve(null),
      runtime.dashboards?.list ? runtime.dashboards.list(tenantId) : Promise.resolve(null),
      runtime.alerts?.list ? runtime.alerts.list(tenantId) : Promise.resolve(null),
      runtime.infrastructure?.list ? runtime.infrastructure.list(tenantId, {}) : Promise.resolve(null),
    ]).then(([catRes, svcRes, incRes, dashRes, alertRes, infraRes]) => {
      if (ac.signal.aborted) return;
      const catItems =
        catRes.status === "fulfilled" && Array.isArray(catRes.value?.items) ? catRes.value.items : [];
      const rtItems =
        svcRes.status === "fulfilled" && Array.isArray(svcRes.value?.items) ? svcRes.value.items : [];
      const incItems =
        incRes.status === "fulfilled" && Array.isArray(incRes.value?.items) ? incRes.value.items : [];
      const dashItems =
        dashRes.status === "fulfilled" && Array.isArray(dashRes.value?.items) ? dashRes.value.items : [];
      const alertItems =
        alertRes.status === "fulfilled" && Array.isArray(alertRes.value?.items) ? alertRes.value.items : [];
      const infraItems =
        infraRes.status === "fulfilled" && Array.isArray(infraRes.value?.items) ? infraRes.value.items : [];

      setServiceResults([
        ...catItems.map((svc) => ({
          type: "service" as const,
          id: svc.id,
          label: `Service: ${svc.business_name} (${svc.operational_name}, ${svc.domain})`,
          path: `/catalog/services/${svc.id}`,
        })),
        ...rtItems.map((svc) => ({
          type: "service" as const,
          id: `rt-${svc.service_name}`,
          label: `Service: ${svc.service_name}`,
          path: `/services/${svc.service_name}`,
        })),
      ]);
      setIncidentResults(
        incItems.map((inc) => ({
          type: "incident" as const,
          id: inc.incident_id,
          title: inc.title,
          incident_id_matches: (lowerQuery: string) => inc.incident_id.toLowerCase().includes(lowerQuery),
        })),
      );
      setResourceResults([
        ...dashItems.map((d) => ({
          type: "resource" as const,
          category: "Dashboard" as const,
          id: d.dashboard_id,
          label: `Dashboard: ${d.name}`,
          path: `/dashboards/${d.dashboard_id}`,
        })),
        ...alertItems.map((a) => ({
          type: "resource" as const,
          category: "Alert" as const,
          id: a.rule_id,
          label: `Alert: ${a.name}`,
          path: `/alerts/${a.rule_id}`,
        })),
        ...infraItems.map((e) => ({
          type: "resource" as const,
          category: "Infra" as const,
          id: `${e.entity_type}-${e.entity_id}`,
          label: `Infra: ${e.display_name} (${e.entity_type})`,
          path: `/infrastructure/${e.entity_type}/${encodeURIComponent(e.entity_id)}`,
        })),
      ]);
      setIsSearching(false);
    });

    return () => ac.abort();
  }, [open, runtime, tenantId]);

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const results = getResults(query, serviceResults, incidentResults, resourceResults);
  const items: PaletteItem[] = results.map((result) => ({
    id: resultKey(result),
    label: resultLabel(result),
    category: resultCategory(result),
    result,
  }));

  function activate(result: Result) {
    if (result.type === "nav" || result.type === "service" || result.type === "resource") {
      router.navigate({ to: result.path });
    } else if (result.type === "incident") {
      router.navigate({ to: `/incidents/${result.id}` });
    } else {
      router.navigate({ to: `/traces/${result.traceId}` });
    }
  }

  return (
    <DesignedCommandPalette
      items={items}
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      query={query}
      onQueryChange={setQuery}
      filter={null}
      renderItem={(item) => (
        <div className="flex w-full items-center justify-between gap-2">
          <span>{item.label}</span>
          <span className="text-[10px] uppercase tracking-wide text-[var(--muted)]">{item.category}</span>
        </div>
      )}
      onSelect={(item) => activate(item.result)}
      title="Command palette"
      placeholder="Search services, incidents, dashboards, alerts, pages, or trace IDs…"
      searchLabel="Search services, incidents, pages, or trace IDs"
      emptyMessage={isSearching ? "Searching…" : "No results"}
    />
  );
}
