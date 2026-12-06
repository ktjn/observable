import { useEffect, useRef, useState } from "react";
import * as d3 from "d3";
import type { TopologyEdge } from "../../api/services";

const NODE_R = 30;

export interface TopologyNodeMetrics {
  errorRate: number;
  p95LatencyMs: number;
  activeAlerts: number;
  requestRate: number;
}

export interface TopologyMapProps {
  edges: TopologyEdge[];
  allServices: string[];
  focusedService: string | null;
  serviceMetrics?: Record<string, TopologyNodeMetrics>;
  onNodeClick: (svc: string) => void;
  onEdgeClick: (edge: TopologyEdge, x: number, y: number) => void;
  onBackgroundClick: () => void;
}

interface SimNode extends d3.SimulationNodeDatum {
  id: string;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  edge: TopologyEdge;
}

interface DraggableNodeProps {
  svc: string;
  pos: { x: number; y: number };
  isActive: boolean;
  isFocused: boolean;
  metrics?: TopologyNodeMetrics;
  onClick: (e: React.SyntheticEvent) => void;
  onDrag: (dx: number, dy: number) => void;
}

function nodeStrokeColor(isFocused: boolean, metrics?: TopologyNodeMetrics): string {
  if (isFocused) return "var(--accent)";
  if (!metrics) return "var(--border-strong)";
  if (metrics.errorRate > 0.05 || metrics.activeAlerts > 0) return "var(--status-danger-solid)";
  if (metrics.errorRate > 0.01) return "var(--status-warning-solid)";
  return "var(--status-success-solid)";
}

function DraggableNode({ svc, pos, isActive, isFocused, metrics, onClick, onDrag }: DraggableNodeProps) {
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);

  function handlePointerDown(e: React.PointerEvent<SVGGElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = { x: e.clientX, y: e.clientY };
    moved.current = false;
  }

  function handlePointerMove(e: React.PointerEvent<SVGGElement>) {
    if (!dragStart.current) return;
    const dx = e.clientX - dragStart.current.x;
    const dy = e.clientY - dragStart.current.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved.current = true;
    dragStart.current = { x: e.clientX, y: e.clientY };
    onDrag(dx, dy);
  }

  function handlePointerUp() {
    dragStart.current = null;
  }

  function handleClick(e: React.MouseEvent<SVGGElement>) {
    if (moved.current) {
      moved.current = false;
      return;
    }
    onClick(e);
  }

  function handleKeyDown(e: React.KeyboardEvent<SVGGElement>) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick(e);
    }
  }

  const displayLabel = svc.length > 12 ? `${svc.slice(0, 11)}…` : svc;
  const titleText = metrics
    ? `${svc} — ${metrics.requestRate.toFixed(1)} rps, ${(metrics.errorRate * 100).toFixed(1)}% err, ${Math.round(metrics.p95LatencyMs)}ms p95`
    : svc;

  return (
    // biome-ignore lint/a11y/useSemanticElements: <button> is not valid SVG content, so role+tabIndex is the only way to make an SVG group operable
    <g
      role="button"
      tabIndex={0}
      aria-label={svc}
      transform={`translate(${pos.x}, ${pos.y})`}
      style={{ cursor: "grab" }}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <title>{titleText}</title>
      <circle
        r={NODE_R}
        fill={isFocused ? "var(--accent-bg)" : "var(--surface-raised)"}
        stroke={nodeStrokeColor(isFocused, metrics)}
        strokeWidth={isFocused || metrics ? "2.5" : "2"}
        opacity={isActive ? 1 : 0.2}
      />
      <text
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize="9"
        fontWeight="bold"
        fill="var(--text)"
        opacity={isActive ? 1 : 0.2}
        style={{ pointerEvents: "none", userSelect: "none" }}
      >
        {displayLabel}
      </text>
    </g>
  );
}

