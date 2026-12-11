/** biome-ignore-all lint/correctness/useJsxKeyInIterable: the JSX in these
 * `cells` arrays is not rendered as a list. CatalogTable destructures each row
 * and wraps every cell in its own `<td key={headings[index]}>`, so these nodes
 * are element children, not array members, and React requires no key on them.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog } from "@ktjn/designed-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Select, SelectOption } from "../../components/ui/select";
import { useRuntime } from "../../hooks/useRuntime";
import { useTenantContext } from "../../hooks/useTenantContext";
import { catalogPageSize, type EnvironmentClass } from "../../runtime/catalogContract";
import {
  CatalogPagination,
  CatalogResult,
  CatalogTable,
  CatalogTimestamp,
  CoverageLabel,
  downloadCsv,
  EnvironmentClassPicker,
  ExpectationLabel,
  labelOf,
  OperationalServiceLink,
  ProviderLink,
  reasonOf,
  ServiceLink,
  useCatalogQuery,
} from "./catalogUi";
import { catalogViews, validateCatalogSearch } from "./module";
import { ServiceOverview } from "./ServiceOverview";
import { ConfidenceNotice, FreshnessNote, StateLabel } from "../../components/ui/state";
import { classLabels } from "./catalogUi";

const route = getRouteApi("/catalog");

export default function CatalogPage() {
  const { view, q, env, accountable } = route.useSearch();
  const sharedContext = {
    ...(env === "non_production" ? { env } : {}),
    ...(accountable ? { accountable: true } : {}),
  };
  return (
    <div className="grid min-w-0 gap-4">
      <header>
        <h1 className="m-0 text-2xl font-bold">Service catalog</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Find service owners, monitoring coverage, and provider dependencies.
        </p>
      </header>
      <nav
        aria-label="Catalog views"
        className="flex flex-wrap gap-x-5 gap-y-2 border-b border-[var(--border)] pb-2"
      >
        {catalogViews.map(({ id, label }) => {
          const keepsReviewScope = id === "overview" || id === "review";
          const linkSearch = {
            view: id === "services" ? undefined : id,
            ...(keepsReviewScope ? sharedContext : {}),
          };
          return (
            <Link
              key={id}
              to="/catalog"
              search={linkSearch}
              aria-current={(view ?? "services") === id ? "page" : undefined}
              className={
                (view ?? "services") === id
                  ? "text-[var(--brand)] font-semibold underline underline-offset-4"
                  : "text-[var(--muted)]"
              }
            >
              {label}
            </Link>
          );
        })}
      </nav>
      {view === "overview" && <ServiceOverview />}
      {view === "review" && <ServiceReviewReport />}
      {view === "coverage" && <CoverageList />}
      {view === "gaps" && <Gaps />}
      {view === "discovered" && <DiscoveredServices />}
      {view === "providers" && <Providers />}
      {view === "assets" && <OwnerlessAssets />}
      {!view && <ServiceList key={q} />}
    </div>
  );
}

function useServiceNameLookup() {
  const query = useCatalogQuery(["services-lookup"], async (catalog, tenant, signal) => {
    if (!catalog.services) return { items: [], total: 0 };
    const first = await catalog.services(tenant, 0, "", signal);
    const items = [...first.items];
    const maxPages = 5;
    for (let page = 1; page < maxPages && items.length < first.total; page += 1) {
      const next = await catalog.services(tenant, page * catalogPageSize, "", signal);
      if (next.items.length === 0) break;
      items.push(...next.items);
    }
    return { items, total: first.total };
  });
  const nameById = new Map<string, string>();
  for (const svc of query.data?.items ?? []) {
    nameById.set(svc.id, svc.business_name);
  }
  return nameById;
}

const CLIENT_PAGE_SIZE = 25;

function ClientFilterList<T>({
  items,
  label,
  placeholder,
  matches,
  children,
}: {
  items: T[];
  label: string;
  placeholder: string;
  matches: (item: T, term: string) => boolean;
  children: (pageItems: T[]) => ReactNode;
}) {
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const needle = term.trim().toLowerCase();
  const filtered = needle ? items.filter((item) => matches(item, needle)) : items;
  const pageCount = Math.max(1, Math.ceil(filtered.length / CLIENT_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const start = safePage * CLIENT_PAGE_SIZE;
  const visible = filtered.slice(start, start + CLIENT_PAGE_SIZE);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          type="search"
          aria-label={`Filter ${label}`}
          placeholder={placeholder}
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
            setPage(0);
          }}
          className="h-8 max-w-sm text-xs"
        />
        <span className="text-xs text-[var(--muted)]">
          Showing {filtered.length} of {items.length}
        </span>
      </div>
      {children(visible)}
      {filtered.length > CLIENT_PAGE_SIZE && (
        <nav aria-label={`${label} pages`} className="flex items-center gap-3 text-xs">
          <Button variant="secondary" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
            Previous
          </Button>
          <span>
            {start + 1}–{Math.min(start + CLIENT_PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
          <Button
            variant="secondary"
            disabled={safePage + 1 >= pageCount}
            onClick={() => setPage(safePage + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </div>
  );
}

function ServiceList() {
  const { q, offset = 0 } = route.useSearch();
  const navigate = useNavigate();
  const [input, setInput] = useState(q ?? "");
  const [invalid, setInvalid] = useState(false);
  const services = useCatalogQuery(["services", q, offset], (catalog, tenant, signal) =>
    catalog.services(tenant, offset, q ?? "", signal),
  );

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = input.trim();
    const next = validateCatalogSearch({ q: term }).q;
    setInvalid(Boolean(term && !next));
    if (!term || next) void navigate({ to: "/catalog", search: { q: next } });
  }

  return (
    <div className="grid gap-3">
      <search>
        <form onSubmit={search} className="grid max-w-2xl gap-2">
          <label htmlFor="catalog-search" className="font-semibold">
            Search services
          </label>
          <div className="flex gap-2">
            <Input
              id="catalog-search"
              type="search"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Business name, operational name, domain, or owner"
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? "catalog-search-hint" : undefined}
            />
            <Button type="submit">Search</Button>
            {q && (
              <Button variant="secondary" onClick={() => void navigate({ to: "/catalog", search: {} })}>
                Clear
              </Button>
            )}
          </div>
          {invalid && (
            <p id="catalog-search-hint" role="alert" className="text-sm text-[var(--bad)]">
              Use at least two characters and keep the search term short.
            </p>
          )}
        </form>
      </search>
      <CatalogResult query={services} label="services">
        {({ items, total }) => (
          <>
            <div className="flex justify-end">
              <Button
                variant="secondary"
                disabled={items.length === 0}
                onClick={() =>
                  downloadCsv(
                    "catalog-services.csv",
                    ["Business name", "Operational name", "Domain", "Criticality", "Lifecycle"],
                    items.map((service) => [
                      service.business_name,
                      service.operational_name,
                      service.domain || "Unassigned",
                      labelOf(service.criticality),
                      labelOf(service.lifecycle),
                    ]),
                  )
                }
              >
                Export CSV
              </Button>
            </div>
            <CatalogTable
              title="Catalog services"
              empty={q ? "No matching services" : "No services on this page"}
              headings={["Business name", "Operational name", "Domain", "Criticality", "Lifecycle"]}
              rows={items.map((service) => ({
                id: service.id,
                cells: [
                  <ServiceLink id={service.id}>{service.business_name}</ServiceLink>,
                  service.operational_name ? (
                    <OperationalServiceLink operationalName={service.operational_name} />
                  ) : (
                    "—"
                  ),
                  service.domain || "Unassigned",
                  labelOf(service.criticality),
                  labelOf(service.lifecycle),
                ],
              }))}
            />
            <CatalogPagination total={total} label="Service pages" />
          </>
        )}
      </CatalogResult>
    </div>
  );
}

function monthBounds(ym: string): { from: string; to: string; label: string } | null {
  const match = ym.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const from = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const to = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
  const label = from.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { from: from.toISOString(), to: to.toISOString(), label };
}

function recentMonths(count = 3): { value: string; label: string }[] {
  const now = new Date();
  const out: { value: string; label: string }[] = [];
  for (let i = 1; i <= count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const bounds = monthBounds(ym);
    if (bounds) out.push({ value: ym, label: bounds.label });
  }
  return out;
}

function ServiceReviewReport() {
  const search = route.useSearch();
  const navigate = useNavigate();
  const environmentClass = search.env ?? "production";
  const scope = search.scope ?? "business_critical";
  const offset = search.offset ?? 0;
  const periodKey = search.period ?? "";
  const accountableOnly = Boolean(search.accountable);
  const bounds = periodKey ? monthBounds(periodKey) : null;
  const months = recentMonths(12);
  const query = useCatalogQuery(
    ["reviews", environmentClass, scope, offset, periodKey, accountableOnly],
    (catalog, tenant, signal) =>
      catalog.reviews(tenant, environmentClass, scope, offset, signal, {
        from: bounds?.from,
        to: bounds?.to,
        accountable: accountableOnly || undefined,
      }),
  );
  const update = (next: Partial<typeof search>) =>
    void navigate({ to: "/catalog", search: { ...search, offset: undefined, ...next } });
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-4">
        <EnvironmentClassPicker
          value={environmentClass}
          onChange={(value) => update({ env: value === "production" ? undefined : value })}
        />
        <label className="grid gap-1 text-sm">
          <span className="font-semibold">Services</span>
          <Select
            value={scope}
            onChange={(event) => update({ scope: event.target.value === "all" ? "all" : undefined })}
          >
            <SelectOption value="business_critical">Business-critical</SelectOption>
            <SelectOption value="all">All services</SelectOption>
          </Select>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-semibold">Reporting period</span>
          <Select
            aria-label="Reporting period"
            value={periodKey}
            onChange={(event) => update({ period: event.target.value || undefined })}
          >
            <SelectOption value="">Current (live)</SelectOption>
            {months.map((m) => (
              <SelectOption key={m.value} value={m.value}>
                {m.label} (Monthly)
              </SelectOption>
            ))}
          </Select>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-semibold">Ownership</span>
          <Select
            aria-label="Ownership filter"
            value={accountableOnly ? "accountable" : "all"}
            onChange={(event) =>
              update({ accountable: event.target.value === "accountable" ? true : undefined })
            }
          >
            <SelectOption value="all">All accessible</SelectOption>
            <SelectOption value="accountable">My accountable services</SelectOption>
          </Select>
        </label>
      </div>
      <CatalogResult query={query} label="service review">
        {({ items, total, confidence, period }) => (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FreshnessNote
                scope={`${classLabels[environmentClass as EnvironmentClass]} · ${scope === "all" ? "All services" : "Business-critical services"}${accountableOnly ? " · Accountable" : ""}`}
                freshnessSeconds={period?.freshness_seconds}
                updatedAt={query.dataUpdatedAt}
              />
              <Button
                variant="secondary"
                disabled={items.length === 0}
                onClick={() =>
                  downloadCsv(
                    "service-review.csv",
                    ["Service", "Lifecycle", "Health", "Health evidence", "Expectation", "Expectation basis"],
                    items.map((review) =>
                      review.live && review.health && review.expectation
                        ? [
                            review.service.business_name,
                            labelOf(review.service.lifecycle),
                            labelOf(review.health.state),
                            reasonOf(review.health.evidence_status),
                            labelOf(review.expectation.status),
                            reasonOf(review.expectation.reason),
                          ]
                        : [
                            review.service.business_name,
                            labelOf(review.service.lifecycle),
                            "Not live",
                            "—",
                            "Not live",
                            "—",
                          ],
                    ),
                  )
                }
              >
                Export CSV
              </Button>
            </div>
            {period?.historical && period.from && period.to && (
              <div
                data-testid="review-period-disclosure"
                className="rounded border border-[var(--border)] bg-[var(--surface-1)] px-3 py-2 text-xs text-[var(--muted)]"
              >
                <strong className="text-[var(--text)]">Reproduced historical report</strong> for{" "}
                {period.from.slice(0, 10)} to {period.to.slice(0, 10)} (definitions and transitions as of{" "}
                {(period.definitions_as_of ?? period.to).slice(0, 10)}).
              </div>
            )}
            <ConfidenceNotice confidence={confidence} />
            <CatalogTable
              title="Service review"
              empty="No services in this review"
              headings={[
                "Service",
                "Lifecycle",
                "Health",
                "Health evidence",
                "Expectation",
                "Expectation basis",
              ]}
              rows={items.map((review) => ({
                id: review.service.id,
                cells:
                  review.live && review.health && review.expectation
                    ? [
                        <ServiceLink id={review.service.id}>{review.service.business_name}</ServiceLink>,
                        labelOf(review.service.lifecycle),
                        <StateLabel
                          state={review.health.state}
                          reason={reasonOf(review.health.evidence_status)}
                        />,
                        <>
                          {reasonOf(review.health.evidence_status)}
                          {review.history && (
                            <div className="text-xs text-[var(--muted)]">
                              {review.history.transitions.length} transition(s) ·{" "}
                              {review.history.interruptions.length} interruption(s)
                            </div>
                          )}
                        </>,
                        <ExpectationLabel status={review.expectation.status} />,
                        reasonOf(review.expectation.reason),
                      ]
                    : [
                        <ServiceLink id={review.service.id}>{review.service.business_name}</ServiceLink>,
                        labelOf(review.service.lifecycle),
                        "Not live",
                        "—",
                        "Not live",
                        "—",
                      ],
              }))}
            />
            <CatalogPagination total={total} label="Review pages" />
          </>
        )}
      </CatalogResult>
    </div>
  );
}

function CoverageList() {
  const query = useCatalogQuery(["coverage"], (catalog, tenant, signal) => catalog.coverage(tenant, signal));
  return (
    <CatalogResult query={query} label="coverage">
      {({ items }) => (
        <ClientFilterList
          items={items}
          label="coverage"
          placeholder="Filter services or coverage status…"
          matches={(service, term) =>
            service.business_name.toLowerCase().includes(term) ||
            service.coverage_status.toLowerCase().includes(term)
          }
        >
          {(visible) => (
            <CatalogTable
              title="Monitoring coverage"
              empty="No coverage records"
              headings={["Service", "Coverage", "Last assessment"]}
              rows={visible.map((service) => ({
                id: service.id,
                cells: [
                  <ServiceLink id={service.id}>{service.business_name}</ServiceLink>,
                  <CoverageLabel status={service.stale ? "unknown" : service.coverage_status} />,
                  service.assessed_at ? (
                    <>
                      <CatalogTimestamp iso={service.assessed_at} />
                      {service.stale && " (Stale)"}
                    </>
                  ) : (
                    "Never assessed"
                  ),
                ],
              }))}
            />
          )}
        </ClientFilterList>
      )}
    </CatalogResult>
  );
}

function Gaps() {
  const query = useCatalogQuery(["gaps"], (catalog, tenant, signal) => catalog.gaps(tenant, signal));
  const serviceNameById = useServiceNameLookup();
  return (
    <CatalogResult query={query} label="coverage gaps">
      {({ items }) => (
        <ClientFilterList
          items={items}
          label="coverage gaps"
          placeholder="Filter by gap item, service, or owner…"
          matches={(gap, term) =>
            labelOf(gap.item).toLowerCase().includes(term) ||
            (gap.service_id ? (serviceNameById.get(gap.service_id) ?? gap.service_id) : "")
              .toLowerCase()
              .includes(term) ||
            (gap.remediation_owner_id ?? "").toLowerCase().includes(term) ||
            gap.state.toLowerCase().includes(term)
          }
        >
          {(visible) => (
            <CatalogTable
              title="Coverage gaps"
              headings={[
                "Required item",
                "Affected record",
                "State",
                "Remediation owner",
                "Due or review date",
                "Risk rationale",
              ]}
              rows={visible.map((gap) => ({
                id: gap.id,
                cells: [
                  labelOf(gap.item),
                  gap.service_id ? (
                    <ServiceLink id={gap.service_id}>
                      {serviceNameById.get(gap.service_id) ?? `Service ${gap.service_id}`}
                    </ServiceLink>
                  ) : (
                    `Journey ${gap.journey_id}`
                  ),
                  labelOf(gap.state),
                  gap.remediation_owner_id ?? "Unassigned",
                  gap.review_date ?? gap.due_date ?? "Unscheduled",
                  gap.acceptance_rationale ?? "—",
                ],
              }))}
            />
          )}
        </ClientFilterList>
      )}
    </CatalogResult>
  );
}

function DiscoveredServices() {
  const query = useCatalogQuery(["discovered-services"], (catalog, tenant, signal) =>
    catalog.unregisteredObserved(tenant, signal),
  );
  const [registering, setRegistering] = useState<string | null>(null);
  return (
    <CatalogResult query={query} label="discovered services">
      {(items) => (
        <>
          <ClientFilterList
            items={items}
            label="discovered services"
            placeholder="Filter by name or kind…"
            matches={(observed, term) =>
              observed.operational_name.toLowerCase().includes(term) ||
              observed.component_kind.toLowerCase().includes(term)
            }
          >
            {(visible) => (
              <CatalogTable
                title="Discovered services"
                empty="No telemetry identities without a catalog record"
                headings={["Operational name", "Kind", "Proposed owner", "Last observed", "Action"]}
                rows={visible.map((observed) => ({
                  id: observed.id,
                  cells: [
                    <OperationalServiceLink operationalName={observed.operational_name} />,
                    labelOf(observed.component_kind),
                    observed.proposed_owner_id ?? "Unassigned",
                    <CatalogTimestamp iso={observed.last_observed_at} />,
                    <Button variant="secondary" onClick={() => setRegistering(observed.operational_name)}>
                      Register
                    </Button>,
                  ],
                }))}
              />
            )}
          </ClientFilterList>
          <RegisterServiceDialog
            open={registering !== null}
            operationalName={registering ?? ""}
            onClose={() => setRegistering(null)}
          />
        </>
      )}
    </CatalogResult>
  );
}

function titleCaseOperationalName(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

const CRITICALITY_OPTIONS = ["critical", "high", "standard", "low"] as const;

/** Registers a discovered telemetry identity as a catalog service and binds it, so coverage
 * and health assessments can use it (OBS-02-07 remediation). Owner assignment is a separate,
 * existing action (service record "Ownership" panel) -- not collected here. */
