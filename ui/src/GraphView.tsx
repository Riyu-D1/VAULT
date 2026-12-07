import { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Graph as CosmosGraph } from "@cosmos.gl/graph";
import { CalendarClock, Crosshair, Expand, Eye, Network, Search, ZoomIn } from "lucide-react";
import type { GraphData, GraphNode } from "./types";
import { Badge, Button, EmptyState, Panel } from "./components";
import { baseName, clamp, dateOrdinal, hashString, hexToRgba } from "./utils";
const BrainGraph = lazy(() => import("./BrainGraph").then((m) => ({ default: m.BrainGraph })));

function supportsWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export interface GraphCanvasHandle {
  zoomTo: (path: string) => void;
  fit: () => void;
}

interface CanvasProps {
  nodes: GraphNode[];
  edges: { from: string; to: string; kind: string }[];
  selected?: string | null;
  focusIds?: Set<string> | null;
  dark: boolean;
  onSelect: (path: string | null) => void;
  onOpen: (path: string) => void;
}

const paletteLight = ["#8e8e93", "#0a84ff", "#5e5ce6", "#32ade6", "#6c6c70", "#306dff", "#9a9aa0", "#bf5af2"];
const paletteDark = ["#98989d", "#64d2ff", "#7d7aff", "#66d4cf", "#a0a0a5", "#6e9cff", "#c8c8cd", "#da8fff"];

function clusterOf(path: string) {
  return path.includes("/") ? path.split("/")[0] : "Vault";
}

function nodeDate(n: GraphNode): string {
  return n.dates?.[0] ?? n.created ?? n.modified ?? "";
}

