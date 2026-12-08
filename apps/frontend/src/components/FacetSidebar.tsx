import { useState } from "react";
import type { Facets } from "../api/logs";

export const AUTHORIZED_FACET_DIMENSIONS = new Set([
  "service",
  "service_name",
  "environment",
  "status",
  "level",
  "channel",
]);

export const RESTRICTED_ATTRIBUTE_NAMES = new Set([
  "password",
  "secret",
  "token",
  "api_key",
  "ssn",
  "credit_card",
]);

export function filterAuthorizedFacets(
  facets: Facets | undefined,
  allowed: Set<string> = AUTHORIZED_FACET_DIMENSIONS,
): Facets | undefined {
  if (!facets) return undefined;
  const filtered: Facets = {};
  for (const [field, values] of Object.entries(facets)) {
    if (allowed.has(field) && values.length > 0) {
      filtered[field] = values;
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

export function findRestrictedFilterParam(
  search: string,
  allowed: Set<string> = AUTHORIZED_FACET_DIMENSIONS,
): string | null {
  const params = new URLSearchParams(search);
  const dim = params.get("dimension")?.trim();
  if (dim && !allowed.has(dim)) return dim;
  const filter = params.get("filter")?.trim();
  if (filter && filter.includes(":")) {
    const field = filter.split(":")[0]?.trim();
    if (field && !allowed.has(field)) return field;
  }
  return null;
}

interface FacetSidebarProps {
  facets?: Facets;
  activeFacets?: Record<string, string[]>;
  onFacetClick: (field: string, value: string) => void;
  onFacetExclude?: (field: string, value: string) => void;
  onCustomAttributeFilter?: (field: string, value: string) => void;
  restrictedAttributes?: Set<string>;
  ariaLabel?: string;
}

const DEFAULT_FACET_VISIBLE_COUNT = 6;

function FacetGroup({
  field,
  values,
  activeValues,
  onFacetClick,
  onFacetExclude,
}: {
  field: string;
  values: { value: string; count: number }[];
  activeValues: string[];
  onFacetClick: (field: string, value: string) => void;
  onFacetExclude?: (field: string, value: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");

  const label = field.replaceAll("_", " ");
  const needle = searchTerm.trim().toLowerCase();
  const filteredValues = needle ? values.filter((v) => v.value.toLowerCase().includes(needle)) : values;
  const hiddenCount =
    !needle && !expanded && filteredValues.length > DEFAULT_FACET_VISIBLE_COUNT
      ? filteredValues.length - DEFAULT_FACET_VISIBLE_COUNT
      : 0;
  const visibleValues =
    hiddenCount > 0 ? filteredValues.slice(0, DEFAULT_FACET_VISIBLE_COUNT) : filteredValues;

  return (
    <div className="facet-group">
      <h2 className="facet-title">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          className="flex w-full items-center justify-between bg-transparent p-0 text-left font-inherit uppercase text-inherit"
        >
          <span>{label}</span>
          <span aria-hidden="true" className="text-[10px]">
            {collapsed ? "+" : "−"}
          </span>
        </button>
      </h2>
      {!collapsed && (
        <>
          {values.length > 5 && (
            <input
              type="text"
              aria-label={`Filter ${label} values`}
              placeholder="Filter values..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="mb-1.5 w-full rounded border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs"
            />
          )}
          <div className="facet-list">
            {visibleValues.map((v) => {
              const isActive = activeValues.includes(v.value);
              return (
                <div key={v.value} className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`${v.value} ${v.count}`}
                    aria-pressed={isActive ? true : undefined}
                    onClick={() => onFacetClick(field, v.value)}
                    className={`facet-item flex-1 border-0 text-left ${isActive ? "bg-[var(--surface-2)] font-semibold text-[var(--brand)]" : ""}`}
                  >
                    <span className="facet-value">{v.value}</span>
                    <span className="facet-count">{v.count}</span>
                  </button>
                  {onFacetExclude && (
                    <button
                      type="button"
                      aria-label={`Exclude ${field} ${v.value}`}
                      title={`Exclude ${v.value}`}
                      onClick={() => onFacetExclude(field, v.value)}
                      className="rounded px-1.5 py-0.5 text-xs text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--bad)]"
                    >
                      −
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="mt-1 text-xs text-[var(--brand)] hover:underline"
            >
              Show more ({hiddenCount})
            </button>
          )}
          {expanded && !needle && filteredValues.length > DEFAULT_FACET_VISIBLE_COUNT && (
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="mt-1 text-xs text-[var(--brand)] hover:underline"
            >
              Show less
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function FacetSidebar({
  facets,
  activeFacets,
  onFacetClick,
  onFacetExclude,
  onCustomAttributeFilter,
  restrictedAttributes = RESTRICTED_ATTRIBUTE_NAMES,
  ariaLabel = "Facets",
}: FacetSidebarProps) {
  const [attrField, setAttrField] = useState("");
  const [attrValue, setAttrValue] = useState("");
  const [attrError, setAttrError] = useState<string | null>(null);

  if ((!facets || Object.keys(facets).length === 0) && !onCustomAttributeFilter) {
    return null;
  }

  function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    const field = attrField.trim();
    const value = attrValue.trim();
    if (!field || !value) return;
    if (restrictedAttributes.has(field.toLowerCase())) {
      setAttrError(`Attribute "${field}" is restricted by authorization policy.`);
      return;
    }
    setAttrError(null);
    onCustomAttributeFilter?.(field, value);
    setAttrValue("");
  }

  return (
    <aside className="facet-sidebar" aria-label={ariaLabel}>
      <div className="field-label mb-4">Facets</div>
      {facets &&
        Object.entries(facets).map(([field, values]) => (
          <FacetGroup
            key={field}
            field={field}
            values={values}
            activeValues={activeFacets?.[field] ?? []}
            onFacetClick={onFacetClick}
            onFacetExclude={onFacetExclude}
          />
        ))}
      {onCustomAttributeFilter && (
        <form
          onSubmit={handleCustomSubmit}
          data-testid="custom-attribute-filter"
          className="mt-4 border-t border-[var(--border)] pt-3 space-y-1.5"
        >
          <div className="text-[11px] font-bold uppercase text-[var(--muted)]">Any recorded attribute</div>
          <input
            type="text"
            aria-label="Attribute name"
            placeholder="Attribute (e.g. build_sha)"
            value={attrField}
            onChange={(e) => setAttrField(e.target.value)}
            className="w-full rounded border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs"
          />
          <input
            type="text"
            aria-label="Attribute value"
            placeholder="Value (e.g. canary-99)"
            value={attrValue}
            onChange={(e) => setAttrValue(e.target.value)}
            className="w-full rounded border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs"
          />
          {attrError && (
            <div className="text-[11px] text-[var(--bad)]" role="alert">
              {attrError}
            </div>
          )}
          <button
            type="submit"
            className="w-full rounded border border-[var(--border)] px-2 py-1 text-xs font-medium hover:bg-[var(--surface-2)]"
          >
            Filter attribute
          </button>
        </form>
      )}
    </aside>
  );
}
