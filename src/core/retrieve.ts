import type { EngramDB, ChunkRow } from "./db.js";
import { embedQuery } from "./embed.js";
import { countTokens, splitSections } from "./parse.js";

export interface RecallOptions {
  budgetTokens?: number;
  snippetTokens?: number;
  k?: number; // candidates per channel
  now?: Date; // reference "now" for relative date queries (bench injects question_date)
  embed?: boolean; // set false to force lexical-only (tests, or pre-embedding)
  since?: string; // explicit ISO date range override (beats query parsing)
  until?: string;
}

export interface Hit {
  chunkId: number;
  path: string;
  headingPath: string;
  startLine: number;
  endLine: number;
  snippet: string;
  score: number;
  channels: string[];
  dates: string[];
  tokens: number; // snippet tokens actually emitted
}

const STOPWORDS = new Set(
  ("a an the and or but of to in on for with at by from as is was were are be been " +
    "it its this that these those i you he she we they me my your his her our their " +
    "do does did done have has had not no yes what when where who whom why how which " +
    "can could will would should may might must about into over under again once").split(" ")
);

export function queryTerms(q: string): string[] {
  return [
    ...new Set(
      q
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
        .split(/\s+/)
        .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    ),
  ];
}

// ---------- temporal parsing ----------

export interface Temporal {
  since?: string; // ISO
  until?: string; // ISO
  preferRecent: boolean;
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function parseTemporal(q: string, now: Date): Temporal {
  const t: Temporal = { preferRecent: false };
  const lower = q.toLowerCase();
  // explicit ISO dates / years / month-year
  const isoM = lower.match(/\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/);
  if (isoM) {
    const d = isoM[3] ? +isoM[3] : 1;
    t.since = `${isoM[1]}-${isoM[2]}-${String(d).padStart(2, "0")}`;
    const end = new Date(Date.UTC(+isoM[1], +isoM[2], isoM[3] ? +isoM[3] + 1 : 0));
    end.setUTCDate(end.getUTCDate() - 1);
    t.until = iso(end);
    return t;
  }
  const myM = lower.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+(\d{4}))?\b/
  );
  if (myM) {
    const y = myM[2] ? +myM[2] : now.getUTCFullYear();
    const mo = MONTHS[myM[1]];
    t.since = `${y}-${String(mo).padStart(2, "0")}-01`;
    const end = new Date(Date.UTC(y, mo, 1));
    end.setUTCDate(end.getUTCDate() - 1);
    t.until = iso(end);
    return t;
  }
  const yearM = lower.match(/\b(20\d{2})\b/);
  if (yearM) {
    t.since = `${yearM[1]}-01-01`;
    t.until = `${yearM[1]}-12-31`;
    return t;
  }
  // relative windows
  const daysAgo = (n: number) => iso(new Date(now.getTime() - n * 86400_000));
  const relM = lower.match(
    /\b(?:in the (?:last|past)|past|last)\s+(\d+)?\s*(day|week|month|year)s?\b/
  );
  if (relM) {
    const n = relM[1] ? +relM[1] : 1;
    const mult = { day: 1, week: 7, month: 30, year: 365 }[relM[2] as "day" | "week" | "month" | "year"];
    t.since = daysAgo(n * mult);
    t.until = iso(now);
    return t;
  }
  if (/\b(yesterday|today|recent|recently|latest|currently|now|most recent|this week|this month)\b/.test(lower)) {
    t.preferRecent = true;
    if (lower.includes("yesterday")) {
      t.since = daysAgo(1);
      t.until = iso(now);
    } else if (lower.includes("this week")) {
      t.since = daysAgo(7);
      t.until = iso(now);
    } else if (lower.includes("this month")) {
      t.since = daysAgo(30);
      t.until = iso(now);
    }
  }
  return t;
}

// ---------- channels ----------

interface Candidate {
  chunk: ChunkRow;
  rank: Partial<Record<"bm25" | "vec" | "graph", number>>;
}

function ftsQuery(terms: string[]): string {
  return terms.map((t) => `"${t.replace(/"/g, "")}"*`).join(" OR ");
}