const GraphCanvas = forwardRef<GraphCanvasHandle, CanvasProps>(function GraphCanvas(
  { nodes, edges, selected, focusIds, dark, onSelect, onOpen },
  ref
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<CosmosGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nodesRef = useRef(nodes);
  const selectedRef = useRef(selected);
  nodesRef.current = nodes;
  selectedRef.current = selected;

  useEffect(() => {
    if (!hostRef.current) return;
    let graph: CosmosGraph | null = null;
    try {
      graph = new CosmosGraph(hostRef.current, {
        backgroundColor: [0, 0, 0, 0],
        curvedLinks: true,
        enableDrag: true,
        fitViewOnInit: true,
        fitViewDelay: 450,
        fitViewPadding: 0.18,
        hoveredPointCursor: "pointer",
        renderHoveredPointRing: true,
        hoveredPointRingColor: dark ? "#8e8e93" : "#6c6c70",
        focusedPointRingColor: dark ? "#409cff" : "#007aff",
        pointDefaultStrokeWidth: 1,
        pointDefaultStrokeColor: "auto",
        pointStrokeContrast: 0.08,
        linkDefaultColor: dark ? [0.55, 0.56, 0.6, 0.3] : [0.42, 0.43, 0.47, 0.32],
        linkDefaultWidth: 1.15,
        linkOpacity: 0.9,
        simulationGravity: 0.025,
        simulationRepulsion: 2.4,
        simulationLinkSpring: 0.72,
        simulationLinkDistance: 92,
        simulationFriction: 0.82,
        simulationCluster: 0.08,
        simulationCollision: true,
        simulationCollisionPadding: 10,
        scalePointsOnZoom: true,
        pointSamplingDistance: 72,
        attribution: "",
        onPointClick: (index: number) => {
          const n = nodesRef.current[index];
          if (n) onSelect(n.id);
        },
        onPointDoubleClick: (index: number) => {
          const n = nodesRef.current[index];
          if (n) onOpen(n.id);
        },
        onBackgroundClick: () => onSelect(null),
      } as never);
      graphRef.current = graph;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    return () => {
      graphRef.current = null;
      graph?.destroy();
    };
    // The graph instance is intentionally created once; data updates are pushed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const indices = useMemo(() => new Map(nodes.map((n, i) => [n.id, i])), [nodes]);
  const degrees = useMemo(() => {
    const d = new Map<string, number>();
    for (const e of edges) {
      d.set(e.from, (d.get(e.from) ?? 0) + 1);
      d.set(e.to, (d.get(e.to) ?? 0) + 1);
    }
    return d;
  }, [edges]);

  useImperativeHandle(ref, () => ({
    zoomTo(path) {
      const i = indices.get(path);
      if (i !== undefined) graphRef.current?.zoomToPointByIndex(i, 650, 3.4, true, true);
    },
    fit() {
      graphRef.current?.fitView(550, 0.16, true);
    },
  }), [indices]);

  useEffect(() => {
    const graph = graphRef.current;
    if (!graph || error) return;
    const positions = new Float32Array(nodes.length * 2);
    const colors = new Float32Array(nodes.length * 4);
    const sizes = new Float32Array(nodes.length);
    const clusters: (number | undefined)[] = [];
    const clusterNames = [...new Set(nodes.map((n) => clusterOf(n.id)))];
    nodes.forEach((n, i) => {
      const h = hashString(n.id);
      const angle = ((h % 628) / 100) + i * 0.17;
      const radius = 260 + (h % 740);
      positions[i * 2] = 2048 + Math.cos(angle) * radius;
      positions[i * 2 + 1] = 2048 + Math.sin(angle) * radius;
      const clusterIndex = Math.max(0, clusterNames.indexOf(clusterOf(n.id)));
      clusters.push(clusterIndex);
      const palette = dark ? paletteDark : paletteLight;
      const rgba = hexToRgba(palette[clusterIndex % palette.length], selected === n.id ? 0.95 : 0.78);
      colors.set(rgba, i * 4);
      sizes[i] = 4.5 + Math.min(12, (degrees.get(n.id) ?? 0) * 1.45) + (selected === n.id ? 2.5 : 0);
    });
    const flatLinks: number[] = [];
    const linkColors: number[] = [];
    const linkWidths: number[] = [];
    for (const e of edges) {
      const a = indices.get(e.from);
      const b = indices.get(e.to);
      if (a === undefined || b === undefined) continue;
      flatLinks.push(a, b);
      const accent = hexToRgba(dark ? "#8f959c" : "#8e939a", e.kind === "embed" ? 0.42 : 0.3);
      linkColors.push(...accent);
      linkWidths.push(e.kind === "embed" ? 1.25 : 0.9);
    }
    graph.setPointPositions(positions);
    graph.setPointColors(colors);
    graph.setPointSizes(sizes);
    graph.setPointClusters(clusters);
    graph.setLinks(new Float32Array(flatLinks));
    graph.setLinkColors(new Float32Array(linkColors));
    graph.setLinkWidths(new Float32Array(linkWidths));
    const selectedIndex = selected ? indices.get(selected) : undefined;
    const highlight = focusIds ? nodes.map((n, i) => (focusIds.has(n.id) ? i : -1)).filter((i) => i >= 0) : undefined;
    graph.setConfigPartial({
      focusedPointIndex: selectedIndex,
      highlightedPointIndices: highlight,
      pointGreyoutOpacity: focusIds ? 0.12 : undefined,
      linkGreyoutOpacity: focusIds ? 0.045 : undefined,
    });
    graph.render(undefined, 500);
    graph.unpause();
  }, [nodes, edges, indices, degrees, selected, focusIds, dark, error]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const graph = graphRef.current;
      const host = hostRef.current;
      const labels = labelRef.current;
      if (!graph || !host || !labels || !graph.isReady) return;
      try {
        const arr = graph.getPointPositionsArray();
        const w = host.clientWidth;
        const h = host.clientHeight;
        const occupied: { x: number; y: number; w: number; h: number }[] = [];
        labels.querySelectorAll<HTMLElement>("[data-label-index]").forEach((el) => {
          const i = Number(el.dataset.labelIndex);
          const x = arr[i * 2];
          const y = arr[i * 2 + 1];
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            el.style.opacity = "0";
            return;
          }
          const [sx, sy] = graph.spaceToScreenPosition([x, y]);
          const box = { x: sx + 8, y: sy - 13, w: el.offsetWidth + 8, h: el.offsetHeight + 4 };
          const inView = sx > -80 && sy > -30 && sx < w + 80 && sy < h + 30;
          const collides = occupied.some((b) => box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y);
          const visible = inView && !collides;
          if (visible) occupied.push(box);
          el.style.opacity = visible ? "" : "0";
          el.style.transform = `translate(${Math.round(sx + 10)}px, ${Math.round(sy - 12)}px)`;
        });
      } catch {
        // positions are briefly unavailable while the GPU device initializes
      }
    }, 90);
    return () => window.clearInterval(id);
  }, []);

  const labelNodes = useMemo(() => {
    return [...nodes]
      .sort((a, b) => (degrees.get(b.id) ?? 0) - (degrees.get(a.id) ?? 0) || a.title.localeCompare(b.title))
      .slice(0, 42);
  }, [nodes, degrees]);

  if (error) {
    return (
      <div className="graph-fallback">
        <EmptyState icon={<Network size={28} />} title="WebGL graph unavailable" detail={error} />
      </div>
    );
  }

  return (
    <div className="cosmos-shell">
      <div ref={hostRef} className="cosmos-host" data-testid="cosmos-host" />
      <div ref={labelRef} className="graph-label-layer">
        {labelNodes.map((n) => (
          <button
            key={n.id}
            data-label-index={indices.get(n.id)}
            className={`graph-label ${selected === n.id ? "selected" : ""}`}
            onClick={() => onSelect(n.id)}
            onDoubleClick={() => onOpen(n.id)}
          >
            {n.title}
          </button>
        ))}
      </div>
    </div>
  );
});

