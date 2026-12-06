import { useEffect, useRef, useState } from "react";

export type HistogramBucket<T extends string = string> = {
  startMs: number;
  endMs: number;
  total: number;
  categories: Record<T, number>;
};

export interface HistogramProps<T extends string> {
  buckets: HistogramBucket<T>[];
  categoryOrder: T[];
  categoryColors: Record<T, string>;
  format: (ms: number) => string;
  onRangeSelect?: (fromMs: number, toMs: number) => void;
  onResetZoom?: () => void;
  onBucketCountChange?: (count: number) => void;
  ariaLabel?: string;
  title?: string;
  subtitle?: string;
  selectedRange?: { fromMs: number; toMs: number };
}

const PLOT_HEIGHT = 96;
const GAP_PX = 2;
const X_AXIS_HEIGHT = 18;

export function Histogram<T extends string>({
  buckets,
  categoryOrder,
  categoryColors,
  format,
  onRangeSelect,
  onResetZoom,
  onBucketCountChange,
  ariaLabel = "Data volume histogram",
  title,
  subtitle,
  selectedRange,
}: HistogramProps<T>) {
  const [hiddenCats, setHiddenCats] = useState<Set<T>>(() => new Set());
  const visibleCategories = categoryOrder.filter((cat) => !hiddenCats.has(cat));
  const bucketVisibleTotal = (bucket: HistogramBucket<T>) =>
    visibleCategories.reduce((sum, cat) => sum + (bucket.categories[cat] ?? 0), 0);
  const max = Math.max(1, ...buckets.map(bucketVisibleTotal));

  const xTicks: { index: number; ms: number }[] = (() => {
    if (buckets.length === 0) return [];
    if (buckets.length === 1) return [{ index: 0, ms: buckets[0].startMs }];
    const last = buckets.length - 1;
    const result: { index: number; ms: number }[] = [{ index: 0, ms: buckets[0].startMs }];
    const numMiddle = Math.min(3, buckets.length - 2);
    for (let m = 1; m <= numMiddle; m++) {
      const idx = Math.round((m * last) / (numMiddle + 1));
      if (idx > 0 && idx < last) {
        result.push({ index: idx, ms: buckets[idx].startMs });
      }
    }
    result.push({ index: last, ms: buckets[last].startMs });
    return result;
  })();
  const sectionRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(400);

  const onBucketCountChangeRef = useRef(onBucketCountChange);
  useEffect(() => {
    onBucketCountChangeRef.current = onBucketCountChange;
  });

  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      const rounded = Math.round(w);
      if (rounded > 0) setWidth(rounded);
      const count = Math.round(Math.floor(w / 10) / 5) * 5;
      onBucketCountChangeRef.current?.(Math.max(12, Math.min(100, count)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dragRef = useRef<{ startX: number; endX: number; rectWidth: number } | null>(null);
  const [dragDisplay, setDragDisplay] = useState<{ startX: number; endX: number } | null>(null);
  const [hoverTooltip, setHoverTooltip] = useState<{ bucketIdx: number } | null>(null);

  const safeWidth = Math.max(1, width);
  const barWidth = buckets.length > 0 ? safeWidth / buckets.length : 0;

  function toggleCategory(cat: T) {
    setHiddenCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  }

  function xToMs(x: number, rectWidth: number): number {
    const bw = buckets.length > 0 ? rectWidth / buckets.length : 0;
    if (buckets.length === 0 || bw <= 0) return buckets[0]?.startMs ?? 0;
    const idx = Math.min(buckets.length - 1, Math.max(0, Math.floor(x / bw)));
    return buckets[idx].startMs;
  }

  function handlePointerDown(e: React.PointerEvent<SVGSVGElement>) {
    if (!onRangeSelect) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom */
    }
    dragRef.current = { startX: x, endX: x, rectWidth: rect.width };
    setDragDisplay({ startX: x, endX: x });
  }

  function handlePointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    dragRef.current = { ...dragRef.current, endX: x };
    setDragDisplay({ startX: dragRef.current.startX, endX: x });
  }

  function handlePointerUp() {
    const drag = dragRef.current;
    if (drag && onRangeSelect && buckets.length > 0) {
      const fromMs = xToMs(Math.min(drag.startX, drag.endX), drag.rectWidth);
      const toMs =
        xToMs(Math.max(drag.startX, drag.endX), drag.rectWidth) +
        (buckets[1]?.startMs ?? buckets[0].endMs) -
        buckets[0].startMs;
      onRangeSelect(fromMs, toMs);
    }
    dragRef.current = null;
    setDragDisplay(null);
  }

  const selStartX = dragDisplay ? Math.min(dragDisplay.startX, dragDisplay.endX) : -1;
  const selEndX = dragDisplay ? Math.max(dragDisplay.startX, dragDisplay.endX) : -1;
  const hoveredBucket = hoverTooltip !== null ? buckets[hoverTooltip.bucketIdx] : undefined;

  return (
    <section
      ref={sectionRef}
      aria-label={ariaLabel}
      className="relative border border-[var(--border)] bg-[var(--surface)] p-3"
    >
      {(title || subtitle || categoryOrder.length > 0 || onRangeSelect) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            {subtitle && <div className="text-xs font-bold uppercase text-[var(--muted)]">{subtitle}</div>}
            {title && <h2 className="m-0 text-sm font-bold text-[var(--text-strong)]">{title}</h2>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
            {categoryOrder.map((cat) => {
              const hidden = hiddenCats.has(cat);
              if (categoryOrder.length > 1) {
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={!hidden}
                    onClick={() => toggleCategory(cat)}
                    className={`inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs ${
                      hidden ? "text-[var(--muted)] line-through opacity-50" : "text-[var(--text)]"
                    }`}
                  >
                    <span className={`h-2 w-2 ${categoryColors[cat]}`} />
                    {cat}
                  </button>
                );
              }
              return (
                <span key={cat} className="inline-flex items-center gap-1">
                  <span className={`h-2 w-2 ${categoryColors[cat]}`} />
                  {cat}
                </span>
              );
            })}
            {onRangeSelect && <span className="text-xs text-[var(--muted)]">Drag to zoom</span>}
            {(onResetZoom || onRangeSelect) && selectedRange && buckets.length > 0 && (
              <button
                type="button"
                className="cursor-pointer text-xs text-[var(--muted)] underline hover:text-[var(--text)]"
                onClick={() => {
                  if (onResetZoom) {
                    onResetZoom();
                  } else {
                    onRangeSelect?.(buckets[0].startMs, buckets[buckets.length - 1].endMs);
                  }
                }}
              >
                Reset zoom
              </button>
            )}
          </div>
        </div>
      )}
      <p className="sr-only">Drag over bars to zoom into a time range.</p>
      <svg
        width="100%"
        height={PLOT_HEIGHT + X_AXIS_HEIGHT}
        viewBox={`0 0 ${safeWidth} ${PLOT_HEIGHT + X_AXIS_HEIGHT}`}
        aria-hidden={onRangeSelect ? undefined : true}
        className="select-none"
        style={{ cursor: onRangeSelect ? "crosshair" : "default" }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragDisplay(null);
        }}
      >
        <title>Event volume over time</title>
        {[0.25, 0.5, 0.75].map((r) => (
          <line
            key={r}
            x1={0}
            y1={PLOT_HEIGHT * r}
            x2={safeWidth}
            y2={PLOT_HEIGHT * r}
            stroke="var(--border)"
            strokeWidth={0.5}
          />
        ))}

        {buckets.map((bucket, i) => {
          const x = i * barWidth;
          const isSelected =
            dragDisplay !== null && x + barWidth / 2 >= selStartX && x + barWidth / 2 <= selEndX;
          const nonZeroCats = visibleCategories.filter((cat) => (bucket.categories[cat] ?? 0) > 0);
          const rawSegments = nonZeroCats.map((cat) => {
            const count = bucket.categories[cat] ?? 0;
            return { cat, count, segHeight: Math.max(2, (count / max) * PLOT_HEIGHT) };
          });
          const totalSegHeight = rawSegments.reduce((sum, seg) => sum + seg.segHeight, 0);
          const clampScale = totalSegHeight > PLOT_HEIGHT ? PLOT_HEIGHT / totalSegHeight : 1;
          let stackedHeight = 0;

          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: role, tabIndex and the handlers are gated on the same onRangeSelect condition, so the handlers are never present without the button role; Biome cannot evaluate that statically
            <g
              key={bucket.startMs}
              tabIndex={onRangeSelect ? 0 : undefined}
              role={onRangeSelect ? "button" : undefined}
              aria-label={
                onRangeSelect
                  ? `Zoom to ${format(bucket.startMs)}, ${bucketVisibleTotal(bucket)} total`
                  : undefined
              }
              onMouseEnter={() => setHoverTooltip({ bucketIdx: i })}
              onMouseLeave={() => setHoverTooltip(null)}
              onFocus={() => setHoverTooltip({ bucketIdx: i })}
              onBlur={() => setHoverTooltip(null)}
              onKeyDown={(e) => {
                if (!onRangeSelect || (e.key !== "Enter" && e.key !== " ")) return;
                e.preventDefault();
                onRangeSelect(bucket.startMs, bucket.endMs);
              }}
            >
              <rect
                x={x}
                y={0}
                width={Math.max(0, barWidth - GAP_PX)}
                height={PLOT_HEIGHT}
                fill={isSelected ? "var(--surface-subtle)" : "var(--surface-inset)"}
              />
              {rawSegments.map(({ cat, count, segHeight }) => {
                const scaledHeight = Math.min(PLOT_HEIGHT - stackedHeight, segHeight * clampScale);
                const y = Math.max(0, PLOT_HEIGHT - stackedHeight - scaledHeight);
                stackedHeight += scaledHeight;
                const segmentProps = {
                  x,
                  y,
                  width: Math.max(0, barWidth - GAP_PX),
                  height: scaledHeight,
                  className: categoryColors[cat],
                  title: `${format(bucket.startMs)} ${cat}: ${count}`,
                } satisfies React.SVGProps<SVGRectElement> & { title: string };
                return <rect key={cat} {...segmentProps} />;
              })}
            </g>
          );
        })}
        {buckets.length > 0 && max > 1 && (
          <>
            <text x={4} y={10} fontSize={10} fill="var(--muted)" textAnchor="start">
              {max}
            </text>
            {max >= 4 && (
              <text x={4} y={PLOT_HEIGHT / 2 + 3} fontSize={9} fill="var(--muted)" textAnchor="start">
                {Math.round(max / 2)}
              </text>
            )}
          </>
        )}

        {xTicks.map(({ index, ms }, tickIdx) => {
          const isFirst = tickIdx === 0;
          const isLast = tickIdx === xTicks.length - 1;
          const anchor = isFirst ? "start" : isLast ? "end" : "middle";
          const x = isFirst ? 0 : isLast ? safeWidth : (index + 0.5) * barWidth;
          return (
            <text key={ms} x={x} y={PLOT_HEIGHT + 13} fontSize={10} fill="var(--muted)" textAnchor={anchor}>
              {format(ms)}
            </text>
          );
        })}
      </svg>
      {hoverTooltip !== null && hoveredBucket && (
        <div
          data-testid="histogram-tooltip"
          className="pointer-events-none absolute z-10 min-w-[120px] -translate-x-1/2 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)] shadow-md"
          style={{
            left: `${Math.min(88, Math.max(12, ((hoverTooltip.bucketIdx + 0.5) / buckets.length) * 100))}%`,
            bottom: `calc(${X_AXIS_HEIGHT}px + 1.5rem)`,
          }}
        >
          <div className="font-mono text-[var(--muted)]">{format(hoveredBucket.startMs)}</div>
          <div className="font-mono font-bold text-[var(--text-strong)]">
            Total: {bucketVisibleTotal(hoveredBucket)}
          </div>
          {visibleCategories
            .filter((cat) => (hoveredBucket.categories[cat] ?? 0) > 0)
            .map((cat) => (
              <div key={cat} className="font-mono text-[11px]">
                {cat}: {hoveredBucket.categories[cat]}
              </div>
            ))}
        </div>
      )}
      <table
        className="sr-only"
        aria-label={`${title ?? ariaLabel} accessible summary`}
        data-testid="histogram-accessible-table"
      >
        <thead>
          <tr>
            <th>Time</th>
            <th>Total</th>
            {categoryOrder.map((cat) => (
              <th key={cat}>{cat}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {buckets.map((bucket) => (
            <tr key={bucket.startMs}>
              <td>{format(bucket.startMs)}</td>
              <td>{bucket.total}</td>
              {categoryOrder.map((cat) => (
                <td key={cat}>{bucket.categories[cat]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
