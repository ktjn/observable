import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Button } from "../ui/button";
import { QueryInput } from "../../features/nlq/QueryInput";
import type { NlqIrLike, QuerySurface } from "../../features/nlq/queryFilters";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

export interface SignalExplorerProps {
  title: string;
  service: string;
  onServiceChange: (service: string) => void;
  lockedService?: boolean;
  showHeader?: boolean;
  showPromote?: boolean;
  querySurface?: Extract<QuerySurface, "logs" | "traces" | "metrics">;
  /**
   * Page base IR for NLQ filtering. When provided, `QueryInput` uses the
   * new `baseIr`/`onSubmit` pattern and calls `onQuerySubmit` with the raw query text.
   */
  baseIr?: NlqIrLike;
  /**
   * Called with the raw query text when the user submits an NLQ query.
   * Required when `baseIr` is provided.
   */
  onQuerySubmit?: (text: string) => void;
  queryValue?: string;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  saveStatus: SaveStatus;
  savedDashboardId?: string;
  onPromote: () => void;
  savedViewsControl?: ReactNode;
  headerExtra?: ReactNode;
  explorerControls?: ReactNode;
  histogram: ReactNode;
  sidebar?: ReactNode;
  sidebarLabel?: string;
  renderTable: (selectedId: string | null, onSelect: (id: string | null) => void) => ReactNode;
  renderPanel: (selectedId: string, onClose: () => void) => ReactNode;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
}

export function SignalExplorer({
  title,
  service,
  onServiceChange,
  lockedService = false,
  showHeader = true,
  showPromote = true,
  baseIr,
  onQuerySubmit,
  queryValue,
  hasActiveFilters,
  onClearFilters,
  saveStatus,
  savedDashboardId,
  onPromote,
  savedViewsControl,
  headerExtra,
  explorerControls,
  histogram,
  sidebar,
  sidebarLabel = "Facets",
  renderTable,
  renderPanel,
  selectedId: controlledId,
  onSelect: onControlledSelect,
}: SignalExplorerProps) {
  const [internalId, setInternalId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const selectedId = controlledId !== undefined ? controlledId : internalId;

  function handleSelect(id: string | null) {
    const nextId = selectedId === id ? null : id;
    if (onControlledSelect) {
      onControlledSelect(nextId);
    } else {
      setInternalId(nextId);
    }
  }

  function handleServiceChange(s: string) {
    if (onControlledSelect) {
      onControlledSelect(null);
    } else {
      setInternalId(null);
    }
    onServiceChange(s);
  }

  function handleClear() {
    if (onClearFilters) {
      onClearFilters();
      return;
    }
    if (!lockedService) {
      handleServiceChange("");
    }
    onQuerySubmit?.("");
  }

  const hasActiveFilter = hasActiveFilters ?? !!service;

  return (
    <div className="flex flex-col gap-3 h-full">
      {showHeader && (
        <div className="page-header">
          <div>
            <div className="text-xs font-bold uppercase text-[var(--muted)]">Explorer</div>
            <h1>{title}</h1>
          </div>
          {headerExtra}
        </div>
      )}

      <div className="toolbar-row">
        {baseIr && onQuerySubmit && (
          <QueryInput
            baseIr={baseIr}
            serviceName={lockedService ? service : undefined}
            value={queryValue}
            placeholder={`Filter ${title.toLowerCase()}, e.g. "checkout errors in prod"`}
            onSubmit={onQuerySubmit}
          />
        )}
        {sidebar && (
          <Button
            variant="secondary"
            aria-pressed={sidebarOpen}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            {sidebarOpen ? `Hide ${sidebarLabel}` : `Show ${sidebarLabel}`}
          </Button>
        )}
        {hasActiveFilter && (!lockedService || hasActiveFilters) && (
          <Button variant="secondary" onClick={handleClear}>
            Clear filters
          </Button>
        )}
        {savedViewsControl}
        {showPromote && (
          <>
            <Button variant="secondary" onClick={onPromote} disabled={saveStatus === "saving"}>
              Promote to dashboard
            </Button>
            {saveStatus === "saved" && (
              <>
                <span className="text-sm font-semibold text-[var(--good)]">Saved to dashboard</span>
                {savedDashboardId && (
                  <Link
                    to="/dashboards/$dashboardId"
                    params={{ dashboardId: savedDashboardId }}
                    className="text-sm font-semibold text-[var(--brand)] hover:underline"
                  >
                    Open dashboard
                  </Link>
                )}
              </>
            )}
            {saveStatus === "error" && (
              <span className="text-sm font-semibold text-[var(--bad)]">Dashboard save failed</span>
            )}
          </>
        )}
      </div>

      {explorerControls}

      {histogram}

      <div className="flex flex-1 min-h-0 gap-3 overflow-hidden max-[900px]:flex-col">
        {sidebar && sidebarOpen && (
          <div className="w-[220px] shrink-0 overflow-y-auto max-[900px]:w-full">{sidebar}</div>
        )}
        <div className="flex flex-1 min-h-0 min-w-0">{renderTable(selectedId, handleSelect)}</div>
        {selectedId !== null && (
          <div className="w-1/4 shrink-0 min-h-0 max-[900px]:w-full">
            {renderPanel(selectedId, () => handleSelect(null))}
          </div>
        )}
      </div>
    </div>
  );
}
