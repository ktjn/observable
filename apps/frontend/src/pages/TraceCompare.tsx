import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { Span, TraceResponse } from "../api/traces";
import { useTenantContext } from "../hooks/useTenantContext";
import { useRuntime } from "../hooks/useRuntime";
import { useTimeDisplay, type TimeFormat } from "../lib/timeDisplay";
import { formatTimestamp } from "../utils/formatTimestamp";
import { formatStatusLabel } from "../utils/traceStatus";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { EmptyState } from "../components/ui/empty-state";
import { ErrorState } from "../components/ui/error-state";
import { Input } from "../components/ui/input";
import { LoadingState } from "../components/ui/loading-state";
import { MetricCard } from "../components/ui/metric-card";
import { Panel } from "../components/ui/panel";
import { CopyableText } from "../components/ui/copy-button";
import { DlRow } from "../components/ui/dl-row";

export interface TraceCompareProps {
  initialLeftTraceId?: string;
  initialRightTraceId?: string;
}

export interface TraceSummary {
  traceId: string;
  spanCount: number;
  errorCount: number;
  durationMs: number;
  rootService: string;
  rootOperation: string;
  statusCode: string;
  startTimeNs: number;
  path: string[];
}

export interface TracePathDiff {
  shared: string[];
  leftOnly: string[];
  rightOnly: string[];
}

export interface OperationDiffRow {
  signature: string;
  leftCount: number;
  rightCount: number;
  leftTotalMs: number;
  rightTotalMs: number;
  deltaMs: number;
}

function sortedSpans(trace: TraceResponse): Span[] {
  const ids = new Set(trace.spans.map((s) => s.span_id));
  return [...trace.spans].sort((a, b) => {
    const aIsRoot = !a.parent_span_id || !ids.has(a.parent_span_id) ? 0 : 1;
    const bIsRoot = !b.parent_span_id || !ids.has(b.parent_span_id) ? 0 : 1;
    return (
      aIsRoot - bIsRoot ||
      Number(a.start_time_unix_nano) - Number(b.start_time_unix_nano) ||
      Number(a.end_time_unix_nano) - Number(b.end_time_unix_nano)
    );
  });
}

function spanSignature(span: Span): string {
  return `${span.service_name} · ${span.operation_name}`;
}

export function collectTracePath(trace: TraceResponse): string[] {
  const seen = new Set<string>();
  const path: string[] = [];
  for (const span of sortedSpans(trace)) {
    const signature = spanSignature(span);
    if (!seen.has(signature)) {
      seen.add(signature);
      path.push(signature);
    }
  }
  return path;
}

export function summarizeTrace(trace: TraceResponse): TraceSummary {
  const spans = sortedSpans(trace);
  const root = spans[0] ?? trace.spans[0];
  let durationNs = 0;
  if (spans.length > 0) {
    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = Number.NEGATIVE_INFINITY;
    for (const s of spans) {
      const st = Number(s.start_time_unix_nano);
      const en = Number(s.end_time_unix_nano);
      if (Number.isFinite(st) && st < minStart) minStart = st;
      if (Number.isFinite(en) && en > maxEnd) maxEnd = en;
    }
    if (Number.isFinite(minStart) && Number.isFinite(maxEnd)) {
      durationNs = Math.max(0, maxEnd - minStart);
    }
  }
  return {
    traceId: trace.trace_id,
    spanCount: trace.spans.length,
    errorCount: trace.spans.filter((span) => span.status_code === "ERROR").length,
    durationMs: durationNs / 1e6,
    rootService: root?.service_name ?? "Unknown service",
    rootOperation: root?.operation_name ?? "Unknown operation",
    statusCode: root ? formatStatusLabel(root.status_code) : "UNKNOWN",
    startTimeNs: root ? Number(root.start_time_unix_nano) : 0,
    path: collectTracePath(trace),
  };
}

