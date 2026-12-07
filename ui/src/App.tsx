import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { api, type SearchHit, type Outline, type Related, type Stats, type Graph, type MemoryFact } from "./api";
import { createRenderer, stripFrontmatter, parseFrontmatter } from "./md";
import { StoreProvider, useStore } from "./store";
import { Editor } from "./cm";

const md = createRenderer();

// ---------------- helpers ----------------

function useDebounce<T>(v: T, ms: number): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

const base = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "");

// ---------------- left sidebar ----------------

function FileTree({ onOpen, refresh }: { onOpen: (p: string) => void; refresh: () => void }) {
  const { state, dispatch } = useStore();
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  interface Node { name: string; path?: string; children: Record<string, Node> }
  const tree = useMemo(() => {
    const root: Record<string, Node> = {};
    for (const p of state.notes) {
      if (filter && !p.toLowerCase().includes(filter.toLowerCase())) continue;
      const parts = p.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        node = (node[parts[i]] ??= { name: parts[i], children: {} }).children;
      }
      node[parts[parts.length - 1]] = { name: parts[parts.length - 1], path: p, children: {} };
    }
    return root;
  }, [state.notes, filter]);

  const render = (n: Record<string, Node>, depth = 0): React.ReactNode =>
    Object.values(n)
      .sort((a, b) => (a.path ? 1 : 0) - (b.path ? 1 : 0) || a.name.localeCompare(b.name))
      .map((n) =>
        n.path ? (
          <div
            key={n.path}
            className={`file ${state.current === n.path ? "active" : ""}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            onClick={() => onOpen(n.path!)}
          >
            {base(n.path)}
          </div>
        ) : (
          <div key={n.name}>
            <div
              className="folder"
              style={{ paddingLeft: 10 + depth * 14 }}
              onClick={() =>
                setCollapsed((c) => {
                  const s = new Set(c);
                  s.has(n.name + depth) ? s.delete(n.name + depth) : s.add(n.name + depth);
                  return s;
                })
              }
            >
              {collapsed.has(n.name + depth) ? "▸" : "▾"} {n.name}
            </div>
            {!collapsed.has(n.name + depth) && render(n.children, depth + 1)}
          </div>
        )
      );

  return (
    <div className="side-body">
      <input
        className="filter"
        placeholder="Filter files…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <button className="new-note" onClick={newNote}>+ New note</button>
      <button className="new-note" onClick={async () => { const d = await api.daily(); open(d.path); }}>
        ⌘ Daily note
      </button>
      {render(tree)}
    </div>
  );

  async function newNote() {
    const name = prompt("Note name (no .md):");
    if (!name) return;
    await api.write(`${name}.md`, `---\ncreated: ${new Date().toISOString().slice(0, 10)}\n---\n\n# ${name.split("/").pop()}\n\n`);
    refresh();
    onOpen(`${name}.md`);
  }

  function open(p: string) { onOpen(p); }
}

function SearchPanel({ onOpen }: { onOpen: (p: string) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounce(q, 250);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dq.trim()) return setHits([]);
    setBusy(true);
    api.search(dq).then(setHits).catch(() => setHits([])).finally(() => setBusy(false));
  }, [dq]);
  return (
    <div className="side-body">
      <input className="filter" placeholder="Semantic + full-text search…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {busy && <div className="hint">searching…</div>}
      {hits.map((h, i) => (
        <div key={i} className="hit" onClick={() => onOpen(h.path)}>
          <div className="hit-path">{h.path}{h.heading ? ` › ${h.heading.split(" > ").pop()}` : ""}</div>
          <div className="hit-snip">{h.snippet.replace(/\n+/g, " ").slice(0, 140)}</div>
          <div className="hit-meta" title={h.why}>{h.channels.join("+")}{h.dates[0] ? ` · ${h.dates[0]}` : ""}</div>
          {h.why && <div className="hit-meta">why: {h.why}</div>}
        </div>
      ))}
    </div>
  );
}

function TagsPanel({ onTag }: { onTag: (t: string) => void }) {
  const [tags, setTags] = useState<{ tag: string; n: number }[]>([]);
  useEffect(() => { api.tags().then(setTags); }, []);
  return (
    <div className="side-body">
      {tags.map((t) => (
        <div key={t.tag} className="tag-row" onClick={() => onTag(t.tag)}>
          #{t.tag} <span className="muted">{t.n}</span>
        </div>
      ))}
    </div>
  );
}