function bm25Candidates(db: EngramDB, q: string, k: number): Map<number, number> {
  const terms = queryTerms(q);
  if (!terms.length) return new Map();
  try {
    const rows = db.db
      .prepare(
        `SELECT c.id, rank FROM chunks_fts
         JOIN chunks c ON c.id = chunks_fts.rowid
         WHERE chunks_fts MATCH ?
         ORDER BY rank LIMIT ?`
      )
      .all(ftsQuery(terms), k) as { id: number; rank: number }[];
    return new Map(rows.map((r, i) => [r.id, i + 1]));
  } catch {
    return new Map();
  }
}

async function vecCandidates(db: EngramDB, q: string, k: number): Promise<Map<number, number>> {
  if (!db.hasVecTable()) return new Map();
  const v = await embedQuery(q);
  if (!v) return new Map();
  const rows = db.db
    .prepare(
      `SELECT chunk_id, distance FROM chunks_vec
       WHERE embedding MATCH ? AND k = ?`
    )
    .all(Buffer.from(v.buffer, v.byteOffset, v.byteLength), k) as {
    chunk_id: number;
    distance: number;
  }[];
  const map = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.distance < 0.75) map.set(r.chunk_id, i + 1);
  });
  return map;
}

function graphCandidates(db: EngramDB, q: string, k: number): Map<number, number> {
  const lower = q.toLowerCase();
  const terms = queryTerms(q);
  const map = new Map<number, number>();
  // entities mentioned in query
  const ents = db.db
    .prepare("SELECT name, canonical FROM entities")
    .all() as { name: string; canonical: string }[];
  const matched = ents.filter(
    (e) => lower.includes(e.name) || lower.includes(e.canonical) ||
      terms.some((t) => e.name === t || e.name.startsWith(t + " "))
  );
  if (!matched.length) return map;
  const entNames = matched.map((e) => e.name);
  const ph = entNames.map(() => "?").join(",");
  const rows = db.db
    .prepare(
      `SELECT chunk_id, count(*) n FROM chunk_entities
       WHERE entity IN (${ph}) GROUP BY chunk_id ORDER BY n DESC LIMIT ?`
    )
    .all(...entNames, k) as { chunk_id: number; n: number }[];
  rows.forEach((r, i) => map.set(r.chunk_id, i + 1));
  // 1-hop link expansion: chunks in notes linked to/from notes of matched entities
  const linkRows = db.db
    .prepare(
      `SELECT DISTINCT c.id FROM chunks c
       JOIN files f ON f.path=c.path
       WHERE f.path IN (
         SELECT DISTINCT l.dst_path FROM links l
         WHERE l.src_path IN (SELECT DISTINCT c2.path FROM chunks c2 JOIN chunk_entities ce ON ce.chunk_id=c2.id WHERE ce.entity IN (${ph}))
           AND l.dst_path IS NOT NULL
         UNION
         SELECT DISTINCT l2.src_path FROM links l2
         WHERE l2.dst_path IN (SELECT DISTINCT c3.path FROM chunks c3 JOIN chunk_entities ce2 ON ce2.chunk_id=c3.id WHERE ce2.entity IN (${ph}))
       ) LIMIT ?`
    )
    .all(...entNames, ...entNames, Math.floor(k / 2)) as { id: number }[];
  let r = map.size + 1;
  for (const { id } of linkRows) if (!map.has(id)) map.set(id, r++);
  return map;
}

// ---------- fusion + packing ----------

const RRF_K = 60;

function dateList(chunk: ChunkRow): string[] {
  return chunk.dates ? chunk.dates.split(",").filter(Boolean) : [];
}

function dateOverlap(dates: string[], since?: string, until?: string): boolean {
  if (!since && !until) return true;
  return dates.some((d) => (!since || d >= since) && (!until || d <= until));
}

function trimToTokens(text: string, max: number): string {
  if (countTokens(text) <= max) return text;
  // cheap approx trim: ~4 chars/token then refine once
  let s = text.slice(0, max * 4);
  while (countTokens(s) > max && s.length > 40) s = s.slice(0, Math.floor(s.length * 0.9));
  return s.trimEnd() + " …";
}

/**
 * Snippet extraction: when a chunk exceeds the snippet budget, keep the window
 * with the densest cluster of query-term matches rather than always the head —
 * otherwise answers buried mid-chunk never reach the agent (Obsidian-style
 * search results do the same).
 */
