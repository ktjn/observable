import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { Span, SpanEvent } from "../api/traces";
import { LogCorrelatedList } from "../components/LogCorrelatedList";
import { useTimeDisplay } from "../lib/timeDisplay";
import { formatTimestamp } from "../utils/formatTimestamp";
import { infraLinks, parseInfraLinkParams, type InfraLink } from "../utils/infraLinks";
import { formatStatusLabel } from "../utils/traceStatus";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { MetricCard } from "../components/ui/metric-card";
import { Panel } from "../components/ui/panel";
import { CopyButton, CopyableText } from "../components/ui/copy-button";
import { DlRow } from "../components/ui/dl-row";

function toBigIntNs(value: number | string | undefined): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) return BigInt(trimmed);
    const num = Number(trimmed);
    return Number.isFinite(num) ? BigInt(Math.round(num)) : 0n;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return BigInt(Math.round(value));
  }
  return 0n;
}

function nsDiffMs(laterNs: bigint, earlierNs: bigint): number {
  const diff = laterNs - earlierNs;
  return Number(diff) / 1e6;
}

function computeSpanSelfTimeMs(span: Span, directChildren: Span[]): number {
  const parentStart = toBigIntNs(span.start_time_unix_nano);
  const parentEnd = parentStart + toBigIntNs(span.duration_ns);
  if (parentEnd <= parentStart) return 0;
  const clamped = directChildren
    .map((child) => {
      const cs = toBigIntNs(child.start_time_unix_nano);
      const ce = cs + toBigIntNs(child.duration_ns);
      return {
        start: cs > parentStart ? cs : parentStart,
        end: ce < parentEnd ? ce : parentEnd,
      };
    })
    .filter((interval) => interval.end > interval.start)
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  let childCovered = 0n;
  let curStart: bigint | null = null;
  let curEnd: bigint | null = null;
  for (const interval of clamped) {
    if (curStart === null || curEnd === null) {
      curStart = interval.start;
      curEnd = interval.end;
    } else if (interval.start <= curEnd) {
      if (interval.end > curEnd) curEnd = interval.end;
    } else {
      childCovered += curEnd - curStart;
      curStart = interval.start;
      curEnd = interval.end;
    }
  }
  if (curStart !== null && curEnd !== null) {
    childCovered += curEnd - curStart;
  }
  const selfNs = parentEnd - parentStart - childCovered;
  return selfNs > 0n ? Number(selfNs) / 1e6 : 0;
}

