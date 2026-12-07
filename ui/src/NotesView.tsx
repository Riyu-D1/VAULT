import { useMemo, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { CalendarDays, FilePlus2, FileText, Link2, ListTree, PanelRight, Save, Search, Sparkles } from "lucide-react";
import type { MemoryFact, Outline, Related } from "./types";
import { Badge, Button, EmptyState, Panel } from "./components";
import { Editor } from "./cm";
import { createRenderer, parseFrontmatter, stripFrontmatter } from "./md";
import { baseName, folderOf } from "./utils";

const md = createRenderer();

function FileTree({ notes, current, onOpen, onNew, onDaily }: { notes: string[]; current: string | null; onOpen: (p: string) => void; onNew: () => void; onDaily: () => void }) {
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  interface Node { name: string; path?: string; children: Record<string, Node> }
  const tree = useMemo(() => {
    const root: Record<string, Node> = {};
    const q = filter.trim().toLowerCase();
    for (const p of notes) {
      if (q && !p.toLowerCase().includes(q)) continue;
      const parts = p.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        node = (node[parts[i]] ??= { name: parts[i], children: {} }).children;
      }
      node[parts[parts.length - 1]] = { name: parts[parts.length - 1], path: p, children: {} };
    }
    return root;
  }, [notes, filter]);

  const render = (n: Record<string, Node>, depth = 0, prefix = ""): ReactNode =>
    Object.values(n)
      .sort((a, b) => Number(Boolean(a.path)) - Number(Boolean(b.path)) || a.name.localeCompare(b.name))
      .map((node) => {
        const key = `${prefix}/${node.name}`;
        if (node.path) {
          return (
            <button key={node.path} className={`file-row ${current === node.path ? "active" : ""}`} style={{ paddingLeft: 10 + depth * 14 }} onClick={() => onOpen(node.path!)} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, path: node.path! }); }}>
              <FileText size={13} />
              <span>{baseName(node.path)}</span>
            </button>
          );
        }
        const closed = collapsed.has(key);
        return (
          <div key={key}>
            <button className="folder-row" style={{ paddingLeft: 10 + depth * 14 }} onClick={() => setCollapsed((c) => {
              const next = new Set(c);
              if (next.has(key)) next.delete(key); else next.add(key);
              return next;
            })}>
              <span className="folder-caret">{closed ? "▸" : "▾"}</span><span>{node.name}</span>
            </button>
            {!closed && render(node.children, depth + 1, key)}
          </div>
        );
      });

  return (
    <div className="navigator" data-testid="file-navigator">
      <div className="navigator-search">
        <Search size={14} />
        <input placeholder="Filter notes…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="navigator-actions">
        <Button variant="subtle" size="sm" onClick={onNew}><FilePlus2 size={14} /> New</Button>
        <Button variant="subtle" size="sm" onClick={onDaily}><CalendarDays size={14} /> Daily</Button>
      </div>
      <div className="tree-scroll">{render(tree)}</div>
      {menu && (
        <div className="context-menu-backdrop" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }}>
          <div className="context-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
            <button onClick={() => { onOpen(menu.path); setMenu(null); }}>Open</button>
            <button onClick={() => { void navigator.clipboard?.writeText(menu.path); setMenu(null); }}>Copy Path</button>
            <div className="context-menu-separator" />
            <button onClick={() => { onNew(); setMenu(null); }}>New Note</button>
            <button onClick={() => { onDaily(); setMenu(null); }}>Open Today’s Daily Note</button>
          </div>
        </div>
      )}
    </div>
  );
}