function MemoryPanel({ onOpen }: { onOpen: (p: string) => void }) {
  const [facts, setFacts] = useState<MemoryFact[]>([]);
  const [stats, setStats] = useState<{ facts: number; activeFacts: number; supersededFacts: number; observations: number } | null>(null);
  const [entity, setEntity] = useState("");
  const [status, setStatus] = useState("active");
  const [draft, setDraft] = useState("");
  const load = useCallback(() => {
    api.memoryFacts(entity || undefined, status || undefined).then(setFacts).catch(() => setFacts([]));
    api.memoryStats().then(setStats).catch(() => {});
  }, [entity, status]);
  useEffect(load, [load]);
  return (
    <div className="side-body">
      <h4>Memory</h4>
      {stats && (
        <div className="memory-card">
          <div><b>{stats.activeFacts}</b> active facts</div>
          <div className="muted">{stats.supersededFacts} superseded · {stats.observations} observations</div>
        </div>
      )}
      <textarea className="memory-input" placeholder="Remember a durable fact…" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button className="new-note" onClick={async () => {
        if (!draft.trim()) return;
        await api.remember(draft.trim());
        setDraft("");
        load();
      }}>Remember</button>
      <button className="new-note" onClick={async () => {
        try {
          const r = await api.exportVault();
          alert(`Exported vault to ${r.path}`);
        } catch {
          alert("Export failed");
        }
      }}>Export vault</button>
      <input className="filter" placeholder="Filter by entity or object…" value={entity} onChange={(e) => setEntity(e.target.value)} />
      <div className="memory-tabs">
        {[["active","Active"],["superseded","Superseded"],["","All"]].map(([v,label]) => (
          <button key={v || "all"} className={status===v?"on":""} onClick={() => setStatus(v)}>{label}</button>
        ))}
      </div>
      {facts.map((f) => (
        <div key={f.id} className={`memory-fact ${f.status}`} onClick={() => onOpen(f.path)}>
          <div className="memory-fact-main">{f.predicate.replace(/^favorite:/, "favorite ").replace(/_/g, " ")} <b>{f.object}</b></div>
          <div className="hit-snip">{f.text}</div>
          <div className="hit-meta">{f.date} · {f.status} · {Math.round(f.confidence*100)}% · {f.path}</div>
          {(f.bank || f.agent) && <div className="hit-meta">written by {f.agent || "human"} in {f.bank || "vault"}{f.sourceType ? ` · ${f.sourceType}` : ""}{f.writtenAt ? ` · ${f.writtenAt}` : ""}</div>}
        </div>
      ))}
      {!facts.length && <div className="hint">No matching memories yet.</div>}
    </div>
  );
}

// ---------------- graph ----------------

