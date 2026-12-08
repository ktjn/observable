import { MarkdownContent } from "../../components/shared/MarkdownContent";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Panel } from "../../components/ui/panel";
import { downloadCsv } from "../../utils/csv";
import type { WorkbenchMode, WorkbenchSignal } from "./workbenchState";
import type { WorkbenchQueryState } from "./workbenchRuntime";
import { NotebookEditor } from "./NotebookEditor";
import { NotebookResults } from "./NotebookResults";

interface Props {
  id: string;
  signal: WorkbenchSignal;
  mode: WorkbenchMode;
  draft: string;
  collapsed: boolean;
  runtime: WorkbenchQueryState;
  isActive: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  canRemove?: boolean;
  onActivate: () => void;
  onModeChange: (mode: WorkbenchMode) => void;
  onDraftChange: (value: string) => void;
  onToggleCollapsed: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDuplicate?: () => void;
  onRemove?: () => void;
  onPromote?: () => void;
  onRun: () => void;
}

const SIGNAL_LABEL: Record<WorkbenchSignal, string> = {
  metrics: "Metrics",
  logs: "Logs",
  traces: "Traces",
  markdown: "Markdown",
};

function sampleIrForSignal(signal: Exclude<WorkbenchSignal, "markdown">): string {
  return JSON.stringify(
    {
      operation: signal === "metrics" ? "timeseries" : "table",
      signals: [signal],
      filters: [],
      time_range: { from: "now-1h", to: "now" },
      ...(signal === "metrics" ? { metric: "duration_ms" } : {}),
    },
    null,
    2,
  );
}

