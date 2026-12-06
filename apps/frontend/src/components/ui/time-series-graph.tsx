import type React from "react";
import { useEffect, useRef, useState } from "react";
import type { DeploymentMarker } from "../../api/deployments";
import { markerColor, markerPosition } from "../DeploymentTimeline";
import type { ChangeEvent } from "../../api/changeEvents";
import { useOptionalTimeDisplay } from "../../lib/timeDisplay";

export interface TimeSeriesPoint {
  timestampMs: number;
  value: number | null;
}

export type SeriesAggregation = "count" | "rate" | "p50" | "p95" | "avg" | "sum" | "min" | "max" | "raw";

export interface TimeSeriesSeries {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  unit?: string;
  aggregation?: SeriesAggregation;
  formatY?: (value: number) => string;
  points: TimeSeriesPoint[];
}

export interface TimeSeriesReferenceLine {
  value: number;
  label: string;
  color?: string;
}

export function formatSeriesLegendLabel(s: Pick<TimeSeriesSeries, "label" | "unit" | "aggregation">): string {
  const safeUnit = s.aggregation === "rate" && s.unit === "count" ? "1/s" : s.unit;
  const parts = [s.aggregation, safeUnit].filter(Boolean);
  return parts.length > 0 ? `${s.label} (${parts.join(" · ")})` : s.label;
}

export interface TimeSeriesGraphProps {
  series: TimeSeriesSeries[];
  deploymentMarkers?: DeploymentMarker[];
  changeEvents?: ChangeEvent[];
  referenceLines?: TimeSeriesReferenceLine[];
  sharedYAxis?: boolean;
  rangeStartMs: number;
  rangeEndMs: number;
  height?: number;
  title?: string;
  eyebrow?: string;
  ariaLabel?: string;
  onRangeSelect?: (fromMs: number, toMs: number) => void;
  isZoomed?: boolean;
  onResetZoom?: () => void;
}

const PLOT_TOP = 10;
const AXIS_HEIGHT = 18;
const PLOT_BOTTOM_MARGIN = 6;

export function toX(timestampMs: number, rangeStartMs: number, rangeEndMs: number, width: number): number {
  const span = rangeEndMs - rangeStartMs;
  if (span <= 0) return 0;
  return Math.round(((timestampMs - rangeStartMs) / span) * width);
}

export function pixelToMs(x: number, rangeStartMs: number, rangeEndMs: number, width: number): number {
  const span = rangeEndMs - rangeStartMs;
  if (width <= 0) return rangeStartMs;
  return Math.round(rangeStartMs + (x / width) * span);
}

export function toY(value: number, min: number, max: number, plotTop: number, plotBottom: number): number {
  const range = max - min;
  if (range === 0) return Math.round((plotTop + plotBottom) / 2);
  const ratio = (value - min) / range;
  return Math.round(plotBottom - ratio * (plotBottom - plotTop));
}

export function changeEventColor(eventType: ChangeEvent["event_type"]): string {
  switch (eventType) {
    case "incident":
      return "var(--ds-color-status-danger-foreground)";
    case "feature_flag":
      return "var(--ds-color-data-series-7)";
    case "config_change":
      return "var(--ds-color-data-series-5)";
    case "migration":
      return "var(--ds-color-data-series-4)";
    default:
      return "var(--ds-color-data-series-other)";
  }
}

interface PlottedSeriesGeometry {
  segments: string[];
  singlePoints: Array<{ x: number; y: number }>;
}

function computeSeriesPlot(
  series: TimeSeriesSeries,
  rangeStartMs: number,
  rangeEndMs: number,
  width: number,
  plotTop: number,
  plotBottom: number,
  boundsOverride?: { min: number; max: number },
): PlottedSeriesGeometry {
  const numericValues = series.points
    .map((p) => p.value)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  if (numericValues.length === 0) return { segments: [], singlePoints: [] };

  const min = boundsOverride ? boundsOverride.min : Math.min(...numericValues);
  const max = boundsOverride ? boundsOverride.max : Math.max(...numericValues);

  const segments: string[] = [];
  const singlePoints: Array<{ x: number; y: number }> = [];
  let current: Array<{ x: number; y: number }> = [];

  const flushRun = () => {
    if (current.length === 0) return;
    if (current.length === 1) {
      singlePoints.push(current[0]);
    }
    segments.push(current.map((pt) => `${pt.x},${pt.y}`).join(" "));
    current = [];
  };

  for (const p of series.points) {
    if (p.value === null || !Number.isFinite(p.value)) {
      flushRun();
      continue;
    }
    current.push({
      x: toX(p.timestampMs, rangeStartMs, rangeEndMs, width),
      y: toY(p.value, min, max, plotTop, plotBottom),
    });
  }
  flushRun();

  return { segments, singlePoints };
}