export function TopologyMap({
  edges,
  allServices,
  focusedService,
  serviceMetrics,
  onNodeClick,
  onEdgeClick,
  onBackgroundClick,
}: TopologyMapProps) {
  const services =
    allServices.length > 0 ? allServices : Array.from(new Set(edges.flatMap((e) => [e.caller, e.callee])));

  const wrapperRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 800, h: 600 });

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setDims({ w: Math.round(width), h: Math.round(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w, h } = dims;

  const nodesRef = useRef<SimNode[]>([]);
  const simRef = useRef<d3.Simulation<SimNode, SimLink> | null>(null);
  const [, forceRender] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [transform, setTransform] = useState<d3.ZoomTransform>(d3.zoomIdentity);
  const transformRef = useRef<d3.ZoomTransform>(d3.zoomIdentity);
  transformRef.current = transform;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the joined id strings are stable value keys; depending on the services/edges arrays themselves would restart the d3 force simulation on every render and discard node positions.
  useEffect(() => {
    const prevById = new Map(nodesRef.current.map((n) => [n.id, n]));
    const nodes: SimNode[] = services.map((id) => {
      const prev = prevById.get(id);
      return prev ? { ...prev } : { id };
    });

    const links: SimLink[] = edges
      .filter((e) => services.includes(e.caller) && services.includes(e.callee))
      .map((edge) => ({ source: edge.caller, target: edge.callee, edge }));

    const simulation = d3
      .forceSimulation<SimNode>(nodes)
      .force(
        "link",
        d3
          .forceLink<SimNode, SimLink>(links)
          .id((d) => d.id)
          .distance(120),
      )
      .force("charge", d3.forceManyBody<SimNode>().strength(-300))
      .force("center", d3.forceCenter(w / 2, h / 2))
      .force("collide", d3.forceCollide<SimNode>(NODE_R + 10))
      .alphaDecay(0.02)
      .on("tick", () => {
        nodesRef.current = [...nodes];
        forceRender((n) => n + 1);
      });

    simRef.current = simulation;
    simulation.tick(10);
    nodesRef.current = [...nodes];
    forceRender((n) => n + 1);

    return () => {
      simulation.stop();
    };
  }, [services.join(","), edges.map((e) => `${e.caller}→${e.callee}`).join(","), w, h]); // stable primitive deps

  useEffect(() => {
    simRef.current?.force("center", d3.forceCenter(w / 2, h / 2));
    simRef.current?.alpha(0.3).restart();
  }, [w, h]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.2, 4])
      .on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        setTransform(event.transform);
      });
    zoomRef.current = zoom;
    d3.select(svg).call(zoom);
    return () => {
      d3.select(svg).on(".zoom", null);
      zoomRef.current = null;
    };
  }, []);

  function handleZoomBy(factor: number) {
    const svg = svgRef.current;
    const zoom = zoomRef.current;
    if (!svg || !zoom) return;
    d3.select(svg).call(zoom.scaleBy, factor);
  }

  function handleResetView() {
    const svg = svgRef.current;
    const zoom = zoomRef.current;
    if (!svg || !zoom) return;
    d3.select(svg).call(zoom.transform, d3.zoomIdentity);
  }

  const posById = new Map(nodesRef.current.map((n) => [n.id, { x: n.x ?? w / 2, y: n.y ?? h / 2 }]));
  const directedEdgeSet = new Set(edges.map((e) => `${e.caller}\u0000${e.callee}`));

  const connectedServices = focusedService
    ? new Set(
        edges
          .filter((e) => e.caller === focusedService || e.callee === focusedService)
          .flatMap((e) => [e.caller, e.callee]),
      )
    : null;

  if (services.length <= 1) {
    return (
      <div
        ref={wrapperRef}
        style={{ width: "100%", height: "100%" }}
        className="flex items-center justify-center border border-[var(--border)] bg-[var(--surface)] text-sm text-[var(--muted)]"
      >
        No service dependencies detected yet.
      </div>
    );
  }

  return (
    <div ref={wrapperRef} style={{ width: "100%", height: "100%", position: "relative" }}>
      <div className="absolute left-2 top-2 z-10 flex items-center gap-1 border border-[var(--border)] bg-[var(--surface-raised)] px-1.5 py-1 text-[10px]">
        <button
          type="button"
          className="cursor-pointer rounded border border-[var(--border)] px-1.5 py-0.5 text-[var(--text)] hover:border-[var(--brand)]"
          onClick={() => handleZoomBy(1.25)}
        >
          Zoom in
        </button>
        <button
          type="button"
          className="cursor-pointer rounded border border-[var(--border)] px-1.5 py-0.5 text-[var(--text)] hover:border-[var(--brand)]"
          onClick={() => handleZoomBy(0.8)}
        >
          Zoom out
        </button>
        <button
          type="button"
          className="cursor-pointer rounded border border-[var(--border)] px-1.5 py-0.5 text-[var(--text)] hover:border-[var(--brand)]"
          onClick={handleResetView}
        >
          Reset view
        </button>
      </div>
      <div className="absolute right-2 top-2 z-10 flex items-center gap-3 border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-1 text-[10px] text-[var(--muted)]">
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-0.5 w-3" style={{ background: "var(--muted)" }} />
          Normal
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-0.5 w-3" style={{ background: "var(--status-danger-solid)" }} />
          Error rate &gt; 5%
        </span>
      </div>
      <svg
        ref={svgRef}
        width="100%"
        height="100%"
        style={{ background: "var(--surface)", borderRadius: "var(--radius-md)", display: "block" }}
      >
        <title>Service dependency topology</title>
        <defs>
          <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="28" refY="3.5" orient="auto">
            <polygon points="0 0, 10 3.5, 0 7" fill="var(--muted)" />
          </marker>
          <marker id="arrowhead-error" markerWidth="10" markerHeight="7" refX="28" refY="3.5" orient="auto">
            <polygon points="0 0, 10 3.5, 0 7" fill="var(--status-danger-solid)" />
          </marker>
        </defs>

        {/* biome-ignore lint/a11y/noStaticElementInteractions: transparent background click-catcher whose only effect is deselecting; the nodes themselves stay keyboard operable */}
        <rect
          width={w}
          height={h}
          fill="transparent"
          data-testid="topology-background"
          onClick={onBackgroundClick}
        />

        <g transform={transform.toString()}>
          {edges.map((edge) => {
            const start = posById.get(edge.caller);
            const end = posById.get(edge.callee);
            if (!start || !end) return null;

            const isError = edge.error_rate > 0.05;
            const isActive =
              !focusedService || edge.caller === focusedService || edge.callee === focusedService;
            const isBidirectional =
              edge.caller !== edge.callee && directedEdgeSet.has(`${edge.callee}\u0000${edge.caller}`);

            const dx = end.x - start.x;
            const dy = end.y - start.y;
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;
            const ctrlX = (start.x + end.x) / 2 + nx * 28;
            const ctrlY = (start.y + end.y) / 2 + ny * 28;
            const midX = isBidirectional
              ? 0.25 * start.x + 0.5 * ctrlX + 0.25 * end.x
              : (start.x + end.x) / 2;
            const midY = isBidirectional
              ? 0.25 * start.y + 0.5 * ctrlY + 0.25 * end.y
              : (start.y + end.y) / 2;
            const pathD = `M ${start.x} ${start.y} Q ${ctrlX} ${ctrlY} ${end.x} ${end.y}`;
            const strokeColor = isError ? "var(--status-danger-solid)" : "var(--muted)";
            const strokeWidth = Math.max(1, Math.min(5, 1 + Math.log10(edge.request_count + 1)));
            const markerEnd = isError ? "url(#arrowhead-error)" : "url(#arrowhead)";

            return (
              // biome-ignore lint/a11y/useSemanticElements: <button> is not valid SVG content, so role+tabIndex is the only way to make an SVG group operable
              <g
                key={`${edge.caller}→${edge.callee}`}
                role="button"
                tabIndex={0}
                aria-label={`${edge.caller} to ${edge.callee}`}
                style={{ cursor: "pointer" }}
                onClick={(e) => {
                  e.stopPropagation();
                  const svgEl = svgRef.current;
                  const screenX = svgEl ? svgEl.getBoundingClientRect().left + transform.applyX(midX) : midX;
                  const screenY = svgEl ? svgEl.getBoundingClientRect().top + transform.applyY(midY) : midY;
                  onEdgeClick(
                    edge,
                    screenX - (svgEl?.getBoundingClientRect().left ?? 0),
                    screenY - (svgEl?.getBoundingClientRect().top ?? 0),
                  );
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  e.stopPropagation();
                  const svgEl = svgRef.current;
                  const screenX = svgEl ? svgEl.getBoundingClientRect().left + transform.applyX(midX) : midX;
                  const screenY = svgEl ? svgEl.getBoundingClientRect().top + transform.applyY(midY) : midY;
                  onEdgeClick(
                    edge,
                    screenX - (svgEl?.getBoundingClientRect().left ?? 0),
                    screenY - (svgEl?.getBoundingClientRect().top ?? 0),
                  );
                }}
              >
                {isBidirectional ? (
                  <>
                    <path
                      data-bidirectional="true"
                      d={pathD}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={strokeWidth}
                      markerEnd={markerEnd}
                      opacity={isActive ? 0.6 : 0.15}
                    />
                    <path d={pathD} fill="none" stroke="transparent" strokeWidth={16} />
                  </>
                ) : (
                  <>
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      stroke={strokeColor}
                      strokeWidth={strokeWidth}
                      markerEnd={markerEnd}
                      opacity={isActive ? 0.6 : 0.15}
                    />
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      stroke="transparent"
                      strokeWidth={16}
                    />
                  </>
                )}
                <title>{`${edge.caller} → ${edge.callee}\n${edge.request_count} reqs, ${(edge.error_rate * 100).toFixed(1)}% err, ${edge.p95_latency_ms.toFixed(1)}ms p95`}</title>
              </g>
            );
          })}

          {services.map((svc) => {
            const pos = posById.get(svc) ?? { x: w / 2, y: h / 2 };
            const isActive = !focusedService || (connectedServices?.has(svc) ?? true);

            return (
              <DraggableNode
                key={svc}
                svc={svc}
                pos={pos}
                isActive={isActive}
                isFocused={focusedService === svc}
                metrics={serviceMetrics?.[svc]}
                onClick={(e) => {
                  e.stopPropagation();
                  onNodeClick(svc);
                }}
                onDrag={(dx, dy) => {
                  const node = nodesRef.current.find((n) => n.id === svc);
                  if (node) {
                    const scale = transformRef.current.k || 1;
                    node.x = (node.x ?? 0) + dx / scale;
                    node.y = (node.y ?? 0) + dy / scale;
                    node.fx = node.x;
                    node.fy = node.y;
                    forceRender((n) => n + 1);
                  }
                }}
              />
            );
          })}
        </g>
      </svg>
    </div>
  );
}