export function GraphView({ graph, dark, current, pulses, onOpen }: { graph: GraphData; dark: boolean; current?: string | null; pulses?: Record<string, { at: number; type: string }>; onOpen: (path: string) => void }) {
  const canvasRef = useRef<GraphCanvasHandle>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState(false);
  const [depth, setDepth] = useState(1);
  const [hideOrphans, setHideOrphans] = useState(false);
  const [cluster, setCluster] = useState<string>("all");
  const [mode, setMode] = useState<"neural" | "local">("neural");

  const clusters = useMemo(() => [...new Set(graph.nodes.map((n) => clusterOf(n.id)))].sort(), [graph.nodes]);
  const dateRange = useMemo(() => {
    const vals = graph.nodes.map((n) => dateOrdinal(nodeDate(n))).filter(Boolean);
    const min = Math.min(...vals, dateOrdinal(new Date().toISOString()));
    const max = Math.max(...vals, dateOrdinal(new Date().toISOString()));
    return { min, max };
  }, [graph.nodes]);
  const [time, setTime] = useState(dateRange.max);
  useEffect(() => setTime(dateRange.max), [dateRange.max]);

  const degree = useMemo(() => {
    const d = new Map<string, number>();
    for (const e of graph.edges) {
      d.set(e.from, (d.get(e.from) ?? 0) + 1);
      d.set(e.to, (d.get(e.to) ?? 0) + 1);
    }
    return d;
  }, [graph.edges]);

  const focusIds = useMemo(() => {
    if (!focus || !selected) return null;
    const keep = new Set([selected]);
    let frontier = [selected];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const e of graph.edges) {
        if (frontier.includes(e.from) && !keep.has(e.to)) { keep.add(e.to); next.push(e.to); }
        if (frontier.includes(e.to) && !keep.has(e.from)) { keep.add(e.from); next.push(e.from); }
      }
      frontier = next;
    }
    return keep;
  }, [focus, selected, depth, graph.edges]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let keep = new Set(graph.nodes.map((n) => n.id));
    if (cluster !== "all") keep = new Set([...keep].filter((id) => clusterOf(id) === cluster));
    keep = new Set([...keep].filter((id) => {
      const n = graph.nodes.find((x) => x.id === id);
      if (!n) return false;
      const d = dateOrdinal(nodeDate(n));
      return !d || d <= time;
    }));
    if (q) {
      keep = new Set([...keep].filter((id) => {
        const n = graph.nodes.find((x) => x.id === id);
        const direct = id.toLowerCase().includes(q) || (n?.title ?? "").toLowerCase().includes(q);
        if (direct) return true;
        return graph.edges.some((e) =>
          (keep.has(e.from) && e.to === id && (e.from.toLowerCase().includes(q) || (graph.nodes.find((x) => x.id === e.from)?.title ?? "").toLowerCase().includes(q))) ||
          (keep.has(e.to) && e.from === id && (e.to.toLowerCase().includes(q) || (graph.nodes.find((x) => x.id === e.to)?.title ?? "").toLowerCase().includes(q)))
        );
      }));
    }
    if (hideOrphans) keep = new Set([...keep].filter((id) => (degree.get(id) ?? 0) > 0 || id === selected));
    const nodes = graph.nodes.filter((n) => keep.has(n.id));
    const nodeSet = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => nodeSet.has(e.from) && nodeSet.has(e.to));
    return { nodes, edges };
  }, [graph, cluster, time, query, hideOrphans, degree, selected]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return filtered.nodes.filter((n) => n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)).slice(0, 6);
  }, [filtered.nodes, query]);

  const localFiltered = useMemo(() => {
    const center = current && graph.nodes.some((n) => n.id === current) ? current : selected;
    if (!center) return filtered;
    const keep = new Set([center]);
    for (const e of graph.edges) {
      if (e.from === center) keep.add(e.to);
      if (e.to === center) keep.add(e.from);
    }
    const allowed = new Set(filtered.nodes.map((n) => n.id));
    const nodes = filtered.nodes.filter((n) => keep.has(n.id) && allowed.has(n.id));
    const nodeSet = new Set(nodes.map((n) => n.id));
    return { nodes, edges: filtered.edges.filter((e) => nodeSet.has(e.from) && nodeSet.has(e.to)) };
  }, [current, selected, filtered, graph.nodes, graph.edges]);

  const displayed = mode === "local" ? localFiltered : filtered;
  const webglAvailable = useMemo(() => supportsWebGL(), []);

  const selectedNode = graph.nodes.find((n) => n.id === selected) ?? null;
  const isoForOrdinal = (ord: number) => new Date(ord * 86400000).toISOString().slice(0, 10);

  function zoomFirst() {
    const first = matches[0];
    if (!first) return;
    setSelected(first.id);
    canvasRef.current?.zoomTo(first.id);
  }

  if (!graph.nodes.length) {
    return <EmptyState icon={<Network size={30} />} title="No graph yet" detail="Import or create linked notes and the memory graph will appear here." />;
  }

  return (
    <div className="graph-view screen" data-testid="graph-screen">
      <div className="view-header glass-header">
        <div>
          <div className="eyebrow"><Network size={13} /> WebGL memory graph</div>
          <h1>Memory landscape</h1>
          <p>Clusters, time, focus, and evidence in one spatial view.</p>
        </div>
        <div className="header-actions">
          <div className="segmented-control" role="tablist" aria-label="Graph mode">
            <button className={mode === "neural" ? "on" : ""} onClick={() => setMode("neural")}>Neural</button>
            <button className={mode === "local" ? "on" : ""} onClick={() => setMode("local")}>Local</button>
          </div>
          <Button variant="subtle" onClick={() => mode === "neural" ? undefined : canvasRef.current?.fit()}><Expand size={15} /> Fit</Button>
          <Button variant={focus ? "primary" : "subtle"} disabled={!selected || mode === "neural"} onClick={() => setFocus(!focus)}><Crosshair size={15} /> Focus</Button>
        </div>
      </div>

      <div className="graph-toolbar panel floating-panel">
        <div className="graph-search-box">
          <Search size={15} />
          <input
            aria-label="Search graph"
            placeholder="Search-to-zoom…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") zoomFirst(); }}
          />
          {query && <button className="mini-action" onClick={zoomFirst}><ZoomIn size={14} /></button>}
        </div>
        {matches.length > 0 && (
          <div className="graph-match-popover">
            {matches.map((m) => (
              <button key={m.id} onClick={() => { setSelected(m.id); canvasRef.current?.zoomTo(m.id); }}>
                <span>{m.title}</span><small>{m.id}</small>
              </button>
            ))}
          </div>
        )}
        <div className="cluster-chips">
          <button className={cluster === "all" ? "chip on" : "chip"} onClick={() => setCluster("all")}>All</button>
          {clusters.map((c) => <button key={c} className={cluster === c ? "chip on" : "chip"} onClick={() => setCluster(c)}>{c}</button>)}
        </div>
        <label className="toggle-row compact"><input type="checkbox" checked={hideOrphans} onChange={(e) => setHideOrphans(e.target.checked)} /> hide orphans</label>
        <div className="depth-control">
          {[1, 2].map((d) => <button key={d} className={depth === d ? "chip on" : "chip"} onClick={() => setDepth(d)}>{d} hop</button>)}
        </div>
      </div>

      <div className="graph-stage">
        {mode === "neural" && webglAvailable ? (
          <Suspense fallback={<div className="graph-settling">Loading neural graph…</div>}>
            <BrainGraph
              graph={displayed}
              dark={dark}
              selected={selected}
              pulses={pulses ?? {}}
              onSelect={setSelected}
              onOpen={onOpen}
            />
          </Suspense>
        ) : (
          <GraphCanvas
            ref={canvasRef}
            nodes={displayed.nodes}
            edges={displayed.edges}
            selected={selected}
            focusIds={mode === "local" ? new Set(displayed.nodes.map((n) => n.id)) : focusIds}
            dark={dark}
            onSelect={setSelected}
            onOpen={onOpen}
          />
        )}
        <Panel className={`graph-details ${selectedNode ? "is-open" : "is-empty"}`}>
          {selectedNode ? (
            <>
              <div className="eyebrow"><Eye size={13} /> selected memory</div>
              <h3>{selectedNode.title}</h3>
              <p className="path-text">{selectedNode.id}</p>
              <div className="badge-row">
                {(selectedNode.tags ?? []).map((t) => <Badge key={t} tone="accent">#{t}</Badge>)}
                <Badge>{degree.get(selectedNode.id) ?? 0} links</Badge>
                {nodeDate(selectedNode) && <Badge tone="cyan">{nodeDate(selectedNode)}</Badge>}
              </div>
              <div className="detail-actions">
                <Button variant="primary" size="sm" onClick={() => onOpen(selectedNode.id)}>Open note</Button>
                <Button variant="subtle" size="sm" onClick={() => canvasRef.current?.zoomTo(selectedNode.id)}>Zoom</Button>
              </div>
            </>
          ) : (
            <>
              <div className="eyebrow"><Eye size={13} /> inspect</div>
              <h3>Select a node</h3>
              <p>Click once to inspect, double-click to open. Search results zoom directly to a memory.</p>
            </>
          )}
        </Panel>
        <div className="time-slider panel">
          <div className="time-label"><CalendarClock size={15} /><span>Memory time</span><b>{isoForOrdinal(time)}</b></div>
          <input
            aria-label="Time slider"
            type="range"
            min={dateRange.min}
            max={dateRange.max}
            value={clamp(time, dateRange.min, dateRange.max)}
            onChange={(e) => setTime(Number(e.target.value))}
          />
          <div className="time-scale"><span>{isoForOrdinal(dateRange.min)}</span><span>{isoForOrdinal(dateRange.max)}</span></div>
        </div>
        <div className="graph-count panel">{displayed.nodes.length}/{graph.nodes.length} notes · {displayed.edges.length} links</div>
      </div>
    </div>
  );
}
