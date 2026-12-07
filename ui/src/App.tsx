import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import {
  Brain,
  Clock3,
  Command,
  Database,
  FileText,
  Import,
  Moon,
  Network,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { api, apiBase, setApiBase } from "./api";
import { desktop, isTauri } from "./desktop";
import {
  demoContents,
  demoFacts,
  demoGraph,
  demoHits,
  demoMemoryStats,
  demoNotes,
  demoRecall,
  demoStats,
  demoTimeline,
} from "./demo";
import type {
  DesktopState,
  GraphData,
  MemoryFact,
  MemoryStats,
  Outline,
  RecallResult,
  Related,
  Stats,
  Theme,
  TimelineItem,
  View,
} from "./types";
import { NotesView } from "./NotesView";
import { GraphView } from "./GraphView";
import { TimelineView } from "./TimelineView";
import { MemoryInspector } from "./MemoryInspector";
import { ImportView } from "./ImportView";
import { SettingsView } from "./SettingsView";
import { CommandPalette } from "./CommandPalette";
import { Badge, Button, ProgressBar } from "./components";
import { baseName } from "./utils";

const navItems: { id: View; label: string; icon: ReactNode; key: string }[] = [
  { id: "notes", label: "Notes", icon: <FileText size={19} />, key: "1" },
  { id: "graph", label: "Graph", icon: <Network size={19} />, key: "2" },
  { id: "timeline", label: "Timeline", icon: <Clock3 size={19} />, key: "3" },
  { id: "inspector", label: "Inspector", icon: <Brain size={19} />, key: "4" },
  { id: "import", label: "Import", icon: <Import size={19} />, key: "5" },
];

function outlineFromMarkdown(path: string, content: string): Outline {
  const headings: { path: string; lines: string }[] = [];
  const lines = content.split("\n");
  const stack: string[] = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!m) return;
    const level = m[1].length;
    stack.length = Math.max(0, level - 1);
    stack[level - 1] = m[2].trim();
    headings.push({ path: stack.slice(0, level).join(" > "), lines: `${i + 1}-${i + 1}` });
  });
  const links = [...content.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)].map((m) => m[1].trim());
  const fmTags = content.match(/^tags:\s*\[([^\]]+)\]/m)?.[1].split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  const inlineTags = [...content.matchAll(/(?:^|\s)#([A-Za-z0-9_/-]{2,64})/g)].map((m) => m[1]);
  const date = content.match(/^date:\s*([0-9-]{10})/m)?.[1];
  return {
    title: baseName(path),
    headings,
    links: [...new Set(links)],
    tags: [...new Set([...fmTags, ...inlineTags])],
    dates: date ? [date] : [],
  };
}

function relatedFromGraph(path: string, graph: GraphData): Related {
  const stem = path.replace(/\.md$/i, "");
  return {
    backlinks: graph.edges.filter((e) => e.to === path || e.to === stem).map((e) => e.from).filter((v, i, a) => a.indexOf(v) === i),
    outlinks: graph.edges.filter((e) => e.from === path).map((e) => e.to).filter((v, i, a) => a.indexOf(v) === i),
    similar: [],
  };
}

function Welcome({ onChoose, loading }: { onChoose: () => void; loading: boolean }) {
  return (
    <div className="welcome-screen" data-testid="welcome-screen">
      <div className="welcome-orb one" /><div className="welcome-orb two" />
      <motion.div className="welcome-card" initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}>
        <div className="brand-mark"><Database size={27} strokeWidth={1.6} /></div>
        <div className="eyebrow">local-first agent memory</div>
        <h1>VAULT</h1>
        <p className="welcome-copy">A polished desktop memory layer for humans and agents: Markdown you own, hybrid recall you can inspect, and a graph that explains itself.</p>
        <div className="welcome-features">
          <div><Network size={16} /><b>WebGL graph</b><span>clusters · time · focus</span></div>
          <div><Command size={16} /><b>⌘K recall</b><span>hybrid search with receipts</span></div>
          <div><Sparkles size={16} /><b>Memory inspector</b><span>why anything was recalled</span></div>
        </div>
        <Button variant="primary" size="lg" onClick={onChoose} disabled={loading}><Plus size={17} /> Choose memory folder</Button>
        <p className="welcome-note">No account. No telemetry. Markdown files remain the source of truth.</p>
      </motion.div>
    </div>
  );
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const forceDemo = params.get("demo") === "1" || params.get("screenshots") === "1";
  const forceWelcome = params.get("welcome") === "1";
  const forcedTheme = params.get("theme");
  const [systemTheme, setSystemTheme] = useState<Theme>(() => window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark");
  const theme: Theme = forcedTheme === "light" || forcedTheme === "dark" ? forcedTheme : systemTheme;
  const [view, setView] = useState<View>((params.get("view") as View) || "notes");
  const [notes, setNotes] = useState<string[]>(forceDemo ? demoNotes : []);
  const [graph, setGraph] = useState<GraphData>(forceDemo ? demoGraph : { nodes: [], edges: [] });
  const [stats, setStats] = useState<Stats | null>(forceDemo ? demoStats : null);
  const [facts, setFacts] = useState<MemoryFact[]>(forceDemo ? demoFacts : []);
  const [memoryStats, setMemoryStats] = useState<MemoryStats | null>(forceDemo ? demoMemoryStats : null);
  const [current, setCurrent] = useState<string | null>(forceDemo ? "Projects/Apollo.md" : null);
  const [content, setContent] = useState(forceDemo ? demoContents["Projects/Apollo.md"] : "");
  const [saved, setSaved] = useState(true);
  const [outline, setOutline] = useState<Outline | null>(forceDemo ? outlineFromMarkdown("Projects/Apollo.md", demoContents["Projects/Apollo.md"]) : null);
  const [related, setRelated] = useState<Related | null>(forceDemo ? relatedFromGraph("Projects/Apollo.md", demoGraph) : null);
  const [paletteOpen, setPaletteOpen] = useState(params.get("palette") === "1");
  const [demoMode, setDemoMode] = useState(forceDemo);
  const [desktopState, setDesktopState] = useState<DesktopState | null>(null);
  const [booting, setBooting] = useState(true);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [pulses, setPulses] = useState<Record<string, { at: number; type: string }>>({});
  const loadedEngineRef = useRef<string | null>(null);
  const saveTimer = useRef<number | null>(null);

  const dark = theme === "dark";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const applyDemo = useCallback(() => {
    setDemoMode(true);
    setNotes(demoNotes);
    setGraph(demoGraph);
    setStats(demoStats);
    setFacts(demoFacts);
    setMemoryStats(demoMemoryStats);
    if (!current) {
      setCurrent("Projects/Apollo.md");
      setContent(demoContents["Projects/Apollo.md"]);
      setOutline(outlineFromMarkdown("Projects/Apollo.md", demoContents["Projects/Apollo.md"]));
      setRelated(relatedFromGraph("Projects/Apollo.md", demoGraph));
    }
  }, [current]);

  const refreshData = useCallback(async () => {
    if (forceDemo) {
      applyDemo();
      return;
    }
    try {
      const [n, g, s, ms, mf] = await Promise.all([
        api.notes(),
        api.graph(),
        api.stats(),
        api.memoryStats().catch(() => null),
        api.memoryFacts(undefined, undefined, 180).catch(() => []),
      ]);
      setDemoMode(false);
      setNotes(n.notes);
      setGraph(g);
      setStats(s);
      if (ms) setMemoryStats(ms);
      setFacts(mf);
    } catch (error) {
      if (!isTauri()) applyDemo();
      else setEngineError(error instanceof Error ? error.message : String(error));
    }
  }, [applyDemo, forceDemo]);

  const refreshDesktop = useCallback(async () => {
    if (!isTauri()) {
      await refreshData();
      return;
    }
    try {
      const s = await desktop.state();
      setDesktopState(s);
      if (s.engine.baseUrl) setApiBase(s.engine.baseUrl);
      await refreshData();
    } catch (e) {
      setEngineError(e instanceof Error ? e.message : String(e));
    }
  }, [refreshData]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (forceDemo || !isTauri()) {
        await refreshData();
        if (!cancelled) setBooting(false);
        return;
      }
      try {
        const s = await desktop.state();
        if (cancelled) return;
        setDesktopState(s);
        if (s.config.vaultPath) {
          const engine = s.engine.running ? s.engine : await desktop.startEngine(s.config.vaultPath);
          if (engine.baseUrl) setApiBase(engine.baseUrl);
          setDesktopState((old) => old ? { ...old, engine } : old);
        }
      } catch (e) {
        if (!cancelled) setEngineError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) {
          await refreshData();
          setBooting(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [forceDemo, refreshData]);

  useEffect(() => {
    if (!isTauri() || forceDemo) return;
    const id = window.setInterval(async () => {
      try {
        const engine = await desktop.engineStatus();
        setDesktopState((old) => old ? { ...old, engine } : old);
        if (engine.ready && engine.baseUrl && loadedEngineRef.current !== engine.baseUrl) {
          loadedEngineRef.current = engine.baseUrl;
          setApiBase(engine.baseUrl);
          void refreshData();
        }
      } catch {
        // transient while the shell is starting
      }
    }, 1200);
    return () => window.clearInterval(id);
  }, [forceDemo, refreshData]);


  useEffect(() => {
    if (forceDemo) {
      const demoPaths = ["Projects/Apollo.md", "People/Alice Chen.md", "Daily/2026-04-11.md"];
      let i = 0;
      const id = window.setInterval(() => {
        const path = demoPaths[i++ % demoPaths.length];
        setPulses((old) => ({ ...old, [path]: { at: Date.now(), type: i % 2 ? "read" : "write" } }));
      }, 3600);
      return () => window.clearInterval(id);
    }
    const source = new EventSource(`${apiBase()}/api/events`);
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as { type?: string; path?: string };
        if ((event.type === "read" || event.type === "write" || event.type === "remember") && event.path) {
          setPulses((old) => ({ ...old, [event.path as string]: { at: Date.now(), type: event.type as string } }));
        }
      } catch { /* ignore malformed local events */ }
    };
    return () => source.close();
  }, [forceDemo]);

  const openNote = useCallback(async (path: string) => {
    const normalized = path.endsWith(".md") ? path : `${path}.md`;
    if (demoMode || forceDemo) {
      const text = demoContents[normalized] ?? `---\ncreated: ${new Date().toISOString().slice(0, 10)}\n---\n\n# ${baseName(normalized)}\n\n`;
      demoContents[normalized] = text;
      setCurrent(normalized);
      setContent(text);
      setSaved(true);
      setOutline(outlineFromMarkdown(normalized, text));
      setRelated(relatedFromGraph(normalized, graph));
      if (!notes.includes(normalized)) setNotes((n) => [...n, normalized].sort());
      setView("notes");
      return;
    }
    try {
      const [note, out, rel] = await Promise.all([
        api.note(normalized),
        api.outline(normalized).catch(() => null),
        api.related(normalized).catch(() => null),
      ]);
      setCurrent(note.path);
      setContent(note.content);
      setSaved(true);
      setOutline(out);
      setRelated(rel);
      setView("notes");
    } catch (e) {
      setEngineError(e instanceof Error ? e.message : String(e));
    }
  }, [demoMode, forceDemo, graph, notes]);

  const saveNote = useCallback(async () => {
    if (!current || saved) return;
    if (demoMode || forceDemo) {
      demoContents[current] = content;
      setSaved(true);
      setOutline(outlineFromMarkdown(current, content));
      return;
    }
    try {
      await api.write(current, content);
      setSaved(true);
      setOutline(outlineFromMarkdown(current, content));
      void refreshData();
    } catch (e) {
      setEngineError(e instanceof Error ? e.message : String(e));
    }
  }, [current, content, saved, demoMode, forceDemo, refreshData]);

  useEffect(() => {
    if (!current || saved) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void saveNote(); }, 1200);
    return () => { if (saveTimer.current) window.clearTimeout(saveTimer.current); };
  }, [content, current, saved, saveNote]);

  const editContent = useCallback((text: string) => {
    setContent(text);
    setSaved(false);
    if (current) setOutline(outlineFromMarkdown(current, text));
  }, [current]);

  const newNote = useCallback(async () => {
    const name = window.prompt("Note name (folder/optional, no .md):", "Inbox/New memory");
    if (!name?.trim()) return;
    const path = `${name.trim().replace(/\.md$/i, "")}.md`;
    const text = `---\ncreated: ${new Date().toISOString().slice(0, 10)}\n---\n\n# ${baseName(path)}\n\n`;
    if (!(demoMode || forceDemo)) {
      try { await api.write(path, text); await refreshData(); } catch { /* open locally even if engine is catching up */ }
    } else {
      demoContents[path] = text;
    }
    if (!notes.includes(path)) setNotes((n) => [...n, path].sort());
    setCurrent(path);
    setContent(text);
    setSaved(true);
    setOutline(outlineFromMarkdown(path, text));
    setView("notes");
  }, [demoMode, forceDemo, notes, refreshData]);

  const openDaily = useCallback(async () => {
    if (demoMode || forceDemo) {
      const today = new Date().toISOString().slice(0, 10);
      const path = `Daily/${today}.md`;
      demoContents[path] ??= `---\ndate: ${today}\ntags: [daily]\n---\n\n# ${today}\n\n## Memory\n\n`;
      if (!notes.includes(path)) setNotes((n) => [...n, path].sort());
      await openNote(path);
      return;
    }
    try {
      const d = await api.daily();
      await refreshData();
      await openNote(d.path);
    } catch (e) {
      setEngineError(e instanceof Error ? e.message : String(e));
    }
  }, [demoMode, forceDemo, notes, openNote, refreshData]);

  const searchMemory = useCallback(async (q: string) => {
    if (demoMode || forceDemo) {
      const lower = q.toLowerCase();
      return demoHits.filter((h) => `${h.path} ${h.heading} ${h.snippet}`.toLowerCase().includes(lower) || lower.includes("alice") || lower.includes("thermal"));
    }
    return api.search(q, 1200);
  }, [demoMode, forceDemo]);

  const recallMemory = useCallback(async (question: string): Promise<RecallResult> => {
    if (demoMode || forceDemo) return { ...demoRecall, hits: await searchMemory(question) };
    return api.recall(question, 2400);
  }, [demoMode, forceDemo, searchMemory]);

  const rememberMemory = useCallback(async (text: string) => {
    if (demoMode || forceDemo) {
      const next: MemoryFact = {
        id: Math.max(0, ...facts.map((f) => f.id)) + 1,
        path: `Daily/${new Date().toISOString().slice(0, 10)}.md`,
        text,
        date: new Date().toISOString().slice(0, 10),
        subject: "You",
        predicate: "remembered",
        object: text.slice(0, 48),
        status: "active",
        confidence: 0.7,
        importance: 0.5,
        source: "note",
      };
      setFacts((f) => [next, ...f]);
      return;
    }
    await api.remember(text);
    await refreshData();
  }, [demoMode, facts, forceDemo, refreshData]);

  const loadTimeline = useCallback(async (entity: string): Promise<TimelineItem[]> => {
    if (demoMode || forceDemo) {
      const lower = entity.toLowerCase();
      return demoTimeline.filter((i) => !entity || `${i.text} ${i.path}`.toLowerCase().includes(lower));
    }
    return api.timeline(entity);
  }, [demoMode, forceDemo]);

  const runCommand = useCallback((id: string) => {
    if (id.startsWith("go-")) {
      const target = id.replace("go-", "") as View;
      setView(target === "settings" ? "settings" : target);
      return;
    }
    if (id === "new-note") void newNote();
    else if (id === "daily") void openDaily();
    else if (id === "toggle-theme") setView("settings");
    else if (id === "reindex" && !(demoMode || forceDemo)) void api.reindex().then(refreshData).catch(() => undefined);
  }, [demoMode, forceDemo, newNote, openDaily, refreshData]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => setSystemTheme(media.matches ? "light" : "dark");
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (mod && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (mod && /^[1-6]$/.test(e.key)) {
        e.preventDefault();
        const target = e.key === "6" ? "settings" : navItems[Number(e.key) - 1]?.id;
        if (target) setView(target);
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);


  const chooseInitialFolder = useCallback(async () => {
    if (!isTauri()) {
      setView("settings");
      return;
    }
    try {
      const { pickFolder } = await import("./desktop");
      const picked = await pickFolder("Choose VAULT memory folder");
      if (!picked) return;
      await desktop.setVaultPath(picked);
      const engine = await desktop.startEngine(picked);
      if (engine.baseUrl) setApiBase(engine.baseUrl);
      await refreshDesktop();
    } catch (e) {
      setEngineError(e instanceof Error ? e.message : String(e));
      setView("settings");
    }
  }, [refreshDesktop]);

  const showWelcome = forceWelcome || (!forceDemo && isTauri() && desktopState !== null && !desktopState.config.vaultPath);
  const indexingProgress = useMemo(() => {
    if (!stats) return 0.3;
    return Math.min(1, (stats.embedded || stats.chunks || 1) / Math.max(1, stats.chunks || 1));
  }, [stats]);

  if (showWelcome) {
    return <Welcome loading={booting} onChoose={() => void chooseInitialFolder()} />;
  }

  return (
    <div className={`app-shell ${theme} ${isTauri() ? "native" : ""}`} data-testid="app-shell">
      <div className="aurora-bg" />
      <aside className="activity-rail">
        <div className="rail-logo" title="VAULT"><Database size={23} /></div>
        <button className="rail-command" title="Command palette (⌘K)" onClick={() => setPaletteOpen(true)}><Command size={18} /><kbd>⌘K</kbd></button>
        <nav>
          {navItems.map((item) => (
            <button key={item.id} className={`rail-item ${view === item.id ? "active" : ""}`} title={`${item.label} (⌘${item.key})`} onClick={() => setView(item.id)}>
              {item.icon}<span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="rail-bottom">
          <button className={`rail-item ${view === "settings" ? "active" : ""}`} title="Settings (⌘6)" onClick={() => setView("settings")}><Settings size={18} /><span>Settings</span></button>
        </div>
      </aside>

      <main className="app-main">
        <motion.div key={view} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.18 }} className="view-motion">
          {view === "notes" && (
            <NotesView
              notes={notes}
              current={current}
              content={content}
              saved={saved}
              outline={outline}
              related={related}
              facts={facts}
              dark={dark}
              onOpen={(p) => void openNote(p)}
              onEdit={editContent}
              onSave={() => void saveNote()}
              onNew={() => void newNote()}
              onDaily={() => void openDaily()}
            />
          )}
          {view === "graph" && <GraphView graph={graph} dark={dark} current={current} pulses={pulses} onOpen={(p) => void openNote(p)} />}
          {view === "timeline" && <TimelineView facts={facts} loadTimeline={loadTimeline} onOpen={(p) => void openNote(p)} />}
          {view === "inspector" && <MemoryInspector facts={facts} stats={memoryStats} recall={recallMemory} remember={rememberMemory} onOpen={(p) => void openNote(p)} />}
          {view === "import" && <ImportView defaultTarget={desktopState?.config.vaultPath} onImported={() => void refreshDesktop()} />}
          {view === "settings" && <SettingsView state={desktopState} refresh={refreshDesktop} />}
        </motion.div>
      </main>

      <footer className="status-bar">
        <div className="status-left">
          <Badge tone={demoMode ? "amber" : "green"}>{demoMode ? "demo data" : "engine"}</Badge>
          <span>{stats?.files ?? notes.length} notes</span>
          <span>{stats?.links ?? graph.edges.length} links</span>
          <span>{facts.length} facts</span>
          {engineError && <span className="status-error">{engineError}</span>}
        </div>
        <div className="status-right">
          <span><Search size={12} /> hybrid recall</span>
          <ProgressBar value={indexingProgress} />
          <span>{Math.round(indexingProgress * 100)}% indexed</span>
        </div>
      </footer>

      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} notes={notes} onOpen={(p) => void openNote(p)} onSearch={searchMemory} onCommand={runCommand} />
    </div>
  );
}
