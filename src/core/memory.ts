import type { EngramDB } from "./db.js";
import type { VaultIndexer } from "./index.js";
import { appendNote, dailyNote } from "./vault.js";
import { loadConfig } from "./db.js";

export interface MemoryFact {
  id: number;
  path: string;
  text: string;
  date: string;
  subject: string;
  predicate: string;
  object: string;
  status: string;
  confidence: number;
  importance: number;
  source: string;
  bank?: string;
  agent?: string;
  sourceType?: string;
  sourceRef?: string;
  writtenAt?: string;
}

export function listFacts(
  db: EngramDB,
  opts: { entity?: string; status?: string; limit?: number } = {}
): MemoryFact[] {
  const limit = opts.limit ?? 100;
  const status = opts.status;
  const entity = opts.entity?.toLowerCase();
  const rows = db.db
    .prepare(
      `SELECT f.rowid id,c.path,f.text,f.date,f.subject,f.predicate,f.object,f.status,f.confidence,f.importance,f.source,f.bank,f.agent,f.source_type sourceType,f.source_ref sourceRef,f.written_at writtenAt
       FROM facts f JOIN chunks c ON c.id=f.chunk_id
       ORDER BY f.date DESC, f.importance DESC LIMIT ?`
    )
    .all(Math.max(limit * 4, 200)) as MemoryFact[];
  return rows
    .filter((r) => (!status || r.status === status))
    .filter((r) => !entity || `${r.subject} ${r.object} ${r.text}`.toLowerCase().includes(entity))
    .slice(0, limit);
}

export function memoryStats(db: EngramDB) {
  const q = (sql: string) => (db.db.prepare(sql).get() as { c: number }).c;
  return {
    facts: q("SELECT count(*) c FROM facts"),
    activeFacts: q("SELECT count(*) c FROM facts WHERE status='active'"),
    supersededFacts: q("SELECT count(*) c FROM facts WHERE status='superseded'"),
    observations: q("SELECT count(*) c FROM observations"),
    entities: q("SELECT count(*) c FROM entities"),
  };
}

export function entityProfile(db: EngramDB, entity: string) {
  const e = entity.toLowerCase();
  const facts = listFacts(db, { entity, limit: 200 });
  const observations = db.db
    .prepare("SELECT * FROM observations WHERE lower(subject) LIKE ? OR lower(text) LIKE ? ORDER BY confidence DESC LIMIT 30")
    .all(`%${e}%`, `%${e}%`) as Record<string, unknown>[];
  return { entity, facts, observations, counts: { facts: facts.length, active: facts.filter((f) => f.status === "active").length, superseded: facts.filter((f) => f.status === "superseded").length } };
}

/** Agent-facing durable write. Memory remains ordinary markdown in the daily
 * note; the indexer extracts facts/provenance from that evidence. */
export function remember(idx: VaultIndexer, content: string, date?: string) {
  const cfg = loadConfig(idx.vaultRoot);
  const d = dailyNote(idx, cfg, date);
  const stamp = new Date().toISOString().slice(11, 16);
  appendNote(idx, d.path, `- ${stamp} — ${content.trim()}`, "Memory");
  idx.consolidateMemory();
  return { path: d.path, remembered: content.trim() };
}