function RegisterServiceDialog({
  open,
  operationalName,
  onClose,
}: {
  open: boolean;
  operationalName: string;
  onClose: () => void;
}) {
  const { catalog } = useRuntime();
  const { tenantId } = useTenantContext();
  const queryClient = useQueryClient();
  const [businessName, setBusinessName] = useState("");
  const [criticality, setCriticality] = useState<(typeof CRITICALITY_OPTIONS)[number]>("standard");
  const [domain, setDomain] = useState("");

  const mutation = useMutation({
    mutationFn: async () => {
      const service = await catalog.createService(tenantId, {
        business_name: businessName.trim(),
        operational_name: operationalName,
        criticality,
        domain: domain.trim() || undefined,
      });
      await catalog.putBindings(tenantId, service.id, [{ service_name: operationalName, environment: "" }]);
      return service;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      onClose();
    },
  });

  useEffect(() => {
    if (open) {
      setBusinessName(titleCaseOperationalName(operationalName));
      setCriticality("standard");
      setDomain("");
      mutation.reset();
    }
  }, [open, operationalName, mutation.reset]);

  function handleOpenChange(next: boolean) {
    if (!next && !mutation.isPending) {
      onClose();
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Dialog.Content className="grid gap-4">
        <Dialog.Title className="text-lg font-bold">Register discovered service</Dialog.Title>
        <Dialog.Description className="m-0 text-sm text-[var(--muted)]">
          Creates a catalog record for the telemetry identity <code>{operationalName}</code> and binds it, so
          coverage and health assessments can use it. Add an owner afterward from the service record.
        </Dialog.Description>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            mutation.mutate();
          }}
        >
          <label className="grid gap-1 text-sm">
            <span className="font-semibold">Business name</span>
            <Input value={businessName} onChange={(event) => setBusinessName(event.target.value)} required />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-semibold">Operational name (telemetry identity)</span>
            <Input value={operationalName} disabled />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-semibold">Criticality</span>
            <Select
              value={criticality}
              onChange={(event) => setCriticality(event.target.value as (typeof CRITICALITY_OPTIONS)[number])}
            >
              {CRITICALITY_OPTIONS.map((option) => (
                <SelectOption key={option} value={option}>
                  {labelOf(option)}
                </SelectOption>
              ))}
            </Select>
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-semibold">Domain</span>
            <Input
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              placeholder="Optional"
            />
          </label>
          {mutation.isError && (
            <p role="alert" className="text-sm text-[var(--bad)]">
              Registration failed. Try again.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending || !businessName.trim()}>
              {mutation.isPending ? "Registering…" : "Register"}
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  );
}