function GraphView({ onOpen }: { onOpen: (p: string) => void }) {
  const { state } = useStore();
  const [graph, setGraph] = useState<Graph | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [depth, setDepth] = useState(1);
  const [query, setQuery] = useState("");
  const [hideOrphans, setHideOrphans] = useState(true);
  useEffect(() => { api.graph().then(setGraph); }, []);
  useEffect(() => { setLocal(state.current); }, [state.current]);

  const { nodes, edges, totalNodes } = useMemo(() => {
    if (!graph) return { nodes: [], edges: [], totalNodes: 0 };
    let keep = new Set(graph.nodes.map((n) => n.id));
    if (local) {
      keep = new Set([local]);
      let frontier = [local];
      for (let d = 0; d < depth; d++) {
        const next: string[] = [];
        for (const e of graph.edges) {
          if (frontier.includes(e.from) && !keep.has(e.to)) { keep.add(e.to); next.push(e.to); }
          if (frontier.includes(e.to) && !keep.has(e.from)) { keep.add(e.from); next.push(e.from); }
        }
        frontier = next;
      }
    }
    if (query.trim()) {
      const q = query.toLowerCase();
      const direct = graph.nodes.filter((n) => n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)).map((n) => n.id);
      const focused = new Set(direct);
      for (const e of graph.edges) {
        if (direct.includes(e.from)) focused.add(e.to);
        if (direct.includes(e.to)) focused.add(e.from);
      }
      keep = new Set([...keep].filter((id) => focused.has(id)));
    }
    const degree = new Map<string, number>();
    for (const e of graph.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    if (hideOrphans) keep = new Set([...keep].filter((id) => (degree.get(id) ?? 0) > 0 || id === local));
    // Cap the interactive simulation and prefer hubs; Canvas 2D O(n²) physics is
    // intentionally not presented as a 50k-node global layout.
    const ranked = graph.nodes
      .filter((n) => keep.has(n.id))
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.title.localeCompare(b.title));
    const limited = new Set(ranked.slice(0, 260).map((n) => n.id));
    const nodes = ranked.filter((n) => limited.has(n.id));
    const edges = graph.edges.filter((e) => limited.has(e.from) && limited.has(e.to));
    return { nodes, edges, totalNodes: graph.nodes.length };
  }, [graph, local, depth, query, hideOrphans]);

  return (
    <div className="graph-wrap">
      <div className="graph-bar">
        <button onClick={() => setLocal(null)} className={local ? "" : "on"}>Global</button>
        <button onClick={() => setLocal(state.current)} disabled={!state.current} className={local ? "on" : ""}>Local</button>
        <button onClick={() => setDepth(1)} className={depth===1?"on":""}>1 hop</button>
        <button onClick={() => setDepth(2)} className={depth===2?"on":""}>2 hops</button>
        <label className="graph-check"><input type="checkbox" checked={hideOrphans} onChange={(e) => setHideOrphans(e.target.checked)} /> hide orphans</label>
        <input className="graph-filter" placeholder="Focus note…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="muted">{nodes.length}/{totalNodes} notes · {edges.length} links</span>
      </div>
      <ForceGraph nodes={nodes} edges={edges} current={local} onOpen={onOpen} />
    </div>
  );
}

interface GNode { id: string; title: string; x: number; y: number; vx: number; vy: number }