export function compareOperationDiff(left: TraceResponse, right: TraceResponse): OperationDiffRow[] {
  const byOp = new Map<
    string,
    { leftCount: number; rightCount: number; leftTotalNs: number; rightTotalNs: number }
  >();
  for (const s of left.spans) {
    const sig = spanSignature(s);
    const cur = byOp.get(sig) ?? { leftCount: 0, rightCount: 0, leftTotalNs: 0, rightTotalNs: 0 };
    cur.leftCount += 1;
    cur.leftTotalNs += Number(s.duration_ns) || 0;
    byOp.set(sig, cur);
  }
  for (const s of right.spans) {
    const sig = spanSignature(s);
    const cur = byOp.get(sig) ?? { leftCount: 0, rightCount: 0, leftTotalNs: 0, rightTotalNs: 0 };
    cur.rightCount += 1;
    cur.rightTotalNs += Number(s.duration_ns) || 0;
    byOp.set(sig, cur);
  }
  return [...byOp.entries()]
    .map(([signature, stats]) => {
      const leftTotalMs = stats.leftTotalNs / 1e6;
      const rightTotalMs = stats.rightTotalNs / 1e6;
      return {
        signature,
        leftCount: stats.leftCount,
        rightCount: stats.rightCount,
        leftTotalMs,
        rightTotalMs,
        deltaMs: rightTotalMs - leftTotalMs,
      };
    })
    .sort((a, b) => Math.abs(b.deltaMs) - Math.abs(a.deltaMs));
}

export function compareTracePaths(left: TraceResponse, right: TraceResponse): TracePathDiff {
  const leftPath = collectTracePath(left);
  const rightPath = collectTracePath(right);
  const rightSet = new Set(rightPath);
  const leftSet = new Set(leftPath);
  return {
    shared: leftPath.filter((item) => rightSet.has(item)),
    leftOnly: leftPath.filter((item) => !rightSet.has(item)),
    rightOnly: rightPath.filter((item) => !leftSet.has(item)),
  };
}

function formatSignedDuration(deltaMs: number, baselineMs?: number): string {
  const sign = deltaMs > 0 ? "+" : "";
  const base = `${sign}${deltaMs.toFixed(2)}ms`;
  if (baselineMs === undefined || baselineMs <= 0) return base;
  const pct = (deltaMs / baselineMs) * 100;
  return `${base} (${pct > 0 ? "+" : ""}${pct.toFixed(1)}%)`;
}

function compareStatus(left: string, right: string): string {
  return left === right ? left : `${left} -> ${right}`;
}

function DiffPathList({ items }: { items: string[] }) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) {
    return <p className="m-0 text-xs text-[var(--text)]">None</p>;
  }
  const visible = expanded ? items : items.slice(0, 4);
  const hidden = items.length - visible.length;
  return (
    <p className="m-0 text-xs text-[var(--text)]">
      {visible.join(", ")}
      {hidden > 0 && (
        <>
          {" "}
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="text-[var(--brand)] hover:underline"
          >
            +{hidden} more
          </button>
        </>
      )}
      {expanded && items.length > 4 && (
        <>
          {" "}
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="text-[var(--brand)] hover:underline"
          >
            Show less
          </button>
        </>
      )}
    </p>
  );
}