function Providers() {
  const { offset = 0 } = route.useSearch();
  const providers = useCatalogQuery(["providers", offset], (catalog, tenant, signal) =>
    catalog.providers(tenant, offset, signal),
  );
  const gaps = useCatalogQuery(["provider-gaps"], (catalog, tenant, signal) =>
    catalog.providerGaps(tenant, signal),
  );
  return (
    <div className="grid gap-4">
      <CatalogResult query={providers} label="providers">
        {({ items, total }) => (
          <>
            <CatalogTable
              title="Providers"
              headings={["Provider", "Type", "Materiality"]}
              rows={items.map((provider) => ({
                id: provider.id,
                cells: [
                  <ProviderLink id={provider.id}>{provider.name}</ProviderLink>,
                  labelOf(provider.kind),
                  provider.material ? "Material" : "Non-material",
                ],
              }))}
            />
            <CatalogPagination total={total} label="Provider pages" />
          </>
        )}
      </CatalogResult>
      <h2 className="text-lg font-semibold">Provider gaps</h2>
      <CatalogResult query={gaps} label="provider gaps">
        {({ items, total }) => (
          <ClientFilterList
            items={items}
            label="provider gaps"
            placeholder="Filter provider gaps…"
            matches={(gap, term) =>
              (gap.provider?.name ?? gap.provider_name ?? "").toLowerCase().includes(term) ||
              labelOf(gap.reason).toLowerCase().includes(term) ||
              (gap.dependent?.function ?? "").toLowerCase().includes(term)
            }
          >
            {(visible) => (
              <>
                <CatalogTable
                  title="Provider gaps"
                  headings={["Provider", "Gap", "Affected function"]}
                  rows={visible.map(({ provider, provider_name, reason, dependent }) => ({
                    id: `${provider?.id ?? dependent?.dependency_id}:${reason}`,
                    cells: [
                      provider ? (
                        <ProviderLink id={provider.id}>{provider.name}</ProviderLink>
                      ) : (
                        provider_name
                      ),
                      labelOf(reason),
                      dependent?.function ?? "—",
                    ],
                  }))}
                />
                {items.length < total && (
                  <p>
                    Showing the first {items.length} of {total} provider gaps.
                  </p>
                )}
              </>
            )}
          </ClientFilterList>
        )}
      </CatalogResult>
    </div>
  );
}