function downloadJsonFile(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

interface Props {
  traceId: string;
  spans: Span[];
  events?: SpanEvent[];
  initialSpanId?: string;
  onSelectSpan?: (spanId: string | undefined) => void;
}

function mergedInfraLinks(spans: Span[]): InfraLink[] {
  const seen = new Set<string>();
  const result: InfraLink[] = [];
  for (const span of spans) {
    for (const link of infraLinks(span.resource_attributes ?? {})) {
      if (!seen.has(link.href)) {
        seen.add(link.href);
        result.push(link);
      }
    }
  }
  return result;
}

function buildDepthMap(spans: Span[]): Map<string, number> {
  const parentOf = new Map(spans.map((s) => [s.span_id, s.parent_span_id]));
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  function depth(id: string): number {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parent = parentOf.get(id);
    const d = parent && parentOf.has(parent) && !visiting.has(parent) ? depth(parent) + 1 : 0;
    visiting.delete(id);
    memo.set(id, d);
    return d;
  }
  for (const s of spans) depth(s.span_id);
  return memo;
}

function sortSpansTree(spans: Span[]): Span[] {
  const byId = new Map(spans.map((s) => [s.span_id, s]));
  const childrenMap = new Map<string, Span[]>();
  const roots: Span[] = [];

  for (const span of spans) {
    const parentId = span.parent_span_id;
    if (parentId && parentId !== span.span_id && byId.has(parentId)) {
      const list = childrenMap.get(parentId) ?? [];
      list.push(span);
      childrenMap.set(parentId, list);
    } else {
      roots.push(span);
    }
  }

  const byStartTime = (a: Span, b: Span) => Number(a.start_time_unix_nano) - Number(b.start_time_unix_nano);
  roots.sort(byStartTime);
  for (const list of childrenMap.values()) {
    list.sort(byStartTime);
  }

  const ordered: Span[] = [];
  const visited = new Set<string>();

  function visit(span: Span) {
    if (visited.has(span.span_id)) return;
    visited.add(span.span_id);
    ordered.push(span);
    for (const child of childrenMap.get(span.span_id) ?? []) {
      visit(child);
    }
  }

  for (const root of roots) visit(root);
  for (const span of [...spans].sort(byStartTime)) {
    visit(span);
  }
  return ordered;
}

export function computeCriticalPathIds(spans: Span[]): Set<string> {
  if (spans.length === 0) return new Set();
  const byId = new Map(spans.map((s) => [s.span_id, s]));
  const childrenMap = new Map<string, Span[]>();
  const roots: Span[] = [];
  for (const s of spans) {
    if (s.parent_span_id && s.parent_span_id !== s.span_id && byId.has(s.parent_span_id)) {
      const list = childrenMap.get(s.parent_span_id) ?? [];
      list.push(s);
      childrenMap.set(s.parent_span_id, list);
    } else {
      roots.push(s);
    }
  }
  const memo = new Map<string, { score: bigint; path: string[] }>();
  const visiting = new Set<string>();
  function spanEndNs(span: Span): bigint {
    const start = toBigIntNs(span.start_time_unix_nano);
    const end = toBigIntNs(span.end_time_unix_nano);
    const fromDur = start + toBigIntNs(span.duration_ns);
    return end >= start ? end : fromDur;
  }
  function bestBranch(spanId: string): { score: bigint; path: string[] } {
    const cached = memo.get(spanId);
    if (cached) return cached;
    if (visiting.has(spanId)) return { score: 0n, path: [] };
    const span = byId.get(spanId);
    if (!span) return { score: 0n, path: [] };
    visiting.add(spanId);
    let blockingChild: Span | null = null;
    let blockingChildEnd = -1n;
    for (const child of childrenMap.get(spanId) ?? []) {
      const childEnd = spanEndNs(child);
      if (
        blockingChild === null ||
        childEnd > blockingChildEnd ||
        (childEnd === blockingChildEnd &&
          toBigIntNs(child.duration_ns) > toBigIntNs(blockingChild.duration_ns))
      ) {
        blockingChild = child;
        blockingChildEnd = childEnd;
      }
    }
    const childRes = blockingChild ? bestBranch(blockingChild.span_id) : { score: 0n, path: [] };
    visiting.delete(spanId);
    const selfDur = toBigIntNs(span.duration_ns);
    const endScore = spanEndNs(span) > childRes.score ? spanEndNs(span) : childRes.score;
    const res = {
      score: blockingChild ? endScore : selfDur,
      path: [spanId, ...childRes.path],
    };
    memo.set(spanId, res);
    return res;
  }
  let top: { score: bigint; path: string[] } = { score: -1n, path: [] };
  for (const root of roots) {
    const res = bestBranch(root.span_id);
    if (res.score > top.score) top = res;
  }
  return new Set(top.path);
}

const OTEL_SPECIAL_ATTR_KEYS = new Set([
  "db.system",
  "db.system.name",
  "db.name",
  "db.namespace",
  "db.operation",
  "db.operation.name",
  "db.statement",
  "db.query.text",
  "http.method",
  "http.request.method",
  "http.url",
  "http.target",
  "url.full",
  "url.path",
  "http.status_code",
  "http.response.status_code",
]);

const SERVICE_COLORS = [
  "var(--ds-color-data-series-1)",
  "var(--ds-color-data-series-2)",
  "var(--ds-color-data-series-3)",
  "var(--ds-color-data-series-4)",
  "var(--ds-color-data-series-5)",
  "var(--ds-color-data-series-6)",
  "var(--ds-color-data-series-7)",
  "var(--ds-color-data-series-8)",
];
const SERVICE_OTHER_COLOR = "var(--ds-color-data-series-other)";

function serviceColor(name: string, uniqueServices: string[]): string {
  const index = uniqueServices.indexOf(name);
  if (index < 0 || index >= SERVICE_COLORS.length) {
    return SERVICE_OTHER_COLOR;
  }
  return SERVICE_COLORS[index];
}

function TimeRuler({ totalMs, fullWidth = false }: { totalMs: number; fullWidth?: boolean }) {
  const ticks = [0, 0.25, 0.5, 0.75, 1.0];
  return (
    <div className="flex items-center mb-1 select-none" aria-hidden="true">
      {!fullWidth && <span className="w-[260px] shrink-0" />}
      <div className="flex-1 relative h-4">
        {ticks.map((t) => (
          <span
            key={t}
            className="absolute text-[10px] text-[var(--muted)] -translate-x-1/2 top-0"
            style={{ left: `${t * 100}%` }}
          >
            {(totalMs * t).toFixed(1)}ms
          </span>
        ))}
      </div>
      {!fullWidth && <span className="w-[60px] shrink-0" />}
    </div>
  );
}

function SectionHeader({ children }: { children: ReactNode }) {
  return (
    <h3 className="m-0 mt-4 mb-2 text-xs font-bold uppercase text-[var(--muted)] border-b border-[var(--border)] pb-1">
      {children}
    </h3>
  );
}

function SpanContextPanel({
  span,
  events,
  traceStartNs,
  traceTotalMs,
  selfTimeMs,
  hasParentSpan,
  onSelectSpan,
  onClose,
}: {
  span: Span;
  events: SpanEvent[];
  traceStartNs: bigint;
  traceTotalMs: number;
  selfTimeMs: number;
  hasParentSpan: boolean;
  onSelectSpan: (spanId: string) => void;
  onClose: () => void;
}) {
  const { format } = useTimeDisplay();
  const attrs = span.attributes ?? {};
  const dbSystem = (attrs["db.system.name"] ?? attrs["db.system"]) as string | undefined;
  const dbName = (attrs["db.namespace"] ?? attrs["db.name"]) as string | undefined;
  const dbOp = (attrs["db.operation.name"] ?? attrs["db.operation"]) as string | undefined;
  const dbStatement = (attrs["db.query.text"] ?? attrs["db.statement"]) as string | undefined;

  const httpMethod = (attrs["http.request.method"] ?? attrs["http.method"]) as string | undefined;
  const httpUrl = (attrs["url.full"] ?? attrs["url.path"] ?? attrs["http.url"] ?? attrs["http.target"]) as
    | string
    | undefined;
  const httpStatus = (attrs["http.response.status_code"] ?? attrs["http.status_code"]) as
    | string
    | number
    | undefined;

  const remainingAttrs = Object.entries(attrs).filter(([k]) => !OTEL_SPECIAL_ATTR_KEYS.has(k));

  const spanInfraLinks = infraLinks(span.resource_attributes ?? {});
  const hasResourceSection =
    Object.keys(span.resource_attributes ?? {}).length > 0 || spanInfraLinks.length > 0;

  const startFormatted = formatTimestamp(span.start_time_unix_nano, format);
  const offsetMs = Math.max(0, nsDiffMs(toBigIntNs(span.start_time_unix_nano), traceStartNs));
  const durationMs = Number(toBigIntNs(span.duration_ns)) / 1e6;
  const tracePct = traceTotalMs > 0 ? Math.min(100, (durationMs / traceTotalMs) * 100) : 0;

  return (
    <aside
      aria-label="Selected span context"
      className="w-[320px] shrink-0 self-start border border-[var(--border)] bg-[var(--surface)] p-4 max-[900px]:w-full max-h-[calc(100vh-200px)] overflow-y-auto"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Selected Span</div>
          <h2 className="m-0 text-base font-bold text-[var(--text-strong)]">Context Properties</h2>
        </div>
        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={onClose}>
          Close
        </Button>
      </div>

      <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
        <DlRow label="trace_id" copyValue={span.trace_id}>
          <span title={span.trace_id}>{span.trace_id.substring(0, 16)}…</span>
        </DlRow>
        <DlRow label="span_id" copyValue={span.span_id}>
          <span title={span.span_id}>{span.span_id.substring(0, 16)}</span>
        </DlRow>
        {span.parent_span_id && (
          <DlRow label="parent_span_id" copyValue={span.parent_span_id}>
            {hasParentSpan ? (
              <button
                type="button"
                aria-label={`Select parent span ${span.parent_span_id}`}
                onClick={() => onSelectSpan(span.parent_span_id as string)}
                className="font-mono text-[var(--brand)] hover:underline"
              >
                {span.parent_span_id}
              </button>
            ) : (
              <span className="font-mono">{span.parent_span_id}</span>
            )}
          </DlRow>
        )}
        <DlRow label="service" copyValue={span.service_name}>
          <Link
            to="/services/$serviceId"
            params={{ serviceId: span.service_name }}
            className="text-[var(--brand)] hover:underline"
          >
            {span.service_name}
          </Link>
        </DlRow>
        {span.service_version && <DlRow label="version">{span.service_version}</DlRow>}
        <DlRow label="operation">{span.operation_name}</DlRow>
        <DlRow label="kind">{span.span_kind}</DlRow>
        <DlRow label="status">
          <Badge tone={span.status_code === "ERROR" ? "bad" : "good"}>
            {formatStatusLabel(span.status_code)}
          </Badge>
        </DlRow>
        {span.status_message && <DlRow label="status message">{span.status_message}</DlRow>}
        <DlRow label="duration">
          {durationMs.toFixed(2)}ms ({tracePct.toFixed(1)}%)
        </DlRow>
        <DlRow label="self time">{selfTimeMs.toFixed(2)}ms</DlRow>
        <DlRow label="offset">+{offsetMs.toFixed(2)}ms</DlRow>
        <DlRow label="start time">{startFormatted}</DlRow>
      </dl>

      {dbSystem && (
        <>
          <SectionHeader>DB Operation</SectionHeader>
          <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
            <DlRow label="system">{dbSystem}</DlRow>
            {dbName && <DlRow label="database">{dbName}</DlRow>}
            {dbOp && <DlRow label="operation">{dbOp}</DlRow>}
          </dl>
          {dbStatement && (
            <div className="relative mt-2">
              <pre className="text-[11px] p-2 pr-6 bg-[var(--surface-inset)] border border-[var(--border)] overflow-x-auto whitespace-pre-wrap break-all">
                {dbStatement}
              </pre>
              <CopyButton
                value={dbStatement}
                label="Copy statement"
                visibility="always"
                className="absolute right-1 top-1"
              />
            </div>
          )}
        </>
      )}

      {httpMethod && (
        <>
          <SectionHeader>HTTP</SectionHeader>
          <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
            <DlRow label="method">{httpMethod}</DlRow>
            {httpUrl && <DlRow label="url">{httpUrl}</DlRow>}
            {httpStatus !== undefined && <DlRow label="status_code">{String(httpStatus)}</DlRow>}
          </dl>
        </>
      )}

      {events.length > 0 && (
        <>
          <SectionHeader>Span Events</SectionHeader>
          <div className="space-y-2">
            {events.map((e) => {
              const offsetMs = (e.timestamp_unix_nano - span.start_time_unix_nano) / 1e6;
              return (
                <div
                  key={e.event_index}
                  className="text-xs border border-[var(--border)] p-2 bg-[var(--surface-inset)]"
                >
                  <div className="flex justify-between">
                    <span className="font-bold text-[var(--text-strong)]">{e.name}</span>
                    <span className="text-[var(--muted)]">+{offsetMs.toFixed(2)}ms</span>
                  </div>
                  {e.attributes && Object.keys(e.attributes).length > 0 && (
                    <dl className="mt-1 grid grid-cols-[minmax(88px,auto)_1fr] gap-x-2 gap-y-1 text-[11px]">
                      {Object.entries(e.attributes).map(([k, v]) => (
                        <div key={k} className="contents">
                          <dt className="text-[var(--muted)] font-bold break-all">{k}</dt>
                          <dd className="m-0 break-all">{String(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {remainingAttrs.length > 0 && (
        <>
          <SectionHeader>Attributes</SectionHeader>
          <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
            {remainingAttrs.map(([k, v]) => (
              <DlRow key={k} label={k} copyValue={String(v)}>
                {String(v)}
              </DlRow>
            ))}
          </dl>
        </>
      )}

      {hasResourceSection && (
        <>
          <SectionHeader>Resource / Infrastructure</SectionHeader>
          {Object.keys(span.resource_attributes ?? {}).length > 0 && (
            <dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2 text-xs">
              {Object.entries(span.resource_attributes ?? {}).map(([k, v]) => (
                <DlRow key={k} label={k} copyValue={String(v)}>
                  {String(v)}
                </DlRow>
              ))}
            </dl>
          )}
          {spanInfraLinks.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-2">
              {spanInfraLinks.map((link) => {
                const { entityType, entityId } = parseInfraLinkParams(link.href);
                return (
                  <Link
                    key={link.href}
                    to="/infrastructure/$entityType/$entityId"
                    params={{ entityType, entityId }}
                    className="text-xs px-2 py-0.5 bg-[var(--surface-subtle)] text-[var(--text)] border border-[var(--border)] no-underline hover:border-[var(--brand)] hover:text-[var(--brand)]"
                  >
                    {link.label}
                  </Link>
                );
              })}
            </div>
          )}
        </>
      )}
    </aside>
  );
}

export function TraceDetail({ traceId, spans, events, initialSpanId, onSelectSpan }: Props) {
  const [selectedSpanId, setSelectedSpanId] = useState<string | undefined>(initialSpanId);
  const [spanSearch, setSpanSearch] = useState("");
  const [viewMode, setViewMode] = useState<"waterfall" | "flamegraph" | "list">("waterfall");
  const [listSortBy, setListSortBy] = useState<"start" | "duration" | "self">("start");
  const [showServiceBreakdown, setShowServiceBreakdown] = useState(false);
  const [showCriticalPath, setShowCriticalPath] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setSelectedSpanId(initialSpanId);
  }, [initialSpanId]);

  function selectSpan(next: string | undefined) {
    setSelectedSpanId(next);
    onSelectSpan?.(next);
  }

  const hasSpans = spans.length > 0;
  const minStartNs = useMemo(() => {
    if (!hasSpans) return 0n;
    let min = toBigIntNs(spans[0].start_time_unix_nano);
    for (const s of spans) {
      const v = toBigIntNs(s.start_time_unix_nano);
      if (v < min) min = v;
    }
    return min;
  }, [spans, hasSpans]);
  const maxEndNs = useMemo(() => {
    if (!hasSpans) return 0n;
    let max = toBigIntNs(spans[0].end_time_unix_nano);
    for (const s of spans) {
      const v = toBigIntNs(s.end_time_unix_nano);
      if (v > max) max = v;
    }
    return max;
  }, [spans, hasSpans]);
  const totalNsBig = hasSpans && maxEndNs > minStartNs ? maxEndNs - minStartNs : 1n;
  const totalMs = hasSpans && maxEndNs > minStartNs ? nsDiffMs(maxEndNs, minStartNs) : 0;

  const infraPills = mergedInfraLinks(spans);
  const depthMap = useMemo(() => buildDepthMap(spans), [spans]);
  const orderedSpans = useMemo(() => sortSpansTree(spans), [spans]);
  const spanById = useMemo(() => new Map(spans.map((s) => [s.span_id, s])), [spans]);
  const directChildrenMap = useMemo(() => {
    const map = new Map<string, Span[]>();
    for (const s of spans) {
      if (s.parent_span_id && spanById.has(s.parent_span_id) && s.parent_span_id !== s.span_id) {
        const list = map.get(s.parent_span_id) ?? [];
        list.push(s);
        map.set(s.parent_span_id, list);
      }
    }
    return map;
  }, [spans, spanById]);
  const childrenCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const [parentId, kids] of directChildrenMap.entries()) {
      map.set(parentId, kids.length);
    }
    return map;
  }, [directChildrenMap]);
  const selfTimeMsMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of spans) {
      map.set(s.span_id, computeSpanSelfTimeMs(s, directChildrenMap.get(s.span_id) ?? []));
    }
    return map;
  }, [spans, directChildrenMap]);
  const eventsBySpanId = useMemo(() => {
    const map = new Map<string, SpanEvent[]>();
    for (const ev of events ?? []) {
      const list = map.get(ev.span_id) ?? [];
      list.push(ev);
      map.set(ev.span_id, list);
    }
    return map;
  }, [events]);

  const hiddenDescendantCountMap = useMemo(() => {
    const parentOf = new Map(spans.map((s) => [s.span_id, s.parent_span_id]));
    const counts = new Map<string, number>();
    for (const s of spans) {
      let cur = s.parent_span_id;
      const seen = new Set<string>([s.span_id]);
      while (cur && !seen.has(cur) && spanById.has(cur)) {
        seen.add(cur);
        counts.set(cur, (counts.get(cur) ?? 0) + 1);
        cur = parentOf.get(cur);
      }
    }
    return counts;
  }, [spans, spanById]);

  const visibleSpans = useMemo(() => {
    const parentOf = new Map(spans.map((s) => [s.span_id, s.parent_span_id]));
    return orderedSpans.filter((s) => {
      let cur = s.parent_span_id;
      const seen = new Set<string>([s.span_id]);
      while (cur && !seen.has(cur) && spanById.has(cur)) {
        if (collapsedIds.has(cur)) return false;
        seen.add(cur);
        cur = parentOf.get(cur);
      }
      return true;
    });
  }, [orderedSpans, collapsedIds, spans, spanById]);

  const searchLower = spanSearch.trim().toLowerCase();
  const matchedSpanIds = useMemo(() => {
    if (!searchLower) return new Set<string>();
    const set = new Set<string>();
    for (const s of spans) {
      const hay = `${s.service_name} ${s.operation_name} ${Object.entries(s.attributes ?? {})
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(" ")}`.toLowerCase();
      if (hay.includes(searchLower)) set.add(s.span_id);
    }
    return set;
  }, [spans, searchLower]);

  const criticalIds = useMemo(
    () => (showCriticalPath ? computeCriticalPathIds(spans) : new Set<string>()),
    [showCriticalPath, spans],
  );

  const selectedSpan = spans.find((s) => s.span_id === selectedSpanId);

  const uniqueServices = [...new Set(spans.map((s) => s.service_name))];
  const errorSpans = orderedSpans.filter((s) => s.status_code === "ERROR");
  const errorCount = errorSpans.length;
  const serviceBreakdown = useMemo(() => {
    const map = new Map<
      string,
      { service: string; spanCount: number; errorCount: number; selfMs: number; totalMs: number }
    >();
    for (const s of spans) {
      const entry = map.get(s.service_name) ?? {
        service: s.service_name,
        spanCount: 0,
        errorCount: 0,
        selfMs: 0,
        totalMs: 0,
      };
      entry.spanCount += 1;
      if (s.status_code === "ERROR") entry.errorCount += 1;
      entry.selfMs += selfTimeMsMap.get(s.span_id) ?? 0;
      entry.totalMs += Number(toBigIntNs(s.duration_ns)) / 1e6;
      map.set(s.service_name, entry);
    }
    return [...map.values()].sort((a, b) => b.selfMs - a.selfMs);
  }, [spans, selfTimeMsMap]);
  const sortedListSpans = useMemo(() => {
    const filtered = searchLower ? orderedSpans.filter((s) => matchedSpanIds.has(s.span_id)) : orderedSpans;
    const copy = [...filtered];
    copy.sort((a, b) => {
      if (listSortBy === "duration") return Number(toBigIntNs(b.duration_ns) - toBigIntNs(a.duration_ns));
      if (listSortBy === "self")
        return (selfTimeMsMap.get(b.span_id) ?? 0) - (selfTimeMsMap.get(a.span_id) ?? 0);
      const cmp = toBigIntNs(a.start_time_unix_nano) - toBigIntNs(b.start_time_unix_nano);
      return cmp < 0n ? -1 : cmp > 0n ? 1 : 0;
    });
    return copy;
  }, [orderedSpans, searchLower, matchedSpanIds, listSortBy, selfTimeMsMap]);
  const logPanelTitle = selectedSpanId
    ? `Exact span logs (${selectedSpanId.substring(0, 8)}…) and trace-level logs`
    : "Trace-correlated logs";

  function jumpToFirstError() {
    const target = errorSpans[0];
    if (!target) return;
    setCollapsedIds(new Set());
    selectSpan(target.span_id);
  }

  function toggleCollapse(spanId: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(spanId)) next.delete(spanId);
      else next.add(spanId);
      return next;
    });
  }

  function collapseAllParents() {
    setCollapsedIds(new Set(childrenCountMap.keys()));
  }

  function expandAllParents() {
    setCollapsedIds(new Set());
  }

  const flamegraphRows = useMemo(() => {
    const byDepth = new Map<number, Span[]>();
    for (const s of visibleSpans) {
      const d = depthMap.get(s.span_id) ?? 0;
      const list = byDepth.get(d) ?? [];
      list.push(s);
      byDepth.set(d, list);
    }
    return [...byDepth.entries()].sort(([a], [b]) => a - b);
  }, [visibleSpans, depthMap]);

  return (
    <section className="page-stack">
      <div className="page-header items-start gap-3">
        <div>
          <div className="text-xs font-bold uppercase text-[var(--muted)]">Traces</div>
          <h1>
            <CopyableText value={traceId} label="Copy trace id" mono>
              <span title={traceId}>{traceId.substring(0, 16)}…</span>
            </CopyableText>
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {errorCount > 0 && (
            <Button variant="secondary" onClick={jumpToFirstError}>
              Jump to first error
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() =>
              downloadJsonFile(`trace-${traceId}.json`, { trace_id: traceId, spans, events: events ?? [] })
            }
          >
            Export JSON
          </Button>
          <Link
            to="/traces/compare"
            search={{ left: traceId }}
            className="inline-flex min-h-7 items-center justify-center border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[11px] font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-subtle)]"
          >
            Compare trace
          </Link>
          <Link to="/traces" className="secondary-link">
            Back to traces
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-3 max-[700px]:grid-cols-2">
        <MetricCard label="Total Spans" value={spans.length} tone="info" />
        <MetricCard label="Duration" value={`${totalMs.toFixed(2)}ms`} tone="info" />
        <MetricCard label="Services" value={uniqueServices.length} tone="info" />
        <MetricCard label="Errors" value={errorCount} tone={errorCount > 0 ? "bad" : "good"} />
      </div>

      <section className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-label="Service color legend">
        {uniqueServices.map((name) => (
          <span key={name} className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rounded-full shrink-0"
              style={{ background: serviceColor(name, uniqueServices) }}
            />
            {name}
          </span>
        ))}
        {uniqueServices.length > 0 && (
          <button
            type="button"
            aria-expanded={showServiceBreakdown}
            onClick={() => setShowServiceBreakdown((v) => !v)}
            className="ml-auto text-xs font-medium text-[var(--brand)] hover:underline"
          >
            Service Time Breakdown
          </button>
        )}
      </section>

      {showServiceBreakdown && (
        <section
          data-testid="service-time-breakdown"
          aria-label="Service time breakdown"
          className="rounded border border-[var(--border)] bg-[var(--surface)] p-3"
        >
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[var(--border)] text-left text-[var(--muted)]">
                <th className="py-1 pr-3">Service</th>
                <th className="py-1 pr-3">Spans</th>
                <th className="py-1 pr-3">Errors</th>
                <th className="py-1 pr-3">Self Time</th>
                <th className="py-1">Trace %</th>
              </tr>
            </thead>
            <tbody>
              {serviceBreakdown.map((item) => {
                const pct = totalMs > 0 ? Math.min(100, (item.selfMs / totalMs) * 100) : 0;
                return (
                  <tr key={item.service} className="border-b border-[var(--border)] last:border-0">
                    <td className="py-1 pr-3 font-medium">
                      <span
                        className="mr-1.5 inline-block h-2 w-2 rounded-full"
                        style={{ background: serviceColor(item.service, uniqueServices) }}
                      />
                      {item.service}
                    </td>
                    <td className="py-1 pr-3 tabular-nums">{item.spanCount}</td>
                    <td className="py-1 pr-3 tabular-nums">{item.errorCount}</td>
                    <td className="py-1 pr-3 tabular-nums">{item.selfMs.toFixed(2)}ms</td>
                    <td className="py-1 tabular-nums">{pct.toFixed(1)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {infraPills.length > 0 && (
        <section aria-label="Infrastructure" className="flex flex-wrap gap-2">
          {infraPills.map((link) => {
            const { entityType, entityId } = parseInfraLinkParams(link.href);
            return (
              <Link
                key={link.href}
                to="/infrastructure/$entityType/$entityId"
                params={{ entityType, entityId }}
                className="text-xs px-2 py-0.5 bg-[var(--surface-subtle)] text-[var(--text)] border border-[var(--border)] no-underline hover:border-[var(--brand)] hover:text-[var(--brand)]"
              >
                {link.label}
              </Link>
            );
          })}
        </section>
      )}

      <Panel eyebrow="Waterfall" title="Spans">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Search spans"
              placeholder="Filter spans by service, operation, or attribute…"
              value={spanSearch}
              onChange={(e) => setSpanSearch(e.target.value)}
              className="min-w-[240px] rounded border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text)]"
            />
            {searchLower && (
              <span data-testid="span-search-count" className="text-xs text-[var(--muted)]">
                {matchedSpanIds.size} / {spans.length} matched
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Button
              variant={viewMode === "waterfall" ? "primary" : "secondary"}
              aria-pressed={viewMode === "waterfall"}
              onClick={() => setViewMode("waterfall")}
            >
              Waterfall view
            </Button>
            <Button
              variant={viewMode === "flamegraph" ? "primary" : "secondary"}
              aria-pressed={viewMode === "flamegraph"}
              onClick={() => setViewMode("flamegraph")}
            >
              Flamegraph
            </Button>
            <Button
              variant={viewMode === "list" ? "primary" : "secondary"}
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
            >
              Span list
            </Button>
            <Button
              variant={showCriticalPath ? "primary" : "secondary"}
              aria-pressed={showCriticalPath}
              onClick={() => setShowCriticalPath((v) => !v)}
            >
              Critical path
            </Button>
            {viewMode !== "list" && (
              <>
                <Button variant="ghost" onClick={collapseAllParents} disabled={childrenCountMap.size === 0}>
                  Collapse all
                </Button>
                <Button variant="ghost" onClick={expandAllParents} disabled={collapsedIds.size === 0}>
                  Expand all
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="flex items-start gap-3 max-[900px]:flex-col">
          <div className="flex-1 min-w-0 overflow-x-auto">
            {viewMode !== "list" && <TimeRuler totalMs={totalMs} fullWidth={viewMode === "flamegraph"} />}
            {viewMode === "list" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-end gap-2 text-xs">
                  <label className="text-[var(--muted)]" htmlFor="span-list-sort">
                    Sort spans:
                  </label>
                  <select
                    id="span-list-sort"
                    value={listSortBy}
                    onChange={(e) => setListSortBy(e.target.value as "start" | "duration" | "self")}
                    className="context-pill themed-select"
                  >
                    <option value="start">Start time</option>
                    <option value="duration">Duration</option>
                    <option value="self">Self time</option>
                  </select>
                </div>
                <table aria-label="Span list" className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-left text-[var(--muted)]">
                      <th className="py-1.5 pr-3">Service</th>
                      <th className="py-1.5 pr-3">Operation</th>
                      <th className="py-1.5 pr-3">Duration</th>
                      <th className="py-1.5 pr-3">Self time</th>
                      <th className="py-1.5 pr-3">%</th>
                      <th className="py-1.5">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedListSpans.map((span) => {
                      const durMs = Number(toBigIntNs(span.duration_ns)) / 1e6;
                      const selfMs = selfTimeMsMap.get(span.span_id) ?? 0;
                      const pct = totalMs > 0 ? Math.min(100, (durMs / totalMs) * 100) : 0;
                      const isSelected = selectedSpanId === span.span_id;
                      return (
                        <tr
                          key={span.span_id}
                          onClick={() => selectSpan(isSelected ? undefined : span.span_id)}
                          className={`cursor-pointer border-b border-[var(--border)] last:border-0 hover:bg-[var(--surface-subtle)] ${
                            isSelected ? "bg-[var(--surface-subtle)]" : ""
                          }`}
                        >
                          <td className="py-1.5 pr-3 font-medium">{span.service_name}</td>
                          <td className="py-1.5 pr-3 font-mono">{span.operation_name}</td>
                          <td className="py-1.5 pr-3 tabular-nums">{durMs.toFixed(2)}ms</td>
                          <td className="py-1.5 pr-3 tabular-nums">{selfMs.toFixed(2)}ms</td>
                          <td className="py-1.5 pr-3 tabular-nums">{pct.toFixed(1)}%</td>
                          <td className="py-1.5">
                            <Badge tone={span.status_code === "ERROR" ? "bad" : "good"}>
                              {formatStatusLabel(span.status_code)}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : viewMode === "flamegraph" ? (
              <div data-testid="trace-flamegraph" className="space-y-1">
                {flamegraphRows.map(([depth, rowSpans]) => (
                  <div key={depth} className="relative h-6 bg-[var(--surface-inset)]">
                    {rowSpans.map((span) => {
                      const offset =
                        (Number(toBigIntNs(span.start_time_unix_nano) - minStartNs) / Number(totalNsBig)) *
                        100;
                      const width = (Number(toBigIntNs(span.duration_ns)) / Number(totalNsBig)) * 100;
                      const isSelected = selectedSpanId === span.span_id;
                      const isMatched = searchLower ? matchedSpanIds.has(span.span_id) : true;
                      const isCrit = criticalIds.has(span.span_id);
                      const bg =
                        span.status_code === "ERROR"
                          ? "var(--bad)"
                          : serviceColor(span.service_name, uniqueServices);
                      return (
                        <button
                          key={span.span_id}
                          type="button"
                          aria-pressed={isSelected}
                          data-critical={isCrit ? "true" : undefined}
                          onClick={() => selectSpan(isSelected ? undefined : span.span_id)}
                          className={`absolute top-0.5 h-5 truncate px-1 text-left text-[10px] text-white ${
                            isSelected ? "ring-2 ring-[var(--text-strong)]" : ""
                          } ${isMatched ? "" : "opacity-35"} ${isCrit ? "ring-1 ring-[var(--warn)]" : ""}`}
                          style={{
                            left: `${offset}%`,
                            width: `${width}%`,
                            minWidth: "2px",
                            background: bg,
                          }}
                          title={`${span.service_name}: ${span.operation_name} (${(Number(toBigIntNs(span.duration_ns)) / 1e6).toFixed(2)}ms)`}
                        >
                          {span.service_name}: {span.operation_name}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : (
              visibleSpans.map((span) => {
                const offset =
                  (Number(toBigIntNs(span.start_time_unix_nano) - minStartNs) / Number(totalNsBig)) * 100;
                const width = (Number(toBigIntNs(span.duration_ns)) / Number(totalNsBig)) * 100;
                const spanEvents = eventsBySpanId.get(span.span_id) ?? [];
                const isSelected = selectedSpanId === span.span_id;
                const depth = depthMap.get(span.span_id) ?? 0;
                const hasChildren = (childrenCountMap.get(span.span_id) ?? 0) > 0;
                const isCollapsed = collapsedIds.has(span.span_id);
                const hiddenDescendants = isCollapsed ? (hiddenDescendantCountMap.get(span.span_id) ?? 0) : 0;
                const isMatched = searchLower ? matchedSpanIds.has(span.span_id) : true;
                const isCrit = criticalIds.has(span.span_id);
                const color =
                  span.status_code === "ERROR"
                    ? "var(--bad)"
                    : serviceColor(span.service_name, uniqueServices);
                const isErrorSpan = span.status_code === "ERROR";
                return (
                  <div
                    key={span.span_id}
                    data-critical={isCrit ? "true" : undefined}
                    className={`flex items-center mb-1 ${isMatched ? "" : "opacity-35"} ${
                      isCrit ? "ring-1 ring-[var(--warn)]" : ""
                    }`}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        aria-label={`${isCollapsed ? "Expand" : "Collapse"} children of ${span.span_id}`}
                        onClick={() => toggleCollapse(span.span_id)}
                        className="mr-1 w-4 shrink-0 text-center font-mono text-[10px] text-[var(--muted)] hover:text-[var(--text)]"
                      >
                        {isCollapsed ? "+" : "−"}
                      </button>
                    ) : (
                      <span className="mr-1 w-4 shrink-0" />
                    )}
                    {/* biome-ignore lint/a11y/useSemanticElements: the waterfall row contains flow content (nested divs for the span bars) and a <button> may only contain phrasing content */}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => selectSpan(isSelected ? undefined : span.span_id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectSpan(isSelected ? undefined : span.span_id);
                        }
                      }}
                      className={`flex flex-1 min-w-0 items-center cursor-pointer px-0 py-0.5 ${
                        isSelected ? "bg-[var(--surface-subtle)]" : "bg-transparent"
                      } ${isErrorSpan ? "border-l-2 border-l-[var(--bad)]" : ""}`}
                    >
                      <span
                        className="w-[240px] overflow-hidden text-ellipsis whitespace-nowrap text-xs shrink-0"
                        style={{ paddingLeft: `${depth * 12}px` }}
                        title={`${span.service_name}: ${span.operation_name}`}
                      >
                        {span.service_name}: {span.operation_name}
                        <span className="ml-1 text-[10px] text-[var(--muted)] font-mono">
                          [{span.span_kind}]
                        </span>
                        {hiddenDescendants > 0 && (
                          <Badge tone="neutral" className="ml-1">
                            +{hiddenDescendants}
                          </Badge>
                        )}
                        {isErrorSpan && (
                          <Badge tone="bad" className="ml-1.5">
                            ERROR
                          </Badge>
                        )}
                      </span>
                      <div className="flex-1 relative h-4 bg-[var(--surface-inset)]">
                        <div
                          className="absolute h-full"
                          style={{
                            left: `${offset}%`,
                            width: `${Math.max(width, 0.5)}%`,
                            background: color,
                          }}
                          title={`${(Number(toBigIntNs(span.duration_ns)) / 1e6).toFixed(2)}ms`}
                        />
                        {spanEvents.map((ev) => {
                          const evOffset = Math.min(
                            100,
                            Math.max(
                              0,
                              (Number(toBigIntNs(ev.timestamp_unix_nano) - minStartNs) / Number(totalNsBig)) *
                                100,
                            ),
                          );
                          return (
                            <span
                              key={`${ev.span_id}-${ev.name}-${ev.timestamp_unix_nano}`}
                              aria-hidden="true"
                              title={`Event: ${ev.name}`}
                              className="absolute top-0.5 h-3 w-1 rounded-full bg-[var(--text-strong)]"
                              style={{ left: `${evOffset}%` }}
                            />
                          );
                        })}
                      </div>
                      <span className="w-[60px] text-right text-xs shrink-0">
                        {(Number(toBigIntNs(span.duration_ns)) / 1e6).toFixed(2)}ms
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          {selectedSpan && (
            <SpanContextPanel
              span={selectedSpan}
              events={(events ?? []).filter((e) => e.span_id === selectedSpan.span_id)}
              traceStartNs={minStartNs}
              traceTotalMs={totalMs}
              selfTimeMs={selfTimeMsMap.get(selectedSpan.span_id) ?? 0}
              hasParentSpan={Boolean(
                selectedSpan.parent_span_id && spanById.has(selectedSpan.parent_span_id),
              )}
              onSelectSpan={(id) => selectSpan(id)}
              onClose={() => selectSpan(undefined)}
            />
          )}
        </div>
      </Panel>

      <Panel eyebrow="Correlation" title={logPanelTitle}>
        <LogCorrelatedList traceId={traceId} spanId={selectedSpanId} />
      </Panel>
    </section>
  );
}