export default function TraceCompare({
  initialLeftTraceId = "",
  initialRightTraceId = "",
}: TraceCompareProps) {
  const { tenantId } = useTenantContext();
  const runtime = useRuntime();
  const navigate = useNavigate();
  const { format } = useTimeDisplay();
  const [leftTraceId, setLeftTraceId] = useState(initialLeftTraceId);
  const [rightTraceId, setRightTraceId] = useState(initialRightTraceId);
  const [submittedLeftId, setSubmittedLeftId] = useState(initialLeftTraceId.trim());
  const [submittedRightId, setSubmittedRightId] = useState(initialRightTraceId.trim());

  useEffect(() => {
    setLeftTraceId(initialLeftTraceId);
    setRightTraceId(initialRightTraceId);
    setSubmittedLeftId(initialLeftTraceId.trim());
    setSubmittedRightId(initialRightTraceId.trim());
  }, [initialLeftTraceId, initialRightTraceId]);

  const leftId = leftTraceId.trim();
  const rightId = rightTraceId.trim();

  const leftQuery = useQuery({
    queryKey: ["trace-compare", tenantId, "left", submittedLeftId],
    queryFn: () => runtime.traces.get(tenantId, submittedLeftId),
    enabled: Boolean(submittedLeftId),
  });
  const rightQuery = useQuery({
    queryKey: ["trace-compare", tenantId, "right", submittedRightId],
    queryFn: () => runtime.traces.get(tenantId, submittedRightId),
    enabled: Boolean(submittedRightId),
  });

  const leftTrace = leftQuery.data;
  const rightTrace = rightQuery.data;
  const leftSummary = useMemo(() => (leftTrace ? summarizeTrace(leftTrace) : null), [leftTrace]);
  const rightSummary = useMemo(() => (rightTrace ? summarizeTrace(rightTrace) : null), [rightTrace]);
  const comparison = useMemo(
    () => (leftTrace && rightTrace ? compareTracePaths(leftTrace, rightTrace) : null),
    [leftTrace, rightTrace],
  );
  const operationDiff = useMemo(
    () => (leftTrace && rightTrace ? compareOperationDiff(leftTrace, rightTrace) : []),
    [leftTrace, rightTrace],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmittedLeftId(leftId);
    setSubmittedRightId(rightId);
    void navigate({
      to: "/traces/compare",
      search: {
        left: leftId || undefined,
        right: rightId || undefined,
      },
    });
  };

  const handleSwap = () => {
    setLeftTraceId(rightTraceId);
    setRightTraceId(leftTraceId);
    setSubmittedLeftId(rightId);
    setSubmittedRightId(leftId);
    void navigate({
      to: "/traces/compare",
      search: {
        left: rightId || undefined,
        right: leftId || undefined,
      },
    });
  };

  return (
    <section className="page-stack">
      <div className="page-header">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Traces</div>
          <h1>Trace comparison</h1>
        </div>
        <Link to="/traces" className="secondary-link">
          Back to traces
        </Link>
      </div>

      <Panel eyebrow="Compare" title="Choose two traces">
        <form onSubmit={handleSubmit} className="grid gap-3 lg:grid-cols-[1fr_1fr_auto]">
          <label className="flex flex-col gap-1">
            <span className="field-label">Left trace</span>
            <Input
              value={leftTraceId}
              onChange={(event) => setLeftTraceId(event.target.value)}
              placeholder="trace id"
              aria-label="Left trace id"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="field-label">Right trace</span>
            <Input
              value={rightTraceId}
              onChange={(event) => setRightTraceId(event.target.value)}
              placeholder="trace id"
              aria-label="Right trace id"
            />
          </label>
          <div className="flex items-end gap-2">
            <Button type="submit" disabled={!leftId || !rightId}>
              Compare
            </Button>
            <Button type="button" variant="secondary" onClick={handleSwap} disabled={!leftId && !rightId}>
              Swap
            </Button>
          </div>
        </form>
      </Panel>

      {!submittedLeftId || !submittedRightId ? (
        <EmptyState
          title="Enter two trace IDs"
          description="Paste a baseline trace on the left and the candidate trace on the right to see the diff."
        />
      ) : leftQuery.isLoading || rightQuery.isLoading ? (
        <LoadingState>Loading trace comparison…</LoadingState>
      ) : leftQuery.error || rightQuery.error ? (
        <ErrorState
          title="Trace comparison unavailable"
          description="One of the traces could not be loaded. Check both trace IDs and try again."
          onRetry={() => {
            void leftQuery.refetch();
            void rightQuery.refetch();
          }}
        />
      ) : leftTrace && rightTrace ? (
        <>
          <Panel eyebrow="Delta" title="Comparison summary">
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <MetricCard
                label="Duration delta"
                value={formatSignedDuration(
                  rightSummary && leftSummary ? rightSummary.durationMs - leftSummary.durationMs : 0,
                  leftSummary?.durationMs,
                )}
                tone="info"
              />
              <MetricCard
                label="Span delta"
                value={rightTrace.spans.length - leftTrace.spans.length}
                tone="info"
              />
              <MetricCard
                label="Root service"
                value={`${leftSummary?.rootService ?? "Unknown service"} → ${rightSummary?.rootService ?? "Unknown service"}`}
                tone="info"
              />
              <MetricCard
                label="Status"
                value={compareStatus(
                  leftSummary?.statusCode ?? "UNKNOWN",
                  rightSummary?.statusCode ?? "UNKNOWN",
                )}
                tone={rightSummary?.statusCode === "ERROR" ? "bad" : "good"}
              />
            </div>
            <div className="mt-4 grid gap-3 md:grid-cols-3">
              <div className="rounded border border-[var(--border)] bg-[var(--surface-inset)] p-3">
                <div className="field-label mb-1">Shared path</div>
                <DiffPathList items={comparison?.shared ?? []} />
              </div>
              <div className="rounded border border-[var(--border)] bg-[var(--surface-inset)] p-3">
                <div className="field-label mb-1">Left only</div>
                <DiffPathList items={comparison?.leftOnly ?? []} />
              </div>
              <div className="rounded border border-[var(--border)] bg-[var(--surface-inset)] p-3">
                <div className="field-label mb-1">Right only</div>
                <DiffPathList items={comparison?.rightOnly ?? []} />
              </div>
            </div>
            {operationDiff.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <div className="field-label mb-2">Operation duration diff</div>
                <table className="w-full text-xs" aria-label="Operation duration diff">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-left text-[var(--muted)]">
                      <th className="py-1 pr-3">Operation</th>
                      <th className="py-1 pr-3">Left (ms)</th>
                      <th className="py-1 pr-3">Right (ms)</th>
                      <th className="py-1">Delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {operationDiff.map((row) => (
                      <tr key={row.signature} className="border-b border-[var(--border)] last:border-0">
                        <td className="py-1.5 pr-3 font-mono">{row.signature}</td>
                        <td className="py-1.5 pr-3 tabular-nums">
                          {row.leftTotalMs.toFixed(2)} ({row.leftCount})
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums">
                          {row.rightTotalMs.toFixed(2)} ({row.rightCount})
                        </td>
                        <td
                          className={`py-1.5 tabular-nums font-semibold ${
                            row.deltaMs > 0
                              ? "text-[var(--bad)]"
                              : row.deltaMs < 0
                                ? "text-[var(--good)]"
                                : "text-[var(--muted)]"
                          }`}
                        >
                          {formatSignedDuration(row.deltaMs, row.leftTotalMs)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <div className="grid gap-3 lg:grid-cols-2">
            <TraceSummaryPanel label="Baseline" trace={leftTrace} format={format} tone="info" />
            <TraceSummaryPanel
              label="Comparison"
              trace={rightTrace}
              format={format}
              tone={rightTrace.spans[0]?.status_code === "ERROR" ? "bad" : "good"}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

function TraceSummaryPanel({
  label,
  trace,
  format,
  tone,
}: {
  label: string;
  trace: TraceResponse;
  format: TimeFormat;
  tone: "info" | "good" | "bad" | "warn";
}) {
  const summary = summarizeTrace(trace);
  const root = sortedSpans(trace)[0];
  const errorSpans = trace.spans.filter((s) => s.status_code === "ERROR");

  return (
    <Panel
      eyebrow={label}
      title={
        <CopyableText value={trace.trace_id} label="Copy trace id" mono>
          <span title={trace.trace_id}>{trace.trace_id.substring(0, 16)}…</span>
        </CopyableText>
      }
      actions={
        <Link to="/traces/$traceId" params={{ traceId: trace.trace_id }} className="secondary-link">
          Open full trace
        </Link>
      }
    >
      <div className="mb-3 flex items-center gap-2">
        <Badge tone={tone}>{summary.statusCode}</Badge>
        <span className="text-xs text-[var(--muted)]">
          {summary.spanCount} spans, {summary.errorCount} errors
        </span>
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <MetricCard label="Duration" value={`${summary.durationMs.toFixed(2)}ms`} tone="info" />
        <MetricCard
          label="Services"
          value={new Set(trace.spans.map((span) => span.service_name)).size}
          tone="info"
        />
      </div>

      <dl className="mt-4 grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
        <DlRow label="root service" copyValue={summary.rootService}>
          {summary.rootService}
        </DlRow>
        <DlRow label="root operation" copyValue={summary.rootOperation}>
          {summary.rootOperation}
        </DlRow>
        <DlRow label="start time">
          {root ? formatTimestamp(root.start_time_unix_nano, format) : "Unknown"}
        </DlRow>
        <DlRow label="trace id" copyValue={trace.trace_id}>
          {trace.trace_id}
        </DlRow>
      </dl>
      {errorSpans.length > 0 && (
        <div className="mt-3 rounded border border-[var(--bad)] bg-[var(--surface-inset)] p-2.5 text-xs">
          <div className="field-label mb-1 text-[var(--bad)]">Error spans</div>
          <ul className="m-0 space-y-1 pl-4">
            {errorSpans.slice(0, 4).map((span) => (
              <li key={span.span_id}>
                <span className="font-mono font-semibold">
                  {span.service_name} · {span.operation_name}
                </span>
                {span.status_message ? `: ${span.status_message}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}