function bestWindow(text: string, terms: string[], maxTok: number): string {
  if (countTokens(text) <= maxTok) return text;
  const maxChars = maxTok * 4;
  const lower = text.toLowerCase();
  const offs: number[] = [];
  for (const t of terms) {
    let i = lower.indexOf(t);
    while (i !== -1) {
      offs.push(i);
      i = lower.indexOf(t, i + t.length);
    }
  }
  if (!offs.length) return trimToTokens(text, maxTok);
  offs.sort((a, b) => a - b);
  const leadIn = Math.floor(maxChars * 0.3);
  let bestStart = 0;
  let bestScore = -1;
  // two-pointer over sorted match offsets: for each match as anchor, score the window
  let lo = 0;
  for (let hi = 0; hi < offs.length; hi++) {
    const start = Math.max(0, Math.min(offs[hi] - leadIn, text.length - maxChars));
    while (lo <= hi && offs[lo] < start) lo++;
    if (hi - lo + 1 > bestScore) {
      bestScore = hi - lo + 1;
      bestStart = start;
    }
  }
  // snap start to a nearby line boundary for readability
  const nl = text.lastIndexOf("\n", bestStart + 80);
  if (nl >= bestStart) bestStart = nl + 1;
  let end = bestStart + maxChars;
  const endNl = text.indexOf("\n", end - 120);
  if (endNl !== -1 && endNl < end) end = endNl;
  let s = text.slice(bestStart, end);
  while (countTokens(s) > maxTok && s.length > 40) s = s.slice(0, Math.floor(s.length * 0.9));
  const prefix = bestStart > 0 ? "… " : "";
  const suffix = end < text.length ? " …" : "";
  return prefix + s.trim() + suffix;
}

export async function search(
  db: EngramDB,
  query: string,
  opts: RecallOptions = {}
): Promise<Hit[]> {
  return (await fusedQuery(db, query, opts)).hits;
}

interface FusedResult {
  hits: Hit[];
  temporal: Temporal;
}

export async function fusedQuery(
  db: EngramDB,
  query: string,
  opts: RecallOptions = {}
): Promise<FusedResult> {
  const k = opts.k ?? 40;
  const now = opts.now ?? new Date();
  const temporal = parseTemporal(query, now);
  if (opts.since || opts.until) {
    if (opts.since) temporal.since = opts.since;
    if (opts.until) temporal.until = opts.until;
  }
  const vec =
    opts.embed === false ? new Map<number, number>() : await vecCandidates(db, query, k);
  const graph = graphCandidates(db, query, k);
  const bm25 = bm25Candidates(db, query, k);
  return { hits: packHits(db, query, { bm25, vec, graph }, temporal, opts), temporal };
}