export function NotebookBlock({
  id,
  signal,
  mode,
  draft,
  collapsed,
  runtime,
  isActive,
  canMoveUp = false,
  canMoveDown = false,
  canRemove = false,
  onActivate,
  onModeChange,
  onDraftChange,
  onToggleCollapsed,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onRemove,
  onPromote,
  onRun,
}: Props) {
  const isMarkdown = signal === "markdown";
  const frameResult =
    runtime.status === "result" && runtime.response.type === "frame" ? runtime.response.frame : null;
  const rowCount = frameResult && Array.isArray(frameResult.data) ? frameResult.data.length : 0;

  function handleExportCsv() {
    if (!frameResult || !Array.isArray(frameResult.data) || frameResult.data.length === 0) return;
    const rows = frameResult.data as Record<string, unknown>[];
    const headers = Object.keys(rows[0]);
    const csvRows = rows.map((row) => headers.map((h) => String(row[h] ?? "")));
    downloadCsv(`workbench-${id}.csv`, headers, csvRows);
  }

  function handleExportJson() {
    if (!frameResult || !Array.isArray(frameResult.data)) return;
    const blob = new Blob([JSON.stringify(frameResult.data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `workbench-${id}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Panel
      className={["border", isActive ? "border-[var(--brand)]" : "border-[var(--border)]"].join(" ")}
      eyebrow={SIGNAL_LABEL[signal]}
      title={`${SIGNAL_LABEL[signal]} block`}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {!isMarkdown && (
            <div className="flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5">
              <Button
                variant={mode === "nlq" ? "primary" : "ghost"}
                className="min-h-7 px-2 text-[11px]"
                onClick={() => {
                  onActivate();
                  onModeChange("nlq");
                }}
              >
                NLQ
              </Button>
              <Button
                variant={mode === "raw" ? "primary" : "ghost"}
                className="min-h-7 px-2 text-[11px]"
                onClick={() => {
                  onActivate();
                  onModeChange("raw");
                }}
              >
                Raw
              </Button>
            </div>
          )}
          {onMoveUp && (
            <Button variant="ghost" className="min-h-7 px-2 text-xs" disabled={!canMoveUp} onClick={onMoveUp}>
              Up
            </Button>
          )}
          {onMoveDown && (
            <Button
              variant="ghost"
              className="min-h-7 px-2 text-xs"
              disabled={!canMoveDown}
              onClick={onMoveDown}
            >
              Down
            </Button>
          )}
          <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={onToggleCollapsed}>
            {collapsed ? "Expand" : "Collapse"}
          </Button>
          {onDuplicate && (
            <Button variant="ghost" className="min-h-7 px-2 text-xs" onClick={onDuplicate}>
              Duplicate
            </Button>
          )}
          {canRemove && onRemove && (
            <Button variant="ghost" className="min-h-7 px-2 text-xs text-[var(--bad)]" onClick={onRemove}>
              Remove
            </Button>
          )}
        </div>
      }
      data-testid={`workbench-block-${id}`}
      onFocusCapture={onActivate}
      onMouseDown={onActivate}
    >
      {collapsed ? (
        <div className="text-sm text-[var(--text-muted)]">{SIGNAL_LABEL[signal]} block collapsed.</div>
      ) : isMarkdown ? (
        <div className="space-y-2">
          <textarea
            aria-label="Markdown note"
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder="Document investigation findings or next steps…"
            className="min-h-[84px] w-full resize-y border border-[var(--border)] bg-[var(--surface-1)] p-2 font-mono text-xs text-[var(--text)]"
          />
          {draft.trim() && (
            <div className="rounded border border-[var(--border)] bg-[var(--surface-inset)] p-2">
              <MarkdownContent content={draft} emptyText="Empty markdown block." />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <NotebookEditor
            value={draft}
            mode={mode}
            onChange={onDraftChange}
            onRunShortcut={onRun}
            disabled={runtime.status === "loading"}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={onRun}
              disabled={runtime.status === "loading" || !draft.trim()}
              data-testid={`workbench-run-${id}`}
            >
              {runtime.status === "loading" ? "Running…" : "Run"}
            </Button>
            {!draft.trim() && mode === "nlq" ? (
              <Button
                variant="ghost"
                className="min-h-7 px-2 text-xs text-[var(--text-muted)]"
                onClick={() => {
                  onActivate();
                  onDraftChange(exampleQueryForSignal(signal));
                }}
                data-testid={`workbench-example-${id}`}
              >
                Try: {exampleQueryForSignal(signal)}
              </Button>
            ) : !draft.trim() && mode === "raw" ? (
              <Button
                variant="ghost"
                className="min-h-7 px-2 text-xs text-[var(--text-muted)]"
                onClick={() => {
                  onActivate();
                  onDraftChange(sampleIrForSignal(signal));
                }}
                data-testid={`workbench-sample-ir-${id}`}
              >
                Insert sample IR
              </Button>
            ) : null}
            {frameResult && onPromote && (
              <Button variant="secondary" className="min-h-7 px-2 text-xs" onClick={onPromote}>
                Promote to dashboard
              </Button>
            )}
            {frameResult && (
              <>
                <Button variant="secondary" className="min-h-7 px-2 text-xs" onClick={handleExportCsv}>
                  Export CSV
                </Button>
                <Button variant="secondary" className="min-h-7 px-2 text-xs" onClick={handleExportJson}>
                  Export JSON
                </Button>
                <Badge tone="neutral">{rowCount === 1 ? "1 row" : `${rowCount} rows`}</Badge>
                {runtime.status === "result" && typeof runtime.durationMs === "number" && (
                  <Badge tone="neutral">{runtime.durationMs}ms</Badge>
                )}
              </>
            )}
          </div>
          <NotebookResults runtime={runtime} />
        </div>
      )}
    </Panel>
  );
}

function exampleQueryForSignal(signal: Exclude<WorkbenchSignal, "markdown">): string {
  switch (signal) {
    case "metrics":
      return "p95 latency by service over the last hour";
    case "logs":
      return "error logs for checkout in the last hour";
    case "traces":
      return "slow traces for checkout over 2s";
  }
}