function OwnerlessAssets() {
  const query = useCatalogQuery(["ownerless-assets"], (catalog, tenant, signal) =>
    catalog.ownerlessAssets(tenant, signal),
  );
  const serviceNameById = useServiceNameLookup();
  return (
    <CatalogResult query={query} label="ownerless assets">
      {({ items }) => (
        <ClientFilterList
          items={items}
          label="ownerless assets"
          placeholder="Filter assets by name, component, or service…"
          matches={(asset, term) =>
            (asset.name || asset.external_id).toLowerCase().includes(term) ||
            asset.owning_component.toLowerCase().includes(term) ||
            (serviceNameById.get(asset.service_id) ?? asset.service_id).toLowerCase().includes(term)
          }
        >
          {(visible) => (
            <CatalogTable
              title="Ownerless assets"
              headings={["Asset", "Type", "Component", "Service", "Owner state"]}
              rows={visible.map((asset) => ({
                id: `${asset.kind}:${asset.external_id}`,
                cells: [
                  asset.name || asset.external_id,
                  labelOf(asset.kind),
                  asset.owning_component,
                  <ServiceLink id={asset.service_id}>
                    {serviceNameById.get(asset.service_id) ?? asset.service_id}
                  </ServiceLink>,
                  asset.owner_state === "none" ? "Unassigned" : labelOf(asset.owner_state),
                ],
              }))}
            />
          )}
        </ClientFilterList>
      )}
    </CatalogResult>
  );
}