function packHits(
  db: EngramDB,
  query: string,
  channels: {
    bm25: Map<number, number>;
    vec: Map<number, number>;
    graph: Map<number, number>;
  },
  temporal: Temporal,
  opts: RecallOptions
): Hit[] {
  const vec = channels.vec;
  const budget = opts.budgetTokens ?? 2048;
  const snipTok = opts.snippetTokens ?? 180;
  const ids = new Set<number>([...channels.bm25.keys(), ...vec.keys(), ...channels.graph.keys()]);
  if (!ids.size) return [];
  const terms = queryTerms(query);
  const rows = db.db
    .prepare(`SELECT * FROM chunks WHERE id IN (${[...ids].map(() => "?").join(",")})`)
    .all(...ids) as ChunkRow[];
  const scored = rows.map((chunk) => {
    let s = 0;
    const chans: string[] = [];
    const b = channels.bm25.get(chunk.id);
    if (b !== undefined) {
      s += 1 / (RRF_K + b);
      chans.push("bm25");
    }
    const v = vec.get(chunk.id);
    if (v !== undefined) {
      s += 1 / (RRF_K + v);
      chans.push("vec");
    }
    const g = channels.graph.get(chunk.id);
    if (g !== undefined) {
      s += 0.8 / (RRF_K + g);
      chans.push("graph");
    }
    const dates = dateList(chunk);
    // temporal: hard-filter when explicit range, soft-boost otherwise
    if ((temporal.since || temporal.until) && dates.length && !dateOverlap(dates, temporal.since, temporal.until)) {
      s *= 0.35;
    }
    if (temporal.preferRecent && dates.length) {
      const newest = dates.sort().reverse()[0];
      const ageDays = (Date.now() - Date.parse(newest)) / 86400_000;
      s *= 1 + Math.max(0, 0.2 - ageDays / 365);
    }
    // title/tag boosts
    const tl = chunk.path.toLowerCase() + " " + chunk.heading_path.toLowerCase();
    if (terms.some((t) => tl.includes(t))) s *= 1.35;
    return { chunk, score: s, chans, dates };
  });
  scored.sort((a, b) => b.score - a.score);
  // diversity: max 2 chunks per file until budget allows
  const hits: Hit[] = [];
  const perFile = new Map<string, number>();
  let used = 0;
  for (const { chunk, score, chans, dates } of scored) {
    const n = perFile.get(chunk.path) ?? 0;
    if (n >= 2 && hits.length >= 6) continue;
    const snippet = bestWindow(chunk.text, terms, snipTok);
    const t = countTokens(snippet) + 24; // +citation overhead
    if (used + t > budget && hits.length > 0) break;
    used += t;
    perFile.set(chunk.path, n + 1);
    hits.push({
      chunkId: chunk.id,
      path: chunk.path,
      headingPath: chunk.heading_path,
      startLine: chunk.start_line,
      endLine: chunk.end_line,
      snippet,
      score,
      channels: chans,
      dates,
      tokens: t,
    });
    if (used >= budget) break;
  }
  return hits;
}

/** recall(): agent-facing context block with citations, packed under budget. */
export async function recall(
  db: EngramDB,
  question: string,
  opts: RecallOptions = {}
): Promise<{ context: string; hits: Hit[]; tokensUsed: number }> {
  const { hits } = await fusedQuery(db, question, opts);
  const lines: string[] = [];
  hits.forEach((h, i) => {
    const ref = `${h.path}${h.headingPath ? "#" + h.headingPath.split(" > ").pop() : ""}`;
    const date = h.dates.length ? ` (${h.dates[0]})` : "";
    lines.push(`[${i + 1}] ${ref}${date}\n${h.snippet}`);
  });
  const context = lines.join("\n\n");
  return { context, hits, tokensUsed: hits.reduce((a, h) => a + h.tokens, 0) };
}

// ---------- progressive disclosure helpers ----------

export function readSection(
  db: EngramDB,
  path: string,
  section?: string
): { text: string; headingPath?: string; startLine?: number; endLine?: number } | null {
  if (!db.getFile(path)) return null;
  if (!section) return { text: readFullNote(db, path) };
  // sections can merge into packed chunks — re-split the note body for accuracy
  const secs = splitSections(readFullNote(db, path));
  const want = section.toLowerCase();
  const i = secs.findIndex(
    (s) =>
      s.headingPath[s.headingPath.length - 1]?.toLowerCase() === want ||
      s.headingPath.join(" > ").toLowerCase() === want
  );
  const fi = i === -1 ? secs.findIndex((s) => s.headingPath.join(" > ").toLowerCase().includes(want)) : i;
  if (fi === -1) return null;
  // include this section plus any nested subsections
  const base = secs[fi];
  let end = secs.length;
  for (let j = fi + 1; j < secs.length; j++) {
    if (secs[j].level <= base.level && secs[j].headingPath.length <= base.headingPath.length) {
      end = j;
      break;
    }
  }
  const picked = secs.slice(fi, end);
  return {
    text: picked.map((s) => s.text).join("\n\n"),
    headingPath: base.headingPath.join(" > "),
    startLine: base.startLine,
    endLine: picked[picked.length - 1].endLine,
  };
}

export function readFullNote(db: EngramDB, path: string): string {
  const rows = db.db
    .prepare("SELECT text FROM chunks WHERE path=? ORDER BY seq")
    .all(path) as { text: string }[];
  return rows.map((r) => r.text).join("\n\n");
}