export function buildSeriesSegments(
  series: TimeSeriesSeries,
  rangeStartMs: number,
  rangeEndMs: number,
  width: number,
  plotTop: number,
  plotBottom: number,
  yBounds?: { min: number; max: number },
): string[] {
  return computeSeriesPlot(series, rangeStartMs, rangeEndMs, width, plotTop, plotBottom, yBounds).segments;
}

export function buildPolylinePoints(
  series: TimeSeriesSeries,
  rangeStartMs: number,
  rangeEndMs: number,
  width: number,
  plotTop: number,
  plotBottom: number,
): string {
  return buildSeriesSegments(series, rangeStartMs, rangeEndMs, width, plotTop, plotBottom)[0] ?? "";
}

export function TimeSeriesGraph({
  series,
  deploymentMarkers = [],
  changeEvents = [],
  referenceLines = [],
  sharedYAxis,
  rangeStartMs,
  rangeEndMs,
  height = 80,
  title,
  eyebrow,
  ariaLabel = "Time series graph",
  onRangeSelect,
  isZoomed = false,
  onResetZoom,
}: TimeSeriesGraphProps) {
  const { format } = useOptionalTimeDisplay();
  const isUtc = format === "iso-utc-ms" || format === "iso-utc-ns";
  const includeDate = rangeEndMs - rangeStartMs > 24 * 60 * 60 * 1000;

  const wrapperRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(400);
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [deployTooltip, setDeployTooltip] = useState<{ marker: DeploymentMarker; x: number } | null>(null);
  const [changeEventTooltip, setChangeEventTooltip] = useState<{ event: ChangeEvent; x: number } | null>(
    null,
  );
  const dragRef = useRef<{ startX: number; endX: number } | null>(null);
  const [dragDisplay, setDragDisplay] = useState<{ startX: number; endX: number } | null>(null);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const nextWidth = Math.round(entry.contentRect.width);
      if (nextWidth > 0) setWidth(nextWidth);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const safeWidth = Math.max(1, width);
  const plotBottom = height - AXIS_HEIGHT - PLOT_BOTTOM_MARGIN;
  const gridYs = [0.25, 0.5, 0.75].map((r) => Math.round(PLOT_TOP + r * (plotBottom - PLOT_TOP)));

  const visibleSeries = series.filter((s) => !hiddenKeys.has(s.key));
  const distinctUnits = new Set(visibleSeries.map((s) => s.unit ?? ""));
  const useSharedBounds = sharedYAxis ?? (visibleSeries.length > 0 && distinctUnits.size <= 1);

  const sharedBounds = (() => {
    if (!useSharedBounds) return undefined;
    const allValues = visibleSeries
      .flatMap((s) => s.points.map((p) => p.value))
      .filter((v): v is number => v !== null && Number.isFinite(v));
    for (const ref of referenceLines) {
      if (Number.isFinite(ref.value)) allValues.push(ref.value);
    }
    if (allValues.length === 0) return undefined;
    return {
      min: Math.min(...allValues),
      max: Math.max(...allValues),
    };
  })();

  const timeSteps = [0, 0.25, 0.5, 0.75, 1];
  const timeLabels = timeSteps.map((ratio) => ({
    x: Math.round(ratio * safeWidth),
    label: formatTimeLabel(rangeStartMs + ratio * (rangeEndMs - rangeStartMs), isUtc, includeDate),
    anchor: ratio === 0 ? "start" : ratio === 1 ? "end" : "middle",
  }));

  const hoverTimestampMs =
    hoverX != null ? rangeStartMs + (hoverX / safeWidth) * (rangeEndMs - rangeStartMs) : null;

  function toggleSeries(key: string) {
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function nearestPoint(s: TimeSeriesSeries): TimeSeriesPoint | null {
    if (hoverTimestampMs == null || s.points.length === 0) return null;
    return s.points.reduce((a, b) =>
      Math.abs(a.timestampMs - hoverTimestampMs) <= Math.abs(b.timestampMs - hoverTimestampMs) ? a : b,
    );
  }

  function handlePointerDown(e: React.PointerEvent<SVGSVGElement>) {
    if (!onRangeSelect) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom */
    }
    dragRef.current = { startX: x, endX: x };
    setDragDisplay({ startX: x, endX: x });
  }

  function handlePointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    dragRef.current = { ...dragRef.current, endX: x };
    setDragDisplay({ ...dragRef.current });
  }

  function commitDrag(rectWidth: number) {
    const drag = dragRef.current;
    if (drag && onRangeSelect) {
      const targetWidth = Math.max(1, rectWidth);
      const fromMs = pixelToMs(Math.min(drag.startX, drag.endX), rangeStartMs, rangeEndMs, targetWidth);
      const toMs = pixelToMs(Math.max(drag.startX, drag.endX), rangeStartMs, rangeEndMs, targetWidth);
      if (toMs > fromMs) onRangeSelect(fromMs, toMs);
    }
    dragRef.current = null;
    setDragDisplay(null);
  }

  function handlePointerUp(e: React.PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    commitDrag(rect.width || safeWidth);
  }

  const KEYBOARD_STEP = Math.max(1, Math.round(safeWidth / 40));
  const hasFocusableContent = !!onRangeSelect || deploymentMarkers.length > 0 || changeEvents.length > 0;

  function handleKeyDown(e: React.KeyboardEvent<SVGSVGElement>) {
    if (!onRangeSelect) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const base = hoverX ?? safeWidth / 2;
      const nextX = Math.min(
        safeWidth,
        Math.max(0, base + (e.key === "ArrowRight" ? KEYBOARD_STEP : -KEYBOARD_STEP)),
      );
      setHoverX(nextX);
      if (dragRef.current) {
        dragRef.current = { ...dragRef.current, endX: nextX };
        setDragDisplay({ ...dragRef.current });
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const x = hoverX ?? safeWidth / 2;
      if (dragRef.current) {
        commitDrag(safeWidth);
      } else {
        dragRef.current = { startX: x, endX: x };
        setDragDisplay({ startX: x, endX: x });
      }
    } else if (e.key === "Escape" && dragRef.current) {
      e.preventDefault();
      dragRef.current = null;
      setDragDisplay(null);
    }
  }

  const maxClampedLeft = Math.max(8, safeWidth - 180);

  function seriesYBounds(s: TimeSeriesSeries): { min: number; max: number } | undefined {
    if (sharedBounds) return sharedBounds;
    const vals = s.points.map((p) => p.value).filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length === 0) return undefined;
    return { min: Math.min(...vals), max: Math.max(...vals) };
  }

  function formatTickValue(v: number): string {
    if (visibleSeries[0]?.formatY) return visibleSeries[0].formatY(v);
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }

  return (
    <section
      ref={wrapperRef}
      aria-label={ariaLabel}
      className="border border-[var(--border)] bg-[var(--surface)] p-3"
    >
      {(eyebrow || title || series.length > 0) && (
        <div className="mb-2 flex items-center justify-between gap-3">
          <div>
            {eyebrow && <div className="text-xs font-bold uppercase text-[var(--muted)]">{eyebrow}</div>}
            {title && <h2 className="m-0 text-sm font-bold text-[var(--text-strong)]">{title}</h2>}
            <div data-testid="chart-time-context" className="text-[11px] text-[var(--muted)]">
              {formatTimeLabel(rangeStartMs, isUtc, includeDate)}–
              {formatTimeLabel(rangeEndMs, isUtc, includeDate)} {isUtc ? "UTC" : "Local"}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--muted)]">
            {series.map((s) => {
              const hidden = hiddenKeys.has(s.key);
              const legendGraphic = (
                <svg width="12" height="4" aria-hidden="true">
                  <line
                    x1="0"
                    y1="2"
                    x2="12"
                    y2="2"
                    stroke={s.color}
                    strokeWidth="2"
                    strokeDasharray={s.dashed ? "3 2" : undefined}
                  />
                </svg>
              );
              if (series.length > 1) {
                return (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={!hidden}
                    onClick={() => toggleSeries(s.key)}
                    className={`inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs ${
                      hidden ? "text-[var(--muted)] line-through opacity-50" : "text-[var(--text)]"
                    }`}
                  >
                    {legendGraphic}
                    {formatSeriesLegendLabel(s)}
                  </button>
                );
              }
              return (
                <span key={s.key} className="inline-flex items-center gap-1">
                  {legendGraphic}
                  {formatSeriesLegendLabel(s)}
                </span>
              );
            })}
            {onRangeSelect && <span className="text-xs text-[var(--muted)]">Drag to zoom</span>}
            {onRangeSelect && onResetZoom && isZoomed && (
              <button
                type="button"
                className="cursor-pointer text-xs text-[var(--muted)] underline hover:text-[var(--text)]"
                onClick={onResetZoom}
              >
                Reset zoom
              </button>
            )}
          </div>
        </div>
      )}

      <div className="relative" style={{ height }}>
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${safeWidth} ${height}`}
          aria-hidden={hasFocusableContent ? undefined : true}
          aria-label={
            onRangeSelect
              ? "Chart plot. Use arrow keys to inspect, Enter to start and apply a zoom selection, Escape to cancel."
              : undefined
          }
          tabIndex={onRangeSelect ? 0 : undefined}
          onPointerMove={(e) => {
            if (dragRef.current) {
              handlePointerMove(e);
            } else {
              const rect = e.currentTarget.getBoundingClientRect();
              setHoverX(Math.round(e.clientX - rect.left));
            }
          }}
          onPointerLeave={() => {
            setHoverX(null);
          }}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragDisplay(null);
          }}
          onFocus={() => setHoverX((x) => x ?? safeWidth / 2)}
          onBlur={() => {
            setHoverX(null);
            dragRef.current = null;
            setDragDisplay(null);
          }}
          onKeyDown={handleKeyDown}
          style={{ cursor: onRangeSelect ? "crosshair" : "default" }}
        >
          {gridYs.map((y) => (
            <line key={y} x1={0} y1={y} x2={safeWidth} y2={y} stroke="var(--border)" strokeWidth={0.5} />
          ))}

          {sharedBounds &&
            visibleSeries.length > 0 &&
            (() => {
              const { min, max } = sharedBounds;
              const mid = (min + max) / 2;
              return (
                <>
                  <text
                    x={4}
                    y={PLOT_TOP + 8}
                    fontSize={10}
                    fill="var(--muted)"
                    stroke="var(--surface)"
                    strokeWidth={3}
                    paintOrder="stroke"
                    textAnchor="start"
                  >
                    {formatTickValue(max)}
                  </text>
                  {max !== min && (
                    <>
                      <text
                        x={4}
                        y={Math.round((PLOT_TOP + plotBottom) / 2) + 3}
                        fontSize={10}
                        fill="var(--muted)"
                        stroke="var(--surface)"
                        strokeWidth={3}
                        paintOrder="stroke"
                        textAnchor="start"
                      >
                        {formatTickValue(mid)}
                      </text>
                      <text
                        x={4}
                        y={plotBottom - 2}
                        fontSize={10}
                        fill="var(--muted)"
                        stroke="var(--surface)"
                        strokeWidth={3}
                        paintOrder="stroke"
                        textAnchor="start"
                      >
                        {formatTickValue(min)}
                      </text>
                    </>
                  )}
                </>
              );
            })()}

          {sharedBounds &&
            referenceLines.map((ref) => {
              const y = toY(ref.value, sharedBounds.min, sharedBounds.max, PLOT_TOP, plotBottom);
              const color = ref.color ?? "var(--warn)";
              return (
                <g key={ref.label}>
                  <line
                    x1={0}
                    y1={y}
                    x2={safeWidth}
                    y2={y}
                    stroke={color}
                    strokeWidth={1}
                    strokeDasharray="4 3"
                  />
                  <text
                    x={safeWidth - 4}
                    y={Math.max(PLOT_TOP + 8, y - 3)}
                    fontSize={9}
                    fill={color}
                    stroke="var(--surface)"
                    strokeWidth={3}
                    paintOrder="stroke"
                    textAnchor="end"
                  >
                    {ref.label}
                  </text>
                </g>
              );
            })}

          {visibleSeries.flatMap((s) => {
            const plotted = computeSeriesPlot(
              s,
              rangeStartMs,
              rangeEndMs,
              safeWidth,
              PLOT_TOP,
              plotBottom,
              sharedBounds,
            );
            return [
              ...plotted.segments.map((pts, idx) => (
                <polyline
                  // biome-ignore lint/suspicious/noArrayIndexKey: segment index is scoped to one series key and segments are positional by construction; the polyline is stateless
                  key={`${s.key}-${idx}`}
                  data-series-key={s.key}
                  points={pts}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={1.5}
                  strokeDasharray={s.dashed ? "4 2" : undefined}
                />
              )),
              ...plotted.singlePoints.map((pt, idx) => (
                <circle
                  // biome-ignore lint/suspicious/noArrayIndexKey: single-point index is scoped to one series key and positional by construction
                  key={`${s.key}-pt-${idx}`}
                  data-series-key={s.key}
                  cx={pt.x}
                  cy={pt.y}
                  r={2.5}
                  fill={s.color}
                />
              )),
            ];
          })}

          {hoverX != null &&
            visibleSeries.map((s) => {
              const pt = nearestPoint(s);
              const bounds = seriesYBounds(s);
              if (!pt || pt.value === null || !Number.isFinite(pt.value) || !bounds) return null;
              return (
                <circle
                  key={`hover-${s.key}`}
                  data-series-hover={s.key}
                  cx={toX(pt.timestampMs, rangeStartMs, rangeEndMs, safeWidth)}
                  cy={toY(pt.value, bounds.min, bounds.max, PLOT_TOP, plotBottom)}
                  r={3}
                  fill={s.color}
                />
              );
            })}

          {deploymentMarkers.map((m) => {
            const x = markerPosition(new Date(m.started_at).getTime(), rangeStartMs, rangeEndMs, safeWidth);
            const color = markerColor(m.status);
            return (
              <g key={m.deployment_id}>
                <line
                  x1={x}
                  y1={PLOT_TOP}
                  x2={x}
                  y2={plotBottom}
                  stroke={color}
                  strokeWidth={1}
                  strokeDasharray="3 2"
                  opacity={0.7}
                />
                {/* biome-ignore lint/a11y/noStaticElementInteractions: an SVG shape cannot be a native control; it is focusable and mirrors every hover handler with onFocus/onBlur, so the tooltip is keyboard reachable */}
                <polygon
                  points={`${x},${PLOT_TOP - 2} ${x - 4},${PLOT_TOP + 5} ${x + 4},${PLOT_TOP + 5}`}
                  fill={color}
                  tabIndex={0}
                  onMouseEnter={() => setDeployTooltip({ marker: m, x })}
                  onMouseLeave={() => setDeployTooltip(null)}
                  onFocus={() => setDeployTooltip({ marker: m, x })}
                  onBlur={() => setDeployTooltip(null)}
                  style={{ cursor: "default" }}
                  aria-label={`Deployment ${m.service_version} — ${m.status}`}
                />
              </g>
            );
          })}

          {changeEvents.map((ev) => {
            const x = markerPosition(new Date(ev.occurred_at).getTime(), rangeStartMs, rangeEndMs, safeWidth);
            const color = changeEventColor(ev.event_type);
            return (
              <g key={ev.change_event_id}>
                <line
                  x1={x}
                  y1={PLOT_TOP}
                  x2={x}
                  y2={plotBottom}
                  stroke={color}
                  strokeWidth={1}
                  strokeDasharray="3 2"
                  opacity={0.7}
                />
                {/* biome-ignore lint/a11y/noStaticElementInteractions: an SVG shape cannot be a native control; it is focusable and mirrors every hover handler with onFocus/onBlur, so the tooltip is keyboard reachable */}
                <polygon
                  points={`${x},${PLOT_TOP - 3} ${x + 3},${PLOT_TOP} ${x},${PLOT_TOP + 3} ${x - 3},${PLOT_TOP}`}
                  fill={color}
                  tabIndex={0}
                  onMouseEnter={() => setChangeEventTooltip({ event: ev, x })}
                  onMouseLeave={() => setChangeEventTooltip(null)}
                  onFocus={() => setChangeEventTooltip({ event: ev, x })}
                  onBlur={() => setChangeEventTooltip(null)}
                  style={{ cursor: "default" }}
                  aria-label={`${ev.event_type}: ${ev.title}`}
                />
              </g>
            );
          })}

          {hoverX != null && (
            <line
              x1={hoverX}
              y1={PLOT_TOP}
              x2={hoverX}
              y2={plotBottom}
              stroke="var(--muted)"
              strokeWidth={1}
              strokeDasharray="2 2"
              opacity={0.4}
            />
          )}

          {timeLabels.map(({ x, label, anchor }) => (
            <text
              key={x}
              x={x}
              y={height - 2}
              fontSize={9}
              fill="var(--muted)"
              textAnchor={anchor as "start" | "middle" | "end"}
            >
              {label}
            </text>
          ))}

          {dragDisplay != null &&
            (() => {
              const x1 = Math.min(dragDisplay.startX, dragDisplay.endX);
              const x2 = Math.max(dragDisplay.startX, dragDisplay.endX);
              return (
                <rect
                  x={x1}
                  y={PLOT_TOP}
                  width={x2 - x1}
                  height={plotBottom - PLOT_TOP}
                  fill="var(--brand)"
                  opacity={0.15}
                />
              );
            })()}
        </svg>

        {hoverX != null && hoverTimestampMs != null && visibleSeries.length > 0 && (
          <div
            data-testid="chart-hover-tooltip"
            className="pointer-events-none absolute z-10 min-w-[130px] border border-[var(--border)] bg-[var(--surface)] p-2 text-xs shadow-md"
            style={
              hoverX > safeWidth * 0.62
                ? { right: Math.max(4, safeWidth - hoverX + 10), top: PLOT_TOP }
                : { left: hoverX + 10, top: PLOT_TOP }
            }
          >
            <div
              data-testid="chart-hover-time"
              className="mb-1 text-[10px] font-semibold text-[var(--muted)]"
            >
              {formatTimeLabel(hoverTimestampMs, isUtc, includeDate)}
            </div>
            {visibleSeries.map((s) => {
              const pt = nearestPoint(s);
              if (!pt) return null;
              return (
                <div key={s.key} className="flex items-center gap-1.5">
                  <span className="inline-block h-px w-2.5 shrink-0" style={{ background: s.color }} />
                  <span className="text-[var(--muted)]">{s.label}:</span>
                  <span className="font-mono font-bold text-[var(--text-strong)]">
                    {pt.value === null
                      ? "No data (gap)"
                      : s.formatY
                        ? s.formatY(pt.value)
                        : pt.value.toFixed(1)}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {deployTooltip && (
          <div
            role="tooltip"
            className="deployment-timeline-tooltip"
            style={{ left: Math.min(Math.max(8, deployTooltip.x), maxClampedLeft), top: PLOT_TOP + 12 }}
          >
            <div>
              <strong>{deployTooltip.marker.service_version}</strong>
            </div>
            <div>{deployTooltip.marker.status}</div>
            {deployTooltip.marker.deployed_by && <div>by {deployTooltip.marker.deployed_by}</div>}
            {deployTooltip.marker.commit_sha && (
              <div className="deployment-timeline-commit">{deployTooltip.marker.commit_sha.slice(0, 8)}</div>
            )}
          </div>
        )}

        {changeEventTooltip && (
          <div
            role="tooltip"
            className="deployment-timeline-tooltip"
            style={{
              left: Math.min(Math.max(8, changeEventTooltip.x), maxClampedLeft),
              top: PLOT_TOP + 12,
            }}
          >
            <div>
              <strong>{changeEventTooltip.event.title}</strong>
            </div>
            <div>{changeEventTooltip.event.event_type}</div>
            {changeEventTooltip.event.source && <div>via {changeEventTooltip.event.source}</div>}
          </div>
        )}
      </div>

      <table
        className="sr-only"
        aria-label={`${title ?? ariaLabel ?? "Time series"} accessible summary`}
        data-testid="time-series-accessible-table"
      >
        <thead>
          <tr>
            <th>Series</th>
            <th>Unit</th>
            <th>Latest</th>
            <th>Max</th>
          </tr>
        </thead>
        <tbody>
          {series.map((s) => {
            const numeric = s.points.map((p) => p.value).filter((v): v is number => v !== null);
            const latest = numeric.length > 0 ? numeric[numeric.length - 1] : null;
            const max = numeric.length > 0 ? Math.max(...numeric) : null;
            return (
              <tr key={s.key}>
                <td>{formatSeriesLegendLabel(s)}</td>
                <td>{s.unit ?? "value"}</td>
                <td>{latest === null ? "No data" : s.formatY ? s.formatY(latest) : latest.toFixed(1)}</td>
                <td>{max === null ? "No data" : s.formatY ? s.formatY(max) : max.toFixed(1)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function formatTimeLabel(ms: number, isUtc: boolean, includeDate: boolean): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hh = pad(isUtc ? d.getUTCHours() : d.getHours());
  const mm = pad(isUtc ? d.getUTCMinutes() : d.getMinutes());
  if (!includeDate) {
    return `${hh}:${mm}`;
  }
  const month = pad((isUtc ? d.getUTCMonth() : d.getMonth()) + 1);
  const day = pad(isUtc ? d.getUTCDate() : d.getDate());
  return `${month}/${day} ${hh}:${mm}`;
}