function ForceGraph({ nodes, edges, current, onOpen }: { nodes: Graph["nodes"]; edges: Graph["edges"]; current: string | null; onOpen: (p: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    // canvas is flex-sized by CSS; bitmap follows its own laid-out size
    const W = Math.max(200, canvas.clientWidth);
    const H = Math.max(200, canvas.clientHeight);
    const dpr = devicePixelRatio || 1;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cx = W / 2, cy = H / 2;
    const spawn = Math.min(W, H) * 0.35;
    const gnodes: GNode[] = nodes.map((n, i) => ({
      ...n,
      x: cx + spawn * Math.cos((i / nodes.length) * 2 * Math.PI) + Math.random() * 30,
      y: cy + spawn * Math.sin((i / nodes.length) * 2 * Math.PI) + Math.random() * 30,
      vx: 0, vy: 0,
    }));
    const idx = new Map(gnodes.map((n, i) => [n.id, i]));
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    const palette = ["#7aa2f7", "#9ece6a", "#e0af68", "#bb9af7", "#7dcfff", "#f7768e"];
    const rootOf = (id: string) => id.split("/")[0] || "root";
    const roots = [...new Set(gnodes.map((n) => rootOf(n.id)))];
    const colorOf = (id: string) => palette[Math.max(0, roots.indexOf(rootOf(id))) % palette.length];
    let raf = 0;
    const styles = getComputedStyle(canvas);
    const cEdge = styles.getPropertyValue("--edge") || "#555";
    const cNode = styles.getPropertyValue("--node") || "#61afef";
    const cText = styles.getPropertyValue("--text") || "#ddd";
    const draw = () => {
      ctx.clearRect(0, 0, W, H);
      ctx.strokeStyle = cEdge;
      ctx.lineWidth = 1;
      for (const e of edges) {
        const a = gnodes[idx.get(e.from)!], b = gnodes[idx.get(e.to)!];
        if (!a || !b) continue;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      ctx.font = "10px -apple-system, sans-serif";
      for (const n of gnodes) {
        const isCur = n.id === current;
        const deg = degree.get(n.id) ?? 0;
        ctx.fillStyle = isCur ? "#e06c75" : colorOf(n.id);
        ctx.beginPath();
        ctx.arc(n.x, n.y, isCur ? 7 : Math.min(8, 3.5 + Math.sqrt(deg)), 0, 2 * Math.PI);
        ctx.fill();
        if (gnodes.length < 90 || deg > 2 || isCur) {
          ctx.fillStyle = cText;
          ctx.fillText(n.title.slice(0, 24), n.x + 8, n.y + 4);
        }
      }
    };
    const step = () => {
      for (const a of gnodes) {
        for (const b of gnodes) {
          if (a === b) continue;
          const dx = a.x - b.x, dy = a.y - b.y;
          const d2 = Math.max(dx * dx + dy * dy, 400);
          const f = Math.min(900 / d2, 0.35);
          a.vx += (dx / Math.sqrt(d2)) * f;
          a.vy += (dy / Math.sqrt(d2)) * f;
        }
        a.vx += (cx - a.x) * 0.0006;
        a.vy += (cy - a.y) * 0.0006;
      }
      for (const e of edges) {
        const a = gnodes[idx.get(e.from)!], b = gnodes[idx.get(e.to)!];
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        // normalized direction × spring magnitude — otherwise ±700px offsets
        // inject hundreds of px/frame of velocity and the sim explodes to NaN
        const f = (d - 120) * 0.002;
        a.vx += (dx / d) * f; a.vy += (dy / d) * f;
        b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
      for (const n of gnodes) {
        n.vx *= 0.86; n.vy *= 0.86;
        n.x += n.vx; n.y += n.vy;
      }
      draw();
      raf = requestAnimationFrame(step);
    };
    step();
    const click = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      let best: GNode | null = null, bd = 30;
      for (const n of gnodes) {
        const d = Math.hypot(n.x - x, n.y - y);
        if (d < bd) { bd = d; best = n; }
      }
      if (best) onOpen(best.id);
    };
    canvas.addEventListener("click", click);
    return () => { cancelAnimationFrame(raf); canvas.removeEventListener("click", click); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, current]);

  return <canvas ref={canvasRef} className="graph-canvas" />;
}

// ---------------- right panels ----------------

function BacklinksPanel({ onOpen }: { onOpen: (p: string) => void }) {
  const { state } = useStore();
  const [rel, setRel] = useState<Related | null>(null);
  useEffect(() => {
    if (state.current) api.related(state.current).then(setRel).catch(() => setRel(null));
  }, [state.current]);
  if (!state.current) return <div className="hint">open a note</div>;
  return (
    <div className="side-body">
      <h4>Backlinks</h4>
      {rel?.backlinks.length ? rel.backlinks.map((b) => (
        <div key={b} className="file" onClick={() => onOpen(b)}>{base(b)}</div>
      )) : <div className="hint">none</div>}
      <h4>Outlinks</h4>
      {rel?.outlinks.map((o) => (
        <div key={o} className="file" onClick={() => onOpen(o.endsWith(".md") ? o : `${o}.md`)}>{base(o)}</div>
      ))}
      <h4>Similar notes</h4>
      {rel?.similar.length ? rel.similar.map((s) => (
        <div key={s.path} className="file" onClick={() => onOpen(s.path)}>
          {base(s.path)} <span className="muted">{s.score.toFixed(2)}</span>
        </div>
      )) : <div className="hint">needs embeddings</div>}
    </div>
  );
}

function OutlinePanel() {
  const { state, dispatch } = useStore();
  const [o, setO] = useState<Outline | null>(null);
  useEffect(() => {
    if (state.current) api.outline(state.current).then(setO).catch(() => setO(null));
  }, [state.current]);
  if (!o) return <div className="hint">open a note</div>;
  return (
    <div className="side-body">
      <h4>{o.title}</h4>
      {o.headings.map((h, i) => (
        <div key={i} className="outline-item" style={{ paddingLeft: 6 + h.path.split(" > ").length * 10 }}>
          {h.path.split(" > ").pop()} <span className="muted">{h.lines}</span>
        </div>
      ))}
      <h4>Tags</h4>
      <div>{o.tags.map((t) => <span key={t} className="tag-chip" onClick={() => dispatch({ type: "pane", pane: "search" })}>#{t}</span>)}</div>
      <h4>Dates</h4>
      <div className="muted">{o.dates.join(" · ") || "—"}</div>
    </div>
  );
}

function PropertiesPanel() {
  const { state } = useStore();
  const fm = parseFrontmatter(state.content);
  if (!fm) return <div className="hint">no frontmatter</div>;
  return (
    <div className="side-body">
      {Object.entries(fm).map(([k, v]) => (
        <div key={k} className="prop-row">
          <span className="prop-key">{k}</span>
          <span className="prop-val">{Array.isArray(v) ? v.join(", ") : String(v)}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------- AI panel ----------------

function AIPanel({ onOpen }: { onOpen: (p: string) => void }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ context: string; tokensUsed: number; hits: SearchHit[] } | null>(null);
  const [entity, setEntity] = useState("");
  const [tl, setTl] = useState<{ date: string; path: string; text: string }[] | null>(null);
  return (
    <div className="side-body">
      <h4>Ask the vault</h4>
      <input className="filter" placeholder="What do I know about…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && run()} />
      <button className="new-note" onClick={run} disabled={busy}>{busy ? "…" : "Recall"}</button>
      {result && (
        <div className="ai-result">
          <div className="muted">{result.tokensUsed} tokens · {result.hits.length} sources</div>
          <pre className="ai-ctx">{result.context}</pre>
        </div>
      )}
      <h4>Entity timeline</h4>
      <input className="filter" placeholder="entity (e.g. Alice Chen)" value={entity} onChange={(e) => setEntity(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && api.timeline(entity).then(setTl)} />
      {tl && (
        <div className="ai-result">
          {tl.map((t, i) => (
            <div key={i} className="tl-row" onClick={() => onOpen(t.path)}>
              <span className="muted">{t.date}</span> {t.path.split("/").pop()!.replace(".md", "")}
              <div className="hit-snip">{t.text.slice(0, 120)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
  async function run() {
    setBusy(true);
    try { setResult(await api.recall(q)); } finally { setBusy(false); }
  }
}

// ---------------- command palette ----------------

function Palette({ onOpen, refresh }: { onOpen: (p: string) => void; refresh: () => void }) {
  const { state, dispatch } = useStore();
  const [q, setQ] = useState("");
  const commands = useMemo(
    () => [
      { name: "Open daily note", run: async () => open((await api.daily()).path) },
      { name: "New note…", run: () => dispatch({ type: "pane", pane: "files" }) },
      { name: "Toggle preview", run: () => dispatch({ type: "togglePreview" }) },
      { name: "Toggle theme", run: () => dispatch({ type: "theme", theme: state.theme === "dark" ? "light" : "dark" }) },
      { name: "Rebuild index", run: async () => { await api.reindex(); refresh(); } },
      { name: "Graph view", run: () => dispatch({ type: "pane", pane: "graph" }) },
      ...state.notes.map((p) => ({ name: `Open ${p}`, run: () => onOpen(p) })),
    ],
    [state.notes, state.theme, dispatch, onOpen, refresh]
  );
  const filtered = useMemo(
    () => (q ? commands.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())) : commands.slice(0, 30)),
    [q, commands]
  );
  if (!state.paletteOpen) return null;
  return (
    <div className="palette-backdrop" onClick={() => dispatch({ type: "palette", open: false })}>
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <input autoFocus placeholder="Type a command or note name…" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") dispatch({ type: "palette", open: false });
            if (e.key === "Enter" && filtered[0]) { filtered[0].run(); dispatch({ type: "palette", open: false }); }
          }} />
        <div className="palette-list">
          {filtered.slice(0, 12).map((c, i) => (
            <div key={i} className="palette-item" onClick={() => { c.run(); dispatch({ type: "palette", open: false }); }}>
              {c.name}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------- preview ----------------

function Preview({ content, onOpen }: { content: string; onOpen: (p: string) => void }) {
  const html = useMemo(() => md.render(stripFrontmatter(content)), [content]);
  const fm = parseFrontmatter(content);
  return (
    <div className="preview" onClick={(e) => {
      const a = (e.target as HTMLElement).closest("a.wikilink") as HTMLElement | null;
      if (a) {
        e.preventDefault();
        onOpen(decodeURIComponent(a.dataset.note || "") + ".md");
      }
    }}>
      {fm && Object.keys(fm).length > 0 && (
        <div className="fm-card">
          {Object.entries(fm).map(([k, v]) => (
            <div key={k} className="fm-row"><span>{k}</span><span>{Array.isArray(v) ? v.join(", ") : String(v)}</span></div>
          ))}
        </div>
      )}
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

// ---------------- canvas ----------------

interface CanvasNode {
  id?: string;
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  file?: string;
  label?: string;
}

/** Minimal visual .canvas editor: nodes are positioned, draggable, editable,
 * and saved back to the exact Obsidian-compatible JSON source file. */
function CanvasEditor({ content, onChange, onOpen }: { content: string; onChange: (text: string) => void; onOpen: (p: string) => void }) {
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const canvas = useMemo(() => {
    try { return JSON.parse(content) as { nodes?: CanvasNode[]; edges?: { fromNode?: string; toNode?: string }[] }; }
    catch { return { nodes: [], edges: [] }; }
  }, [content]);
  const nodes = canvas.nodes ?? [];
  const write = (next: CanvasNode[]) => onChange(JSON.stringify({ ...canvas, nodes: next }, null, 2));
  const update = (id: string, patch: Partial<CanvasNode>) => write(nodes.map((n) => (n.id ?? "") === id ? { ...n, ...patch } : n));
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!drag.current) return;
      const n = nodes.find((x) => (x.id ?? "") === drag.current!.id);
      if (!n) return;
      update(drag.current.id, { x: Math.round(e.clientX - drag.current.dx), y: Math.round(e.clientY - drag.current.dy) });
    };
    const up = () => { drag.current = null; };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
  }, [nodes, content]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = new Map(nodes.map((n) => [n.id ?? "", n]));
  return (
    <div className="canvas-editor">
      <svg className="canvas-edges">
        {(canvas.edges ?? []).map((e, i) => {
          const a = byId.get(e.fromNode ?? ""), b = byId.get(e.toNode ?? "");
          if (!a || !b) return null;
          return <line key={i} x1={(a.x ?? 0) + (a.width ?? 180) / 2} y1={(a.y ?? 0) + (a.height ?? 80) / 2} x2={(b.x ?? 0) + (b.width ?? 180) / 2} y2={(b.y ?? 0) + (b.height ?? 80) / 2} />;
        })}
      </svg>
      {nodes.map((n, i) => {
        const id = n.id ?? `node-${i}`;
        return (
          <div key={id} className={`canvas-node ${n.type ?? "text"}`} style={{ left: n.x ?? 0, top: n.y ?? 0, width: n.width ?? 220, minHeight: n.height ?? 90 }}
            onMouseDown={(e) => {
              const el = e.currentTarget.getBoundingClientRect();
              drag.current = { id, dx: e.clientX - (n.x ?? 0), dy: e.clientY - (n.y ?? 0) };
              if ((e.target as HTMLElement).tagName !== "TEXTAREA") e.preventDefault();
              void el;
            }}>
            {n.type === "file" && n.file ? (
              <button className="canvas-file" onClick={() => onOpen(n.file!)}>{base(n.file)}</button>
            ) : (
              <textarea value={n.text ?? n.label ?? ""} onChange={(e) => update(id, n.text !== undefined ? { text: e.target.value } : { label: e.target.value })} />
            )}
          </div>
        );
      })}
      {!nodes.length && <div className="hint">Empty or invalid canvas JSON</div>}
    </div>
  );
}

// ---------------- main ----------------

function Main() {
  const { state, dispatch } = useStore();
  const [stats, setStats] = useState<Stats | null>(null);

  const refreshNotes = useCallback(() => {
    api.notes().then((r) => dispatch({ type: "notes", notes: r.notes }));
  }, [dispatch]);

  const open = useCallback(async (path: string) => {
    const p = /\.[A-Za-z0-9][A-Za-z0-9_-]*$/.test(path) ? path : `${path}.md`;
    try {
      const n = await api.note(p);
      dispatch({ type: "open", path: p, content: n.content });
    } catch {
      // create-on-open (Obsidian behavior for unresolved links)
      const title = base(p);
      await api.write(p, `# ${title}\n\n`);
      refreshNotes();
      const n = await api.note(p);
      dispatch({ type: "open", path: p, content: n.content });
    }
  }, [dispatch, refreshNotes]);

  const save = useCallback(async () => {
    if (!state.current || state.saved) return;
    await api.write(state.current, state.content);
    dispatch({ type: "saved" });
  }, [state.current, state.content, state.saved, dispatch]);

  // autosave (debounced 1.5s)
  const deb = useDebounce(state.content, 1500);
  useEffect(() => { if (!state.saved) void save(); }, [deb]); // eslint-disable-line

  useEffect(() => {
    refreshNotes();
    api.stats().then(setStats);
    const t = setInterval(() => api.stats().then(setStats).catch(() => {}), 10_000);
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "k") { e.preventDefault(); dispatch({ type: "palette", open: true }); }
      if (mod && e.key === "p" && e.shiftKey === false && (e.target as HTMLElement).tagName !== "INPUT") { /* Cmd-P quick switch = palette too */ }
      if (e.key === "Escape") dispatch({ type: "palette", open: false });
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const icon = (p: typeof state.pane, ch: string, title: string) => (
    <button key={p} className={`abar ${state.pane === p ? "on" : ""}`} title={title}
      onClick={() => dispatch({ type: "pane", pane: p })}>{ch}</button>
  );

  return (
    <div className={`app ${state.theme}`}>
      <div className="activity">
        {icon("files", "📄", "Files")}
        {icon("search", "🔎", "Search")}
        {icon("tags", "#", "Tags")}
        {icon("graph", "◉", "Graph")}
        {icon("ai", "✦", "Ask / AI")}
        {icon("memory", "◆", "Memory")}
        <div className="spacer" />
        <button className="abar" title="Toggle theme" onClick={() => dispatch({ type: "theme", theme: state.theme === "dark" ? "light" : "dark" })}>
          {state.theme === "dark" ? "☀" : "☾"}
        </button>
        <button className="abar" title="Command palette (⌘K)" onClick={() => dispatch({ type: "palette", open: true })}>⌘</button>
      </div>

      <div className="sidebar">
        {state.pane === "search" && <SearchPanel onOpen={open} />}
        {state.pane === "tags" && <TagsPanel onTag={(t) => { dispatch({ type: "pane", pane: "search" }); }} />}
        {state.pane === "ai" && <AIPanel onOpen={open} />}
        {state.pane === "memory" && <MemoryPanel onOpen={open} />}
        {(state.pane === "files" || state.pane === "graph") && <FileTree onOpen={open} refresh={refreshNotes} />}
      </div>

      {state.pane === "graph" ? (
        <div className="main"><GraphView onOpen={open} /></div>
      ) : (
      <div className="main">
        {state.current ? (
          <>
            <div className="tabbar">
              <span className="tab-title">{base(state.current)}{!state.saved ? " ●" : ""}</span>
              <div className="spacer" />
              <button onClick={() => dispatch({ type: "togglePreview" })}>{state.preview ? "Hide preview" : "Preview"}</button>
              <button onClick={save}>Save ⌘S</button>
            </div>
            {state.current.endsWith(".canvas") ? (
              <CanvasEditor content={state.content} onChange={(t) => dispatch({ type: "edit", content: t })} onOpen={open} />
            ) : (
            <div className="editor-wrap">
              <div className="editor-col" style={{ width: state.preview ? "50%" : "100%" }}>
                <Editor initial={state.content} notes={state.notes} dark={state.theme === "dark"}
                  onChange={(t) => dispatch({ type: "edit", content: t })} onSave={save} onOpenNote={open} />
              </div>
              {state.preview && <div className="editor-col"><Preview content={state.content} onOpen={open} /></div>}
            </div>
            )}
          </>
        ) : (
          <div className="welcome">
            <h1>Engram</h1>
            <p>Local-first knowledge base + agent memory.</p>
            <p className="muted">⌘K command palette · open or create a note from the sidebar</p>
          </div>
        )}
      </div>
      )}

      <div className="rightbar">
        <div className="rtabs">
          {(["backlinks", "outline", "memory", "properties"] as const).map((p) => (
            <button key={p} className={state.rightPane === p ? "on" : ""}
              onClick={() => dispatch({ type: "right", pane: p })}>{p[0].toUpperCase() + p.slice(1)}</button>
          ))}
        </div>
        {state.rightPane === "backlinks" && <BacklinksPanel onOpen={open} />}
        {state.rightPane === "outline" && <OutlinePanel />}
        {state.rightPane === "memory" && <MemoryPanel onOpen={open} />}
        {state.rightPane === "properties" && <PropertiesPanel />}
      </div>

      <div className="statusbar">
        <span>{state.current ?? "no note"}</span>
        <span className="spacer" />
        {stats && <span>{stats.files} notes · {stats.chunks} chunks · {stats.embedded} embedded · {stats.links} links</span>}
      </div>

      <Palette onOpen={open} refresh={refreshNotes} />
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Main />
    </StoreProvider>
  );
}
