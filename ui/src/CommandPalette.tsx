import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Command } from "cmdk";
import { CalendarDays, Clock3, FilePlus2, Import, Moon, Network, RefreshCw, Search, Settings, Sun, Zap } from "lucide-react";
import type { SearchHit, View } from "./types";
import { Badge } from "./components";
import { baseName } from "./utils";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function CommandPalette({
  open,
  setOpen,
  notes,
  onOpen,
  onSearch,
  onCommand,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  notes: string[];
  onOpen: (path: string) => void;
  onSearch: (query: string) => Promise<SearchHit[]>;
  onCommand: (command: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const debounced = useDebounced(query, 180);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHits([]);
      return;
    }
  }, [open]);

  useEffect(() => {
    const q = debounced.trim();
    if (!open || q.length < 2) {
      setHits([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    onSearch(q)
      .then((r) => { if (!cancelled) setHits(r.slice(0, 7)); })
      .catch(() => { if (!cancelled) setHits([]); })
      .finally(() => { if (!cancelled) setSearching(false); });
    return () => { cancelled = true; };
  }, [debounced, open, onSearch]);

  const noteMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => !q || n.toLowerCase().includes(q) || baseName(n).toLowerCase().includes(q))
      .slice(0, 8);
  }, [notes, query]);

  const commands: { id: string; label: string; hint: string; icon: ReactNode }[] = [
    { id: "new-note", label: "New note", hint: "create", icon: <FilePlus2 size={16} /> },
    { id: "daily", label: "Open today's daily note", hint: "journal", icon: <CalendarDays size={16} /> },
    { id: "go-graph", label: "Go to memory graph", hint: "view", icon: <Network size={16} /> },
    { id: "go-timeline", label: "Go to timeline", hint: "view", icon: <Clock3 size={16} /> },
    { id: "go-inspector", label: "Open memory inspector", hint: "explain", icon: <Zap size={16} /> },
    { id: "go-import", label: "Import an Obsidian vault", hint: "import", icon: <Import size={16} /> },
    { id: "go-settings", label: "Storage, backup, and engine settings", hint: "settings", icon: <Settings size={16} /> },
    { id: "toggle-theme", label: "Toggle dark / light theme", hint: "theme", icon: <Moon size={16} /> },
    { id: "reindex", label: "Reindex vault", hint: "engine", icon: <RefreshCw size={16} /> },
  ];
  const filteredCommands = commands.filter((c) => `${c.label} ${c.hint}`.toLowerCase().includes(query.toLowerCase()));

  if (!open) return null;

  const selectCommand = (id: string) => {
    setOpen(false);
    onCommand(id);
  };

  return (
    <div className="palette-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="command-frame" data-testid="command-palette" onMouseDown={(e) => e.stopPropagation()}>
        <Command label="VAULT command palette" shouldFilter={false}>
          <div className="command-input-row">
            <Search size={17} />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Search memory, open notes, or run a command…"
            />
            <kbd>esc</kbd>
          </div>
          <Command.List className="command-list">
            <Command.Empty>
              <div className="command-empty">No memory found. Try a different phrase.</div>
            </Command.Empty>
            {filteredCommands.length > 0 && (
              <Command.Group heading="Commands">
                {filteredCommands.slice(0, 5).map((c) => (
                  <Command.Item key={c.id} value={`cmd-${c.id}`} onSelect={() => selectCommand(c.id)} className="command-item">
                    <span className="command-icon">{c.icon}</span>
                    <span className="command-label">{c.label}</span>
                    <span className="command-hint">{c.hint}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {noteMatches.length > 0 && (
              <Command.Group heading="Notes">
                {noteMatches.map((n) => (
                  <Command.Item key={n} value={`note-${n}`} onSelect={() => { setOpen(false); onOpen(n); }} className="command-item">
                    <span className="command-icon"><FilePlus2 size={15} /></span>
                    <span className="command-label">{baseName(n)}</span>
                    <span className="command-hint">{n}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {(hits.length > 0 || searching) && (
              <Command.Group heading={searching ? "Searching memory…" : "Hybrid memory"}>
                {hits.map((h, i) => (
                  <Command.Item key={`${h.path}-${i}`} value={`hit-${h.path}-${i}`} onSelect={() => { setOpen(false); onOpen(h.path); }} className="command-hit">
                    <div className="hit-top"><b>{h.path}</b><span>{h.heading?.split(" > ").pop()}</span></div>
                    <div className="hit-snippet">{h.snippet.replace(/\s+/g, " ").slice(0, 150)}</div>
                    <div className="hit-channels">
                      {h.channels.map((c) => <Badge key={c} tone={c === "vec" ? "cyan" : c === "facts" ? "violet" : "neutral"}>{c}</Badge>)}
                      {h.dates[0] && <span className="hit-date">{h.dates[0]}</span>}
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
          <div className="command-footer">
            <span><kbd>↑↓</kbd> navigate</span><span><kbd>↵</kbd> open</span><span><Sun size={12} /> local-first</span>
          </div>
        </Command>
      </div>
    </div>
  );
}
