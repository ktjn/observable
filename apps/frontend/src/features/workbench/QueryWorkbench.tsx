import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { NlqIrLike } from "../../api/nlq";
import { useQuery } from "@tanstack/react-query";
import { useRuntime } from "../../hooks/useRuntime";
import { submitNlqWithProvider } from "../nlq/submitNlqWithProvider";
import {
  createIdleWorkbenchQueryStateMap,
  type WorkbenchQueryState as WorkbenchQueryStateRuntime,
} from "./workbenchRuntime";
import {
  createStarterWorkbenchState,
  createWorkbenchBlock,
  decodeWorkbenchState,
  encodeWorkbenchState,
  type NotebookStateV1,
  type WorkbenchSignal,
} from "./workbenchState";
import { NotebookBlock } from "./NotebookBlock";
import { useGlobalDateRange } from "../../hooks/useGlobalDateRange";
import { useTenantContext } from "../../hooks/useTenantContext";
import { Button } from "../../components/ui/button";
import { ConfirmDialog } from "../../components/ui/confirm-dialog";

const BASE_IR_BY_SIGNAL: Record<Exclude<WorkbenchSignal, "markdown">, NlqIrLike> = {
  metrics: {
    operation: "catalog",
    signals: ["metrics"],
    filters: [],
    time_range: { from: "now-1h", to: "now" },
  },
  logs: {
    operation: "table",
    signals: ["logs"],
    filters: [],
    time_range: { from: "now-1h", to: "now" },
  },
  traces: {
    operation: "table",
    signals: ["traces"],
    filters: [],
    time_range: { from: "now-1h", to: "now" },
  },
};

export type WorkbenchQueryState = WorkbenchQueryStateRuntime;