function MarkdownPreview({ content, onOpen }: { content: string; onOpen: (path: string) => void }) {
  const html = useMemo(() => md.render(stripFrontmatter(content)), [content]);
  const fm = useMemo(() => parseFrontmatter(content), [content]);
  return (
    <div
      className="preview premium-preview"
      onClick={(e) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>("[data-note]");
        if (!target) return;
        e.preventDefault();
        const raw = decodeURIComponent(target.dataset.note ?? "");
        if (raw) onOpen(raw.endsWith(".md") ? raw : `${raw}.md`);
      }}
    >
      {fm && (
        <div className="fm-card">
          {Object.entries(fm).slice(0, 8).map(([k, v]) => (
            <div className="fm-row" key={k}><span>{k}</span><span>{Array.isArray(v) ? v.join(", ") : String(v)}</span></div>
          ))}
        </div>
      )}
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

function Inspector({
  current,
  content,
  outline,
  related,
  facts,
  onOpen,
}: {
  current: string;
  content: string;
  outline: Outline | null;
  related: Related | null;
  facts: MemoryFact[];
  onOpen: (path: string) => void;
}) {
  const [tab, setTab] = useState<"backlinks" | "outline" | "properties" | "memory">("backlinks");
  const fm = parseFrontmatter(content);
  const localFacts = facts.filter((f) => f.path === current || content.toLowerCase().includes(f.subject.toLowerCase())).slice(0, 8);
  return (
    <aside className="inspector" data-testid="note-inspector">
      <div className="inspector-tabs">
        {([
          ["backlinks", Link2],
          ["outline", ListTree],
          ["properties", PanelRight],
          ["memory", Sparkles],
        ] as const).map(([id, Icon]) => (
          <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)} title={id}><Icon size={16} /><span>{id}</span></button>
        ))}
      </div>
      {tab === "backlinks" && (
        <div className="inspector-scroll">
          <h4>Backlinks</h4>
          {(related?.backlinks ?? []).length === 0 && <p className="muted-copy">No backlinks yet. Link this note with [[{baseName(current)}]].</p>}
          {(related?.backlinks ?? []).map((p) => <button key={p} className="link-row" onClick={() => onOpen(p)}><Link2 size={13} />{p}</button>)}
          <h4>Outlinks</h4>
          {(related?.outlinks ?? outline?.links ?? []).map((p) => {
            const path = p.endsWith(".md") ? p : `${p}.md`;
            return <button key={p} className="link-row" onClick={() => onOpen(path)}><Link2 size={13} />{p}</button>;
          })}
          {(related?.similar ?? []).length > 0 && <><h4>Semantically near</h4>
            {related!.similar.slice(0, 6).map((s) => <button key={s.path} className="link-row" onClick={() => onOpen(s.path)}><Sparkles size={13} />{s.path}<em>{Math.round(s.score * 100)}%</em></button>)}
          </>}
        </div>
      )}
      {tab === "outline" && (
        <div className="inspector-scroll">
          <h4>Outline</h4>
          {(outline?.headings ?? []).map((h) => <div className="outline-row" key={h.path}><span>{h.path}</span><em>{h.lines}</em></div>)}
          {!outline?.headings?.length && <p className="muted-copy">No headings in this note.</p>}
        </div>
      )}
      {tab === "properties" && (
        <div className="inspector-scroll">
          <h4>Properties</h4>
          {fm ? Object.entries(fm).map(([k, v]) => <div className="property-row" key={k}><span>{k}</span><b>{Array.isArray(v) ? v.join(", ") : String(v)}</b></div>) : <p className="muted-copy">No frontmatter properties.</p>}
          <h4>File</h4>
          <div className="property-row"><span>folder</span><b>{folderOf(current)}</b></div>
          <div className="property-row"><span>words</span><b>{content.split(/\s+/).filter(Boolean).length}</b></div>
        </div>
      )}
      {tab === "memory" && (
        <div className="inspector-scroll">
          <h4>Memory evidence</h4>
          {localFacts.map((f) => (
            <div className={`memory-evidence ${f.status}`} key={f.id}>
              <b>{f.predicate.replace(/_/g, " ")} {f.object}</b>
              <p>{f.text}</p>
              <span>{f.date} · {Math.round(f.confidence * 100)}%</span>
            </div>
          ))}
          {!localFacts.length && <p className="muted-copy">No typed facts extracted for this note yet.</p>}
        </div>
      )}
    </aside>
  );
}

export function NotesView({
  notes,
  current,
  content,
  saved,
  outline,
  related,
  facts,
  dark,
  onOpen,
  onEdit,
  onSave,
  onNew,
  onDaily,
}: {
  notes: string[];
  current: string | null;
  content: string;
  saved: boolean;
  outline: Outline | null;
  related: Related | null;
  facts: MemoryFact[];
  dark: boolean;
  onOpen: (path: string) => void;
  onEdit: (content: string) => void;
  onSave: () => void;
  onNew: () => void;
  onDaily: () => void;
}) {
  const [preview, setPreview] = useState(true);
  return (
    <div className="notes-screen screen" data-testid="notes-screen">
      <FileTree notes={notes} current={current} onOpen={onOpen} onNew={onNew} onDaily={onDaily} />
      <div className="editor-workspace">
        {current ? (
          <>
            <div className="editor-topbar glass-header">
              <div className="title-stack">
                <div className="eyebrow"><FileText size={13} /> {folderOf(current)}</div>
                <h1>{baseName(current)}</h1>
                <p>{current}</p>
              </div>
              <div className="header-actions">
                <Badge tone={saved ? "green" : "amber"}>{saved ? "saved" : "editing"}</Badge>
                <Button variant="subtle" size="sm" onClick={() => setPreview(!preview)}>{preview ? "Hide" : "Show"} preview</Button>
                <Button variant="primary" size="sm" onClick={onSave}><Save size={14} /> Save</Button>
              </div>
            </div>
            <div className={`editor-split ${preview ? "with-preview" : ""}`}>
              <motion.div layout className="editor-pane">
                <Editor initial={content} notes={notes} dark={dark} onChange={onEdit} onSave={onSave} onOpenNote={onOpen} />
              </motion.div>
              {preview && <motion.div layout className="preview-pane"><MarkdownPreview content={content} onOpen={onOpen} /></motion.div>}
            </div>
          </>
        ) : (
          <EmptyState
            icon={<FileText size={32} />}
            title="Choose a memory"
            detail="Open a note from the navigator, press ⌘K, or create a new memory."
            action={<Button variant="primary" onClick={onNew}><FilePlus2 size={15} /> New note</Button>}
          />
        )}
      </div>
      {current ? (
        <Inspector current={current} content={content} outline={outline} related={related} facts={facts} onOpen={onOpen} />
      ) : (
        <Panel className="inspector-placeholder">{null}</Panel>
      )}
    </div>
  );
}
