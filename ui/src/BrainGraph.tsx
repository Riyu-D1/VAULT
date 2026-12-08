import { useEffect, useMemo, useRef, useState } from "react";
import ForceGraph3D, { type ForceGraphMethods, type NodeObject } from "react-force-graph-3d";
import Graph from "graphology";
import louvain from "graphology-communities-louvain";
import { forceCollide, forceX, forceY, forceZ } from "d3-force-3d";
import * as THREE from "three";
import type { GraphData, GraphNode } from "./types";
import { hashString } from "./utils";

type PulseMap = Record<string, { at: number; type: string }>;

interface BrainNode extends NodeObject {
  id: string;
  title: string;
  community: number;
  degree: number;
  folder: string;
  color: string;
  size: number;
  ax: number;
  ay: number;
  az: number;
}

interface BrainLink {
  source: string;
  target: string;
  kind: string;
}

function folderOf(path: string) {
  return path.includes("/") ? path.split("/")[0] : "Vault";
}

function seeded(seed: number) {
  let x = seed || 1;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

function brainAnchor(index: number, total: number, radius: number) {
  const side = index % 2 === 0 ? -1 : 1;
  const rows = Math.max(1, Math.ceil(total / 2));
  const row = Math.floor(index / 2);
  const centered = row - (rows - 1) / 2;
  const jitter = Math.sin(index * 2.173) * 0.045;
  return {
    x: side * radius * (0.62 + jitter),
    y: centered * radius * 0.34 + Math.sin(index * 1.31) * radius * 0.035,
    z: ((index * 0.61803398875) % 1 - 0.5) * radius * 0.52,
  };
}

function detectCommunities(nodes: GraphNode[], edges: { from: string; to: string }[]) {
  const fallback = new Map(nodes.map((n) => [n.id, Math.abs(hashString(folderOf(n.id))) % 97]));
  if (!nodes.length || nodes.length > 6000) return fallback;
  try {
    const g = new Graph({ multi: false, type: "undirected" });
    for (const n of nodes) g.addNode(n.id);
    const present = new Set(nodes.map((n) => n.id));
    for (const e of edges) {
      if (present.has(e.from) && present.has(e.to) && e.from !== e.to && !g.hasEdge(e.from, e.to)) g.addEdge(e.from, e.to);
    }
    const rng = seeded(42);
    const communities = louvain(g, { resolution: 0.72, rng, fastLocalMoves: true });
    return new Map(nodes.map((n) => [n.id, Number(communities[n.id] ?? 0)]));
  } catch {
    return fallback;
  }
}

function communityColors(dark: boolean) {
  return dark
    ? ["#adadb2", "#83b8e6", "#88c9c2", "#c0a08e", "#9fb0d9", "#aac2a5", "#b8b0d4", "#cba3ae"]
    : ["#77777c", "#326da8", "#4f8580", "#806656", "#5f739f", "#657b62", "#746d99", "#8a6873"];
}

export function supportsWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export function BrainGraph({
  graph,
  dark,
  selected,
  pulses,
  onSelect,
  onOpen,
  onReady,
  fitSignal = 0,
}: {
  graph: GraphData;
  dark: boolean;
  selected: string | null;
  pulses: PulseMap;
  onSelect: (path: string | null) => void;
  onOpen: (path: string) => void;
  onReady?: () => void;
  fitSignal?: number;
}) {
  const fgRef = useRef<ForceGraphMethods<BrainNode, BrainLink> | undefined>(undefined);
  const hostRef = useRef<HTMLDivElement>(null);
  const labelLayerRef = useRef<HTMLDivElement>(null);
  const [engineStopped, setEngineStopped] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const lastInteractionRef = useRef(0);
  const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const data = useMemo(() => {
    const ids = new Set(graph.nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    const degrees = new Map<string, number>();
    for (const e of edges) {
      degrees.set(e.from, (degrees.get(e.from) ?? 0) + 1);
      degrees.set(e.to, (degrees.get(e.to) ?? 0) + 1);
    }
    const communities = detectCommunities(graph.nodes, edges);
    const counts = new Map<number, number>();
    for (const n of graph.nodes) {
      const c = communities.get(n.id) ?? 0;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const communityIds = [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
    const communityIndex = new Map(communityIds.map((c, i) => [c, i]));
    const scale = Math.max(110, Math.sqrt(Math.max(1, graph.nodes.length)) * 8.5);
    const anchors = new Map<number, { x: number; y: number; z: number }>();
    for (const [community, idx] of communityIndex) anchors.set(community, brainAnchor(idx, communityIds.length, scale));
    const colors = communityColors(dark);
    const nodes: BrainNode[] = graph.nodes.map((n, i) => {
      const community = communities.get(n.id) ?? 0;
      const cIndex = communityIndex.get(community) ?? 0;
      const anchor = anchors.get(community) ?? { x: 0, y: 0, z: 0 };
      const rnd = seeded(hashString(n.id));
      const members = counts.get(community) ?? 1;
      const localRadius = Math.max(9, Math.sqrt(members) * 4.8);
      const gaussianish = () => (rnd() + rnd() + rnd()) / 3 - 0.5;
      const elongation = 1.18 + rnd() * 0.82;
      const lx = gaussianish() * 2 * localRadius * elongation;
      const ly = gaussianish() * 2 * localRadius * (0.58 + rnd() * 0.34);
      const lz = gaussianish() * 2 * localRadius * (0.7 + rnd() * 0.48);
      const yaw = (cIndex * 1.731 + 0.4) % (Math.PI * 2);
      const pitch = (cIndex * 0.617 + 0.2) % (Math.PI * 2);
      const rx = lx * Math.cos(yaw) - lz * Math.sin(yaw);
      const rz0 = lx * Math.sin(yaw) + lz * Math.cos(yaw);
      const ry = ly * Math.cos(pitch) - rz0 * Math.sin(pitch);
      const rz = ly * Math.sin(pitch) + rz0 * Math.cos(pitch);
      const degree = degrees.get(n.id) ?? 0;
      return {
        id: n.id,
        title: n.title,
        community,
        degree,
        folder: folderOf(n.id),
        color: colors[cIndex % colors.length],
        size: 1.12 + Math.min(3.1, Math.sqrt(degree) * 0.72),
        ax: anchor.x,
        ay: anchor.y,
        az: anchor.z,
        x: anchor.x + rx,
        y: anchor.y + ry,
        z: anchor.z + rz,
      };
    });
    return { nodes, links: edges.map((e) => ({ source: e.from, target: e.to, kind: e.kind })) as BrainLink[] };
  }, [graph, dark]);

  const useInstancedNodes = data.nodes.length > 3000;
  const renderData = useMemo(() => {
    if (!useInstancedNodes) return data;
    const degree = new Map<string, number>();
    for (const l of data.links) {
      degree.set(l.source, (degree.get(l.source) ?? 0) + 1);
      degree.set(l.target, (degree.get(l.target) ?? 0) + 1);
    }
    // LOD: preserve the structural backbone and cap per-frame link objects. Nodes
    // remain complete, but are drawn through a single instanced mesh below.
    const links = data.links.filter((l) => (degree.get(l.source) ?? 0) > 1 || (degree.get(l.target) ?? 0) > 1).slice(0, 9000);
    return { nodes: data.nodes, links };
  }, [data, useInstancedNodes]);

  useEffect(() => {
    if (!useInstancedNodes) return;
    const fg = fgRef.current;
    if (!fg) return;
    const geometry = new THREE.SphereGeometry(1, 8, 6);
    const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.82, depthWrite: true });
    const mesh = new THREE.InstancedMesh(geometry, material, data.nodes.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    data.nodes.forEach((node, i) => mesh.setColorAt(i, color.set(node.color)));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    fg.scene().add(mesh);
    let raf = 0;
    const tick = () => {
      for (let i = 0; i < data.nodes.length; i++) {
        const n = data.nodes[i];
        const scale = Math.max(0.9, n.size * 1.35);
        matrix.makeScale(scale, scale, scale);
        matrix.setPosition(n.x ?? 0, n.y ?? 0, n.z ?? 0);
        mesh.setMatrixAt(i, matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      fg.scene().remove(mesh);
      geometry.dispose();
      material.dispose();
    };
  }, [useInstancedNodes, data.nodes]);

  const important = useMemo(() => {
    const top = [...data.nodes].sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title)).slice(0, 18);
    const focus = data.nodes.filter((n) => n.id === selected || n.id === hoverId);
    const seen = new Set<string>();
    return [...focus, ...top].filter((n) => !seen.has(n.id) && (seen.add(n.id), true));
  }, [data.nodes, selected, hoverId]);

  const selectedNeighbors = useMemo(() => {
    if (!selected) return null;
    const keep = new Set([selected]);
    for (const e of graph.edges) {
      if (e.from === selected) keep.add(e.to);
      if (e.to === selected) keep.add(e.from);
    }
    return keep;
  }, [selected, graph.edges]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const scene = fg.scene();
    scene.fog = new THREE.FogExp2(dark ? 0x1b1b1d : 0xf7f7f8, data.nodes.length > 500 ? 0.0011 : 0.00135);
    scene.background = null;
    const initialDistance = Math.max(190, Math.sqrt(data.nodes.length) * 25);
    fg.cameraPosition({ x: initialDistance * 0.16, y: initialDistance * 0.09, z: initialDistance }, { x: 0, y: 0, z: 0 }, 0);
    const charge = fg.d3Force("charge");
    if (charge?.strength) charge.strength(data.nodes.length < 100 ? -28 : -3.2);
    const link = fg.d3Force("link");
    if (link?.distance) {
      link.distance((l: BrainLink) => {
        const source = l.source as unknown as BrainNode;
        const target = l.target as unknown as BrainNode;
        return source?.community === target?.community ? 17 : 46;
      });
      link.strength?.((l: BrainLink) => {
        const source = l.source as unknown as BrainNode;
        const target = l.target as unknown as BrainNode;
        return source?.community === target?.community ? 0.12 : 0.006;
      });
    }
    fg.d3Force("x", forceX((node: BrainNode) => node.ax).strength(0.34) as never);
    fg.d3Force("y", forceY((node: BrainNode) => node.ay).strength(0.34) as never);
    fg.d3Force("z", forceZ((node: BrainNode) => node.az).strength(0.34) as never);
    fg.d3Force("collide", forceCollide((node: BrainNode) => Math.max(2.8, node.size * 3.1) + 1.2) as never);
    const id = window.setTimeout(() => {
      fg.zoomToFit(reducedMotion ? 0 : 650, 44);
      onReady?.();
    }, 180);
    const settle = window.setTimeout(() => setEngineStopped(true), reducedMotion ? 80 : 1300);
    return () => { window.clearTimeout(id); window.clearTimeout(settle); };
  }, [data.nodes.length, dark, onReady, reducedMotion]);

  useEffect(() => {
    if (fitSignal > 0) fgRef.current?.zoomToFit(reducedMotion ? 0 : 550, 42);
  }, [fitSignal, reducedMotion]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || data.nodes.length > 1200) return;
    const scene = fg.scene();
    const communities = new Map<number, BrainNode[]>();
    for (const n of data.nodes) communities.set(n.community, [...(communities.get(n.community) ?? []), n]);
    const halos: THREE.Mesh[] = [];
    for (const nodes of communities.values()) {
      if (nodes.length < 4) continue;
      const cx = nodes.reduce((a, n) => a + (n.ax ?? 0), 0) / nodes.length;
      const cy = nodes.reduce((a, n) => a + (n.ay ?? 0), 0) / nodes.length;
      const cz = nodes.reduce((a, n) => a + (n.az ?? 0), 0) / nodes.length;
      const radius = Math.max(16, Math.sqrt(nodes.length) * 7.2);
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(nodes[0].color),
        transparent: true,
        opacity: dark ? 0.034 : 0.024,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), material);
      mesh.position.set(cx, cy, cz);
      mesh.scale.set(radius * 1.55, radius * 0.92, radius * 1.08);
      mesh.rotation.set(0.2, nodes[0].community * 0.41, -0.1);
      scene.add(mesh);
      halos.push(mesh);
    }
    return () => {
      for (const mesh of halos) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
    };
  }, [data.nodes, dark]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || reducedMotion) return;
    const interact = () => { lastInteractionRef.current = Date.now(); };
    host.addEventListener("pointerdown", interact);
    host.addEventListener("wheel", interact, { passive: true });
    const id = window.setInterval(() => {
      const controls = fgRef.current?.controls() as unknown as { autoRotate: boolean; autoRotateSpeed: number } | undefined;
      if (!controls) return;
      controls.autoRotate = Date.now() - lastInteractionRef.current > 4200;
      controls.autoRotateSpeed = 0.24;
    }, 500);
    return () => {
      host.removeEventListener("pointerdown", interact);
      host.removeEventListener("wheel", interact);
      window.clearInterval(id);
    };
  }, [reducedMotion]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const fg = fgRef.current;
      const host = hostRef.current;
      const layer = labelLayerRef.current;
      if (!fg || !host || !layer) return;
      const width = host.clientWidth;
      const height = host.clientHeight;
      const occupied: { x: number; y: number; w: number; h: number }[] = [];
      layer.querySelectorAll<HTMLElement>("[data-neural-label]").forEach((el) => {
        const node = data.nodes.find((n) => n.id === el.dataset.neuralLabel);
        if (!node || node.x === undefined || node.y === undefined || node.z === undefined) {
          el.style.opacity = "0";
          return;
        }
        const p = fg.graph2ScreenCoords(node.x, node.y, node.z);
        const box = { x: p.x + 5, y: p.y - 13, w: el.offsetWidth + 8, h: el.offsetHeight + 4 };
        const inView = p.x > -60 && p.x < width + 60 && p.y > -30 && p.y < height + 30;
        const collides = occupied.some((b) => box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y);
        const cameraDistance = fg.camera().position.length();
        const zoomedIn = cameraDistance < Math.max(170, Math.sqrt(data.nodes.length) * 12);
        const focused = node.id === selected || node.id === hoverId;
        const visible = inView && !collides && (focused || zoomedIn);
        if (visible) occupied.push(box);
        el.style.opacity = visible ? "" : "0";
        el.style.transform = `translate(${Math.round(p.x + 7)}px, ${Math.round(p.y - 11)}px)`;
      });
    }, 80);
    return () => window.clearInterval(id);
  }, [data.nodes, selected, hoverId]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const scene = fg.scene();
    const rings: { mesh: THREE.Mesh; key: string; born: number; node: BrainNode }[] = [];
    const material = new THREE.MeshBasicMaterial({ color: dark ? 0x64d2ff : 0x007aff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    let raf = 0;
    const tick = () => {
      const now = Date.now();
      for (const [path, pulse] of Object.entries(pulses)) {
        if (rings.some((r) => r.key === path) || now - pulse.at > 1800) continue;
        const node = data.nodes.find((n) => n.id === path);
        if (!node) continue;
        const mesh = new THREE.Mesh(new THREE.RingGeometry(3.1, 3.55, 40), material.clone());
        mesh.renderOrder = 10;
        scene.add(mesh);
        rings.push({ mesh, key: path, born: pulse.at, node });
      }
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i];
        const age = (now - r.born) / 1500;
        if (age >= 1) {
          scene.remove(r.mesh);
          r.mesh.geometry.dispose();
          (r.mesh.material as THREE.Material).dispose();
          rings.splice(i, 1);
          continue;
        }
        if (r.node.x !== undefined) r.mesh.position.set(r.node.x, r.node.y ?? 0, r.node.z ?? 0);
        r.mesh.quaternion.copy(fg.camera().quaternion);
        const s = 1 + age * 2.15;
        r.mesh.scale.setScalar(s);
        (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - age) * 0.2;
      }
      raf = requestAnimationFrame(tick);
    };
    if (!reducedMotion) raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      for (const r of rings) {
        scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        (r.mesh.material as THREE.Material).dispose();
      }
      material.dispose();
    };
  }, [pulses, data.nodes, dark, reducedMotion]);

  const nodeColor = (node: BrainNode) => {
    if (!selectedNeighbors) return node.color;
    if (node.id === selected) return dark ? "#409cff" : "#007aff";
    if (selectedNeighbors.has(node.id)) return node.color;
    return dark ? "#4a4a4e" : "#c8c8cc";
  };

  return (
    <div ref={hostRef} className="neural-host" data-testid="neural-graph">
      <ForceGraph3D<BrainNode, BrainLink>
        ref={fgRef}
        graphData={renderData}
        nodeId="id"
        linkSource="source"
        linkTarget="target"
        backgroundColor="rgba(0,0,0,0)"
        showNavInfo={false}
        width={hostRef.current?.clientWidth}
        height={hostRef.current?.clientHeight}
        nodeRelSize={1.85}
        nodeVal={(n) => n.size}
        nodeColor={nodeColor}
        nodeThreeObject={useInstancedNodes ? () => new THREE.Object3D() : undefined}
        nodeOpacity={0.94}
        nodeResolution={data.nodes.length > 3000 ? 4 : 10}
        linkColor={(l) => l.kind === "embed" ? (dark ? "#7a8794" : "#8d959e") : (dark ? "#6f757c" : "#9aa0a7")}
        linkWidth={(l) => l.kind === "embed" ? 0.42 : 0.32}
        linkOpacity={selected ? 0.11 : 0.27}
        linkResolution={useInstancedNodes ? 1 : 2}
        linkCurvature={useInstancedNodes ? 0 : 0.32}
        linkCurveRotation={(l) => ((hashString(`${l.source}${l.target}`) % 100) / 100) * Math.PI * 2}
        enableNavigationControls={true}
        enableNodeDrag={true}
        enablePointerInteraction={!useInstancedNodes}
        forceEngine="d3"
        numDimensions={3}
        warmupTicks={0}
        cooldownTicks={data.nodes.length > 3000 ? 0 : reducedMotion ? 0 : 32}
        d3AlphaDecay={0.055}
        d3VelocityDecay={0.42}
        onEngineStop={() => {
          setEngineStopped(true);
          fgRef.current?.zoomToFit(reducedMotion ? 0 : 650, 44);
        }}
        onNodeHover={(node) => setHoverId(node?.id ?? null)}
        onNodeClick={(node) => onSelect(node.id)}
        onNodeRightClick={(node) => onOpen(node.id)}
        onBackgroundClick={() => onSelect(null)}
        nodeLabel={(n) => `${n.title}\n${n.id}`}
      />
      <div ref={labelLayerRef} className="graph-label-layer neural-labels">
        {important.map((n) => (
          <button
            key={n.id}
            data-neural-label={n.id}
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
}