export default function QueryWorkbench() {
  const search = useSearch({ strict: false }) as { state?: string };
  const navigate = useNavigate();
  const { fromMs, toMs } = useGlobalDateRange();
  const { tenantId, environment } = useTenantContext();
  const runtime = useRuntime();
  const { data: config } = useQuery({
    queryKey: ["setup", "config", tenantId],
    queryFn: () => runtime.setup.getConfig(tenantId),
  });
  const provider = config?.llm_provider ?? "remote";

  const [notebook, setNotebook] = useState<NotebookStateV1>(() => decodeWorkbenchState(search.state));
  const [runStateById, setRunStateById] = useState<Record<string, WorkbenchQueryState>>(() =>
    createIdleWorkbenchQueryStateMap(notebook.blocks.map((block) => block.id)),
  );
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(notebook.title);
  const [promoteResult, setPromoteResult] = useState<{
    message: string;
    dashboardId?: string;
    isError?: boolean;
  } | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [isRunningAll, setIsRunningAll] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const shareTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestSeqRef = useRef<Map<string, number>>(new Map());
  const blockCounterRef = useRef(0);

  useEffect(() => {
    return () => clearTimeout(shareTimerRef.current);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void navigate({
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          state: encodeWorkbenchState(notebook),
        }),
        replace: true,
      } as unknown as Parameters<typeof navigate>[0]);
    }, 150);
    return () => clearTimeout(timer);
  }, [navigate, notebook]);

  const blockById = useMemo(
    () => new Map(notebook.blocks.map((block) => [block.id, block] as const)),
    [notebook.blocks],
  );

  function updateNotebook(updater: (current: NotebookStateV1) => NotebookStateV1) {
    setNotebook((current) => updater(current));
  }

  function updateBlock(
    id: string,
    updater: (draft: NotebookStateV1["blocks"][number]) => NotebookStateV1["blocks"][number],
  ) {
    updateNotebook((current) => ({
      ...current,
      activeBlockId: id,
      blocks: current.blocks.map((block) => (block.id === id ? updater(block) : block)),
    }));
  }

  function setBlockRuntime(id: string, nextRuntime: WorkbenchQueryState) {
    setRunStateById((current) => ({ ...current, [id]: nextRuntime }));
  }

  function nextBlockId(signal: WorkbenchSignal): string {
    const existingIds = new Set(notebook.blocks.map((b) => b.id));
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      const candidate = `${signal}-${crypto.randomUUID().slice(0, 8)}`;
      if (!existingIds.has(candidate)) return candidate;
    }
    let candidate: string;
    do {
      blockCounterRef.current += 1;
      candidate = `${signal}-${blockCounterRef.current}`;
    } while (existingIds.has(candidate));
    return candidate;
  }

  function addBlock(signal: WorkbenchSignal) {
    const newBlock = createWorkbenchBlock(signal, nextBlockId(signal));
    updateNotebook((current) => ({
      ...current,
      activeBlockId: newBlock.id,
      blocks: [...current.blocks, newBlock],
    }));
    setBlockRuntime(newBlock.id, { status: "idle" });
  }

  function moveBlock(index: number, delta: -1 | 1) {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= notebook.blocks.length) return;
    updateNotebook((current) => {
      const blocks = [...current.blocks];
      const [moved] = blocks.splice(index, 1);
      blocks.splice(nextIdx, 0, moved);
      return { ...current, blocks };
    });
  }

  function duplicateBlock(id: string) {
    const idx = notebook.blocks.findIndex((b) => b.id === id);
    if (idx === -1) return;
    const source = notebook.blocks[idx];
    const cloned = {
      ...source,
      id: nextBlockId(source.signal),
      collapsed: false,
    };
    updateNotebook((current) => {
      const blocks = [...current.blocks];
      blocks.splice(idx + 1, 0, cloned);
      return { ...current, activeBlockId: cloned.id, blocks };
    });
    setBlockRuntime(cloned.id, { status: "idle" });
  }

  function clearResults() {
    setRunStateById(createIdleWorkbenchQueryStateMap(notebook.blocks.map((b) => b.id)));
  }

  async function handleCopyShareLink() {
    clearTimeout(shareTimerRef.current);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(window.location.href);
      }
      setShareCopied(true);
      shareTimerRef.current = setTimeout(() => setShareCopied(false), 1500);
    } catch {
      setShareCopied(false);
    }
  }

  function handleExportNotebookJson() {
    const blob = new Blob([JSON.stringify(notebook, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${notebook.title.replace(/\s+/g, "-").toLowerCase()}.workbench.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportNotebookFile(event: React.ChangeEvent<HTMLInputElement>) {
    setImportError(null);
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<NotebookStateV1>;
      if (
        parsed.version !== 1 ||
        !Array.isArray(parsed.blocks) ||
        parsed.blocks.length === 0 ||
        parsed.blocks.some(
          (b) =>
            !b ||
            typeof b.id !== "string" ||
            !["metrics", "logs", "traces", "markdown"].includes(String(b.signal)) ||
            !["nlq", "raw"].includes(String(b.mode)) ||
            typeof b.draft !== "string",
        )
      ) {
        setImportError("Invalid workbench notebook JSON.");
        return;
      }
      const nextState: NotebookStateV1 = {
        version: 1,
        title:
          typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "Query Workbench",
        activeBlockId: typeof parsed.activeBlockId === "string" ? parsed.activeBlockId : parsed.blocks[0].id,
        blocks: parsed.blocks.map((b) => ({
          id: b.id,
          signal: b.signal,
          mode: b.mode,
          draft: b.draft,
          collapsed: Boolean(b.collapsed),
        })),
      };
      setNotebook(nextState);
      setRunStateById(createIdleWorkbenchQueryStateMap(nextState.blocks.map((b) => b.id)));
      setPromoteResult(null);
    } catch {
      setImportError("Failed to parse workbench notebook JSON.");
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
    }
  }

  function removeBlock(id: string) {
    if (notebook.blocks.length <= 1) return;
    updateNotebook((current) => {
      const blocks = current.blocks.filter((b) => b.id !== id);
      const activeBlockId = current.activeBlockId === id ? (blocks[0]?.id ?? "") : current.activeBlockId;
      return { ...current, activeBlockId, blocks };
    });
  }

  async function runBlock(id: string) {
    const block = blockById.get(id);
    if (!block || block.signal === "markdown") return;

    const question = block.draft.trim();
    if (!question) return;

    const nextSeq = (requestSeqRef.current.get(id) ?? 0) + 1;
    requestSeqRef.current.set(id, nextSeq);

    updateNotebook((current) => ({ ...current, activeBlockId: id }));
    setBlockRuntime(id, { status: "loading" });

    const baseFilters = [...(BASE_IR_BY_SIGNAL[block.signal].filters ?? [])];
    if (environment?.trim() && !baseFilters.some((f) => f.field === "environment")) {
      baseFilters.push({ field: "environment", op: "=", value: environment.trim() });
    }
    const baseIr: NlqIrLike = {
      ...BASE_IR_BY_SIGNAL[block.signal],
      filters: baseFilters,
      time_range: {
        from: String(BigInt(Math.floor(fromMs)) * 1_000_000n),
        to: String(BigInt(Math.floor(toMs)) * 1_000_000n),
      },
    };
    const startedAt = performance.now();

    try {
      if (block.mode === "raw") {
        let rawIr: NlqIrLike;
        try {
          rawIr = JSON.parse(block.draft) as NlqIrLike;
        } catch {
          if (requestSeqRef.current.get(id) === nextSeq) {
            setBlockRuntime(id, {
              status: "error",
              message: "Raw mode expects valid JSON.",
            });
          }
          return;
        }

        const mergedFilters = [...(rawIr.filters ?? [])];
        if (environment?.trim() && !mergedFilters.some((f) => f.field === "environment")) {
          mergedFilters.push({ field: "environment", op: "=", value: environment.trim() });
        }
        const mergedBaseIr: NlqIrLike = {
          ...baseIr,
          ...rawIr,
          operation: rawIr.operation ?? baseIr.operation,
          signals: Array.isArray(rawIr.signals) && rawIr.signals.length > 0 ? rawIr.signals : baseIr.signals,
          filters: mergedFilters,
          time_range: rawIr.time_range ?? baseIr.time_range,
        };

        const response = await submitNlqWithProvider(
          tenantId,
          { provider, webllmModel: config?.webllm_model },
          { base_ir: mergedBaseIr, mode: "execute" },
        );
        const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
        if (requestSeqRef.current.get(id) === nextSeq) {
          setBlockRuntime(id, { status: "result", response, question: block.draft, durationMs });
        }
        return;
      }

      const response = await submitNlqWithProvider(
        tenantId,
        { provider, webllmModel: config?.webllm_model },
        { base_ir: baseIr, question, mode: "execute" },
      );
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
      if (requestSeqRef.current.get(id) === nextSeq) {
        setBlockRuntime(id, { status: "result", response, question, durationMs });
      }
    } catch (error) {
      if (requestSeqRef.current.get(id) === nextSeq) {
        setBlockRuntime(id, {
          status: "error",
          message: error instanceof Error ? error.message : "Query failed",
        });
      }
    }
  }

  async function runAllBlocks() {
    setIsRunningAll(true);
    try {
      for (const block of notebook.blocks) {
        if (block.signal !== "markdown" && block.draft.trim()) {
          await runBlock(block.id);
        }
      }
    } finally {
      setIsRunningAll(false);
    }
  }

  async function promoteBlock(block: NotebookStateV1["blocks"][number]) {
    if (block.signal === "markdown" || typeof runtime.dashboards?.create !== "function") return;
    setPromoteResult(null);
    try {
      const created = await runtime.dashboards.create(tenantId, {
        name: `${notebook.title} — ${block.signal}`,
        panels: [
          {
            title: `${block.signal} panel`,
            panel_kind: "query",
            query_kind: block.signal,
            query_text: block.draft.trim() || undefined,
            filters: {},
            preset: null,
          },
        ],
      });
      setPromoteResult({
        message: "Promoted block to dashboard.",
        dashboardId: created?.dashboard_id,
      });
    } catch (err) {
      setPromoteResult({
        message: err instanceof Error ? err.message : "Failed to promote block.",
        isError: true,
      });
    }
  }

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {editingTitle ? (
            <input
              type="text"
              aria-label="Notebook title"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                updateNotebook((cur) => ({ ...cur, title: titleDraft.trim() || "Query Workbench" }));
                setEditingTitle(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  updateNotebook((cur) => ({ ...cur, title: titleDraft.trim() || "Query Workbench" }));
                  setEditingTitle(false);
                } else if (e.key === "Escape") {
                  setTitleDraft(notebook.title);
                  setEditingTitle(false);
                }
              }}
              // biome-ignore lint/a11y/noAutofocus: revealed only when Rename notebook is clicked
              autoFocus
              className="border border-[var(--brand)] bg-[var(--surface)] px-2 py-1 text-xl font-semibold text-[var(--text-strong)]"
            />
          ) : (
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold">{notebook.title}</h1>
              <Button
                variant="ghost"
                className="min-h-7 px-2 text-xs"
                onClick={() => {
                  setTitleDraft(notebook.title);
                  setEditingTitle(true);
                }}
              >
                Rename notebook
              </Button>
            </div>
          )}
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Shareable notebook workspace for metrics, logs, traces, and notes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={isRunningAll} onClick={() => void runAllBlocks()}>
            {isRunningAll ? "Running…" : "Run all"}
          </Button>
          <Button
            variant="secondary"
            disabled={Object.values(runStateById).every((s) => s.status === "idle")}
            onClick={clearResults}
          >
            Clear results
          </Button>
          <Button variant="secondary" onClick={() => void handleCopyShareLink()}>
            {shareCopied ? "Copied share link" : "Copy share link"}
          </Button>
          <Button variant="secondary" onClick={handleExportNotebookJson}>
            Export notebook JSON
          </Button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="Import notebook JSON"
            className="hidden"
            onChange={(e) => void handleImportNotebookFile(e)}
          />
          <Button variant="secondary" onClick={() => importInputRef.current?.click()}>
            Import JSON
          </Button>
          <Link to="/alerts" className="secondary-link text-xs">
            Create alert →
          </Link>
        </div>
      </div>

      {importError && (
        <div role="alert" className="text-sm font-semibold text-[var(--bad)]">
          {importError}
        </div>
      )}

      {promoteResult && (
        <div
          role={promoteResult.isError ? "alert" : "status"}
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs"
        >
          <span>{promoteResult.message}</span>
          {promoteResult.dashboardId && (
            <Link
              to="/dashboards/$dashboardId"
              params={{ dashboardId: promoteResult.dashboardId }}
              className="font-medium text-[var(--brand)] hover:underline"
            >
              Open dashboard →
            </Link>
          )}
        </div>
      )}

      <div data-testid="workbench-block-list" className="flex flex-col gap-4">
        {notebook.blocks.map((block, index) => (
          <NotebookBlock
            key={block.id}
            id={block.id}
            signal={block.signal}
            mode={block.mode}
            draft={block.draft}
            collapsed={block.collapsed}
            runtime={runStateById[block.id] ?? { status: "idle" }}
            isActive={notebook.activeBlockId === block.id}
            canMoveUp={index > 0}
            canMoveDown={index < notebook.blocks.length - 1}
            canRemove={notebook.blocks.length > 1}
            onActivate={() => {
              updateNotebook((current) => ({ ...current, activeBlockId: block.id }));
            }}
            onModeChange={(mode) => {
              const blockState = runStateById[block.id];
              updateBlock(block.id, (current) => {
                let nextDraft = current.draft;
                if (mode === "raw" && current.mode === "nlq" && blockState?.status === "result") {
                  let isAlreadyJson = false;
                  try {
                    JSON.parse(current.draft);
                    isAlreadyJson = true;
                  } catch {
                    isAlreadyJson = false;
                  }
                  if (!isAlreadyJson) {
                    const ir =
                      blockState.response.type === "ir"
                        ? blockState.response.ir
                        : blockState.response.type === "frame"
                          ? blockState.response.frame.nlq_ir
                          : undefined;
                    if (ir) {
                      nextDraft = JSON.stringify(ir, null, 2);
                    }
                  }
                }
                return { ...current, mode, draft: nextDraft };
              });
            }}
            onDraftChange={(value) => {
              updateBlock(block.id, (current) => ({ ...current, draft: value }));
            }}
            onToggleCollapsed={() => {
              updateBlock(block.id, (current) => ({ ...current, collapsed: !current.collapsed }));
            }}
            onMoveUp={() => moveBlock(index, -1)}
            onMoveDown={() => moveBlock(index, 1)}
            onDuplicate={() => duplicateBlock(block.id)}
            onRemove={() => removeBlock(block.id)}
            onPromote={() => void promoteBlock(block)}
            onRun={() => void runBlock(block.id)}
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => addBlock("metrics")}>
          + Metrics
        </Button>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => addBlock("logs")}>
          + Logs
        </Button>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => addBlock("traces")}>
          + Traces
        </Button>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => addBlock("markdown")}>
          + Markdown
        </Button>
        <Button
          variant="secondary"
          className="min-h-8 px-2 text-xs"
          onClick={() => setConfirmResetOpen(true)}
        >
          Reset notebook
        </Button>
        <span className="self-center">Current block: {notebook.activeBlockId}</span>
      </div>

      <ConfirmDialog
        open={confirmResetOpen}
        title="Reset Notebook"
        description="Reset the notebook to the starter template? Unsaved edits in all blocks will be cleared."
        confirmLabel="Confirm Reset"
        cancelLabel="Cancel"
        variant="destructive"
        onConfirm={() => {
          for (const b of notebook.blocks) {
            requestSeqRef.current.set(b.id, (requestSeqRef.current.get(b.id) ?? 0) + 1);
          }
          setNotebook(createStarterWorkbenchState());
          setRunStateById(createIdleWorkbenchQueryStateMap(["metrics", "logs", "traces"]));
          setPromoteResult(null);
          setConfirmResetOpen(false);
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}
