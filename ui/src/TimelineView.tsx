import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { CalendarClock, CircleDot, Clock3, Search, UserRound } from "lucide-react";
import type { MemoryFact, TimelineItem } from "./types";
import { Badge, Button, EmptyState, Panel } from "./components";
import { baseName } from "./utils";

export function TimelineView({
  facts,
  loadTimeline,
  onOpen,
}: {
  facts: MemoryFact[];
  loadTimeline: (entity: string) => Promise<TimelineItem[]>;
  onOpen: (path: string) => void;
}) {
  const [entity, setEntity] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("all");

  const entities = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of facts) {
      if (f.subject) counts.set(f.subject, (counts.get(f.subject) ?? 0) + 1);
      if (f.object && f.object.length < 42) counts.set(f.object, (counts.get(f.object) ?? 0) + 0.25);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name).slice(0, 8);
  }, [facts]);

  useEffect(() => {
    if (!entity.trim()) {
      setItems(facts.map((f) => ({ date: f.date, path: f.path, text: `${f.subject} ${f.predicate.replace(/_/g, " ")} ${f.object}`.trim(), status: f.status })));
      return;
    }
    let cancelled = false;
    setLoading(true);
    loadTimeline(entity.trim())
      .then((r) => { if (!cancelled) setItems(r); })
      .catch(() => { if (!cancelled) setItems([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [entity, facts, loadTimeline]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((i) => status === "all" || (i.status ?? "active") === status)
      .filter((i) => !q || `${i.text} ${i.path}`.toLowerCase().includes(q))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [items, query, status]);

  const grouped = useMemo(() => {
    const map = new Map<string, TimelineItem[]>();
    for (const item of filtered) map.set(item.date || "undated", [...(map.get(item.date || "undated") ?? []), item]);
    return [...map.entries()];
  }, [filtered]);

  return (
    <div className="timeline-screen screen" data-testid="timeline-screen">
      <div className="view-header glass-header">
        <div>
          <div className="eyebrow"><Clock3 size={13} /> temporal memory</div>
          <h1>Facts over time</h1>
          <p>Trace what changed, when it changed, and which note supplied the evidence.</p>
        </div>
        <div className="header-actions">
          <Button variant={status === "all" ? "primary" : "subtle"} size="sm" onClick={() => setStatus("all")}>All</Button>
          <Button variant={status === "active" ? "primary" : "subtle"} size="sm" onClick={() => setStatus("active")}>Active</Button>
          <Button variant={status === "superseded" ? "primary" : "subtle"} size="sm" onClick={() => setStatus("superseded")}>Superseded</Button>
        </div>
      </div>

      <div className="timeline-controls panel">
        <div className="entity-input"><UserRound size={15} /><input placeholder="Entity (Alice Chen, Apollo…) — blank for all facts" value={entity} onChange={(e) => setEntity(e.target.value)} /></div>
        <div className="entity-input"><Search size={15} /><input placeholder="Filter evidence…" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
        <div className="entity-chips">
          {entities.map((e) => <button key={e} className={entity === e ? "chip on" : "chip"} onClick={() => setEntity(e)}>{e}</button>)}
        </div>
      </div>

      <div className="timeline-canvas">
        {loading && <Panel className="loading-card">Tracing {entity} through memory…</Panel>}
        {!loading && grouped.length === 0 && <EmptyState icon={<CalendarClock size={30} />} title="No dated facts" detail="Dated facts and mentions will appear here after indexing." />}
        <div className="timeline-line" />
        {grouped.map(([date, rows], gi) => (
          <motion.section key={date} className="timeline-group" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: gi * 0.04 }}>
            <div className="timeline-date"><CircleDot size={14} /><b>{date}</b><span>{rows.length} item{rows.length === 1 ? "" : "s"}</span></div>
            <div className="timeline-cards">
              {rows.map((item, i) => (
                <motion.button layout key={`${item.path}-${i}`} className={`timeline-card ${item.status ?? "active"}`} onClick={() => onOpen(item.path)} whileHover={{ y: -2 }}>
                  <div className="timeline-card-top"><b>{baseName(item.path)}</b><Badge tone={(item.status ?? "active") === "active" ? "green" : "amber"}>{item.status ?? "active"}</Badge></div>
                  <p>{item.text}</p>
                  <span>{item.path}</span>
                </motion.button>
              ))}
            </div>
          </motion.section>
        ))}
      </div>
    </div>
  );
}