export function noteOutline(
  db: EngramDB,
  path: string
): { title: string; headings: { path: string; lines: string }[]; links: string[]; tags: string[]; dates: string[] } | null {
  const f = db.getFile(path);
  if (!f) return null;
  // Packed chunks only carry the first heading of their span — rebuild the
  // true heading tree from the reassembled note text.
  const headings = splitSections(readFullNote(db, path))
    .filter((s) => s.headingPath.length)
    .map((s) => ({
      path: s.headingPath.join(" > "),
      lines: `${s.startLine}-${s.endLine}`,
    }));
  const links = (
    db.db.prepare("SELECT DISTINCT dst_target FROM links WHERE src_path=?").all(path) as {
      dst_target: string;
    }[]
  ).map((r) => r.dst_target);
  const tags = (
    db.db.prepare("SELECT tag FROM tags WHERE path=?").all(path) as { tag: string }[]
  ).map((r) => r.tag);
  const drows = db.db
    .prepare("SELECT DISTINCT date FROM facts f JOIN chunks c ON c.id=f.chunk_id WHERE c.path=?")
    .all(path) as { date: string }[];
  return {
    title: f.title,
    headings,
    links,
    tags,
    dates: drows.map((r) => r.date).sort(),
  };
}

export function related(
  db: EngramDB,
  path: string
): { backlinks: string[]; outlinks: string[]; similar: { path: string; score: number }[] } {
  const backlinks = (
    db.db
      .prepare("SELECT DISTINCT src_path FROM links WHERE dst_path=? OR dst_target=?")
      .all(path, path.replace(/\.md$/i, "")) as { src_path: string }[]
  ).map((r) => r.src_path);
  const outlinks = (
    db.db
      .prepare("SELECT DISTINCT COALESCE(dst_path, dst_target) t FROM links WHERE src_path=?")
      .all(path) as { t: string }[]
  ).map((r) => r.t);
  // semantic neighbors via shared chunk vectors
  const myChunks = db.hasVecTable()
    ? (db.db
        .prepare(
          "SELECT v.chunk_id FROM chunks_vec v JOIN chunks c ON c.id=v.chunk_id WHERE c.path=? LIMIT 3"
        )
        .all(path) as { chunk_id: number }[])
    : [];
  const simMap = new Map<string, number>();
  for (const { chunk_id } of myChunks) {
    const emb = db.db
      .prepare("SELECT embedding FROM chunks_vec WHERE chunk_id=?")
      .get(BigInt(chunk_id)) as { embedding: Buffer } | undefined;
    if (!emb) continue;
    const rows = db.db
      .prepare(
        `SELECT chunk_id, distance FROM chunks_vec
         WHERE embedding MATCH ? AND k = 8`
      )
      .all(emb.embedding) as { chunk_id: number; distance: number }[];
    for (const r of rows) {
      const p = (
        db.db.prepare("SELECT path FROM chunks WHERE id=?").get(r.chunk_id) as
          | { path: string }
          | undefined
      )?.path;
      if (p && p !== path) simMap.set(p, Math.max(simMap.get(p) ?? 0, 1 - r.distance));
    }
  }
  const similar = [...simMap.entries()]
    .map(([p, score]) => ({ path: p, score: +score.toFixed(3) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
  return { backlinks, outlinks, similar };
}

export function timeline(
  db: EngramDB,
  entity: string
): { date: string; path: string; text: string }[] {
  const name = entity.toLowerCase();
  const rows = db.db
    .prepare(
      `SELECT f.date, c.path, f.text FROM facts f
       JOIN chunks c ON c.id=f.chunk_id
       JOIN chunk_entities ce ON ce.chunk_id=c.id
       WHERE ce.entity=? ORDER BY f.date LIMIT 60`
    )
    .all(name) as { date: string; path: string; text: string }[];
  if (rows.length) return rows;
  // fallback: any chunk mentioning the entity, using note dates
  const chunks = db.db
    .prepare(
      `SELECT c.dates, c.path, c.text FROM chunk_entities ce
       JOIN chunks c ON c.id=ce.chunk_id WHERE ce.entity=? LIMIT 60`
    )
    .all(name) as { dates: string; path: string; text: string }[];
  return chunks
    .map((c) => ({ date: (c.dates.split(",")[0] || "").trim(), path: c.path, text: c.text.slice(0, 280) }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));
}
