import { deliverTurnCaptions } from "./captions.js";
import { attributeBridge } from "./bridge.js";
import { renderTurn } from "./turns.js";
import { packDialogue } from "./pack.js";
import { dialogueTurns } from "./turns.js";
import type { EngramDB, ChunkRow } from "./db.js";
import { embedQuery } from "./embed.js";
import { countTokens, splitSections } from "./parse.js";
import { calendarDifference, overlapsRange } from "./timeparse.js";
import { memoryDigest } from "./digest.js";
import { rerankPairs, rerankerEnabled } from "./rerank.js";
import {
  analyzeQuery,
  parseTemporalConstraint,
  queryTerms,
  termCoverage,
  termInText,
  type QueryAnalysis,
  type TemporalConstraint,
} from "./query.js";

export { queryTerms };

export interface RecallOptions {
  budgetTokens?: number;
  snippetTokens?: number;
  k?: number; // candidates per channel
  now?: Date; // reference "now" for relative date queries (bench injects question_date)
  embed?: boolean; // set false to force lexical-only (tests, or pre-embedding)
  maxHits?: number; // hard output cap independent of token budget (default 12)
  since?: string; // explicit ISO date range override (beats query parsing)
  until?: string;
  pathPrefix?: string; // restrict retrieval to a vault folder (memory banks, projects)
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
  confidence?: "strong" | "moderate" | "weak";
  why?: string;
}

// Backwards-compatible wrapper for callers of the pre-query-analysis API.
export interface Temporal {
  since?: string;
  until?: string;
  preferRecent: boolean;
}
export function parseTemporal(q: string, now: Date): Temporal {
  const t = parseTemporalConstraint(q, now);
  return { since: t.since, until: t.until, preferRecent: t.preferRecent };
}

// ---------- retrieval channels ----------

type ChannelName = "bm25" | "strict" | "vec" | "graph" | "temporal" | "title" | "facts";
type ChannelRanks = Map<number, number>;
type Channels = Record<ChannelName, ChannelRanks>;

interface Candidate {
  chunk: ChunkRow;
  rank: Partial<Record<ChannelName, number>>;
}

function escapeFtsTerm(t: string): string {
  return `"${t.replace(/"/g, "")}"*`;
}

function ftsQuery(terms: string[], op: "OR" | "AND" = "OR"): string {
  return terms.map(escapeFtsTerm).join(` ${op} `);
}

function bm25Candidates(db: EngramDB, q: string, k: number, op: "OR" | "AND" = "OR"): ChannelRanks {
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
      .all(ftsQuery(terms, op), k) as { id: number; rank: number }[];
    return new Map(rows.map((r, i) => [r.id, i + 1]));
  } catch {
    return new Map();
  }
}

async function vecCandidates(db: EngramDB, q: string, k: number): Promise<ChannelRanks> {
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
  const map: ChannelRanks = new Map();
  rows.forEach((r, i) => {
    if (r.distance < 0.78) map.set(r.chunk_id, i + 1);
  });
  return map;
}

function graphCandidates(db: EngramDB, q: string, k: number, analysis: QueryAnalysis): ChannelRanks {
  const lower = q.toLowerCase();
  const map: ChannelRanks = new Map();
  const ents = db.db
    .prepare("SELECT name, canonical FROM entities")
    .all() as { name: string; canonical: string }[];
  // Require a real entity-string mention. The previous implementation also
  // accepted one-token prefixes, which made common capitalized words a noisy
  // graph vote on nearly every query.
  const matched = ents.filter((e) => {
    const n = e.name.toLowerCase();
    if (n.length < 3) return false;
    return lower.includes(n) || analysis.entities.some((ae) => ae.toLowerCase() === n);
  });
  if (!matched.length) return map;
  const entNames = matched.map((e) => e.name).slice(0, 12);
  const ph = entNames.map(() => "?").join(",");
  const rows = db.db
    .prepare(
      `SELECT chunk_id, count(*) n FROM chunk_entities
       WHERE entity IN (${ph}) GROUP BY chunk_id ORDER BY n DESC LIMIT ?`
    )
    .all(...entNames, k) as { chunk_id: number; n: number }[];
  rows.forEach((r, i) => map.set(r.chunk_id, i + 1));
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

function titleCandidates(db: EngramDB, analysis: QueryAnalysis, k: number): ChannelRanks {
  const needles = [
    ...analysis.phrases,
    ...analysis.entities,
    ...analysis.rareTerms.filter((t) => t.length >= 4).slice(0, 5),
  ].map((s) => s.toLowerCase()).filter((s) => s.length >= 3);
  if (!needles.length) return new Map();
  const rows = db.db
    .prepare(
      `SELECT c.id, c.path, c.heading_path, f.title FROM chunks c JOIN files f ON f.path=c.path`
    )
    .all() as { id: number; path: string; heading_path: string; title: string }[];
  const scored: { id: number; n: number; best: number }[] = [];
  for (const row of rows) {
    const hay = `${row.title}\n${row.path}\n${row.heading_path}`.toLowerCase();
    let n = 0;
    let best = 999;
    needles.forEach((needle, i) => {
      if (hay.includes(needle)) {
        n++;
        best = Math.min(best, i);
      }
    });
    if (n) scored.push({ id: row.id, n, best });
  }
  scored.sort((a, b) => b.n - a.n || a.best - b.best);
  return new Map(scored.slice(0, k).map((r, i) => [r.id, i + 1]));
}

function primaryDate(chunk: ChunkRow): string {
  return (chunk.dates || "").split(",")[0]?.trim() ?? "";
}

function temporalCandidates(db: EngramDB, temporal: TemporalConstraint, k: number): ChannelRanks {
  const map: ChannelRanks = new Map();
  if (!temporal.explicit && !temporal.preferRecent) return map;
  let rows: { id: number }[] = [];
  if (temporal.since || temporal.until) {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (temporal.since) {
      clauses.push("substr(dates,1,10) >= ?");
      args.push(temporal.since);
    }
    if (temporal.until) {
      clauses.push("substr(dates,1,10) <= ?");
      args.push(temporal.until);
    }
    rows = db.db
      .prepare(`SELECT id FROM chunks WHERE dates != '' AND ${clauses.join(" AND ")} ORDER BY substr(dates,1,10) DESC LIMIT ?`)
      .all(...args, k) as { id: number }[];
  } else if (temporal.preferRecent) {
    rows = db.db
      .prepare("SELECT id FROM chunks WHERE dates != '' ORDER BY substr(dates,1,10) DESC LIMIT ?")
      .all(Math.floor(k / 2)) as { id: number }[];
  }
  rows.forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

function namedSpeakerMatches(speaker: string, analysis: QueryAnalysis): boolean {
  const name = speaker.toLowerCase();
  return analysis.entities.some(entity => entity.toLowerCase().split(/\s+and\s+/)
    .some(part => part.replace(/['’]s$/, "") === name));
}

function factCandidates(db: EngramDB, analysis: QueryAnalysis, k: number): ChannelRanks {
  let rows: { chunk_id: number; subject: string; text: string; date: string; predicate: string; object: string; status: string; confidence: number; importance: number; event_start?: string; event_end?: string; mention_date?: string; temporal_kind?: string; source?: string }[] = [];
  try {
    rows = db.db
      .prepare("SELECT chunk_id, subject, text, date, predicate, object, status, confidence, importance, event_start, event_end, mention_date, temporal_kind, source FROM facts ORDER BY date DESC LIMIT 6000")
      .all() as typeof rows;
  } catch {
    return new Map();
  }
  if (!rows.length) return new Map();
  const scored = rows
    .map((r) => {
      const cov = termCoverage(analysis.terms, r.subject + " " + r.text + " " + r.object + " " + r.predicate);
      const rare = termCoverage(analysis.rareTerms, r.subject + " " + r.text + " " + r.object);
      let score = cov.coverage * 0.48 + rare.coverage * 0.34 + r.importance * 0.12 + r.confidence * 0.06;
      if (namedSpeakerMatches(r.subject, analysis)) score += 0.15;
      if (r.predicate === "mentioned") score -= 0.14;
      if (analysis.cues.userCentric) score += r.source === "assistant" ? -0.18 : r.source === "user" ? 0.08 : 0;
      if (r.predicate === "event_mention" && r.source !== "assistant" && (analysis.type === "count" || analysis.type === "temporal")) score += 0.1;
      if ((r.temporal_kind === "exact" || r.temporal_kind === "period") && analysis.type === "temporal") score += 0.08;
      if (analysis.cues.preference && /^(favorite:|like|love|enjoy|prefer)/.test(r.predicate)) score += 0.18;
      if (analysis.type === "update") score += r.status === "active" ? 0.16 : -0.16;
      else score += r.status === "active" ? 0.08 : -0.08;
      if (analysis.temporal.explicit) {
        const inRange = overlapsRange(r.event_start ?? r.date, r.event_end ?? r.event_start ?? r.date, analysis.temporal.since, analysis.temporal.until);
        score += inRange ? 0.18 : -0.18;
      }
      return { ...r, score };
    })
    .filter((r) => r.score > 0.24)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
  return new Map(scored.map((r, i) => [r.chunk_id, i + 1]));
}

// ---------- fusion, reranking, packing ----------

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
  let s = text.slice(0, max * 4);
  while (countTokens(s) > max && s.length > 40) s = s.slice(0, Math.floor(s.length * 0.9));
  return s.trimEnd() + " …";
}

/**
 * Snippet extraction: when a chunk exceeds the snippet budget, keep the window
 * with the densest cluster of query-term matches rather than always the head —
 * otherwise answers buried mid-chunk never reach the agent.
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
  let lo = 0;
  for (let hi = 0; hi < offs.length; hi++) {
    const start = Math.max(0, Math.min(offs[hi] - leadIn, text.length - maxChars));
    while (lo <= hi && offs[lo] < start) lo++;
    if (hi - lo + 1 > bestScore) {
      bestScore = hi - lo + 1;
      bestStart = start;
    }
  }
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
  temporal: TemporalConstraint;
}

interface PageCandidate {
  path: string;
  chunks: ChunkRow[];
  ranks: Partial<Record<ChannelName, number>>;
  fused: number;
  heuristic: number;
  final: number;
  rep: ChunkRow;
  channels: string[];
}

function channelWeights(analysis: QueryAnalysis): Record<ChannelName, number> {
  const temporalHeavy = analysis.type === "temporal" || analysis.type === "count";
  return {
    bm25: 1.0,
    strict: 0.85,
    vec: 1.0,
    graph: analysis.entities.length ? 0.5 : 0.3,
    temporal: temporalHeavy ? 0.8 : 0.35,
    title: 0.65,
    facts: analysis.type === "update" || temporalHeavy ? 1.15 : 0.75,
  };
}

function chunkIndependentScore(chunk: ChunkRow, analysis: QueryAnalysis): number {
  const cov = termCoverage(analysis.terms, chunk.text);
  const rare = termCoverage(analysis.rareTerms, chunk.text);
  let s = cov.coverage * 0.45 + rare.coverage * 0.35;
  const lower = chunk.text.toLowerCase();
  s += 0.5 * typedEpisodicEvidence(chunk, analysis);
  for (const p of analysis.phrases) if (lower.includes(p.toLowerCase())) s += 0.18;
  for (const e of analysis.entities) if (lower.includes(e.toLowerCase())) s += 0.12;
  if (analysis.cues.preference && /\b(favorite|favourite|prefer|preferred|like|love|enjoy|hate|dislike|into|fan of)\b/i.test(chunk.text)) s += 0.1;
  if (analysis.cues.numeric && /\b\d+(?:\.\d+)?\b/.test(chunk.text)) s += 0.08;
  if (analysis.cues.date && /\b(\d{4}-\d{2}-\d{2}|january|february|march|april|may|june|july|august|september|october|november|december|yesterday|today|tomorrow)\b/i.test(chunk.text)) s += 0.08;
  if (analysis.cues.userCentric) {
    const userLines = chunk.text.split(/\n+/).filter((l) => /^\*\*user\*\*(?:\s+\([^)]*\))?:/i.test(l.trim()));
    const hit = userLines.some((l) => analysis.rareTerms.some((t) => l.toLowerCase().includes(t)));
    if (hit) s += 0.1;
  }
  if (analysis.entities.length) s += 0.28 * userTurnEvidence(chunk, analysis, true);
  // Proximity: two or more discriminative terms close together are much more
  // valuable than the same terms scattered across a long session.
  const positions = analysis.rareTerms
    .map((t) => lower.indexOf(t))
    .filter((x) => x >= 0)
    .sort((a, b) => a - b);
  if (positions.length >= 2) {
    const span = positions[positions.length - 1] - positions[0] + 1;
    s += Math.min(0.16, (positions.length * 90) / Math.max(160, span) * 0.16);
  }
  return s;
}

function fusePages(
  rows: ChunkRow[],
  channels: Channels,
  analysis: QueryAnalysis,
  now: Date
): PageCandidate[] {
  const weights = channelWeights(analysis);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const pages = new Map<string, PageCandidate>();
  const ensure = (chunk: ChunkRow): PageCandidate => {
    let p = pages.get(chunk.path);
    if (!p) {
      p = { path: chunk.path, chunks: [], ranks: {}, fused: 0, heuristic: 0, final: 0, rep: chunk, channels: [] };
      pages.set(chunk.path, p);
    }
    return p;
  };

  const pageRanks = new Map<string, Partial<Record<ChannelName, number>>>();
  for (const [name, ranks] of Object.entries(channels) as [ChannelName, ChannelRanks][]) {
    for (const [cid, rank] of ranks) {
      const chunk = byId.get(cid);
      if (!chunk) continue;
      const pr = (pageRanks.get(chunk.path) ?? {});
      pr[name] = Math.min(pr[name] ?? Infinity, rank);
      pageRanks.set(chunk.path, pr);
      const p = ensure(chunk);
      if (!p.chunks.includes(chunk)) p.chunks.push(chunk);
    }
  }

  const cands: PageCandidate[] = [];
  for (const [path, ranks] of pageRanks) {
    const p = pages.get(path)!;
    p.ranks = ranks;
    let score = 0;
    const chans: string[] = [];
    for (const [name, rank] of Object.entries(ranks) as [ChannelName, number][]) {
      score += weights[name] / (RRF_K + rank);
      chans.push(name);
    }
    const rep = p.chunks
      .map((c) => ({ c, s: chunkIndependentScore(c, analysis) }))
      .sort((a, b) => b.s - a.s)[0].c;
    p.rep = rep;
    p.channels = chans;

    const dates = dateList(rep);
    const pd = primaryDate(rep);
    if (analysis.temporal.explicit) {
      const inRange = pd && dateOverlap([pd], analysis.temporal.since, analysis.temporal.until);
      const anyRange = dateOverlap(dates, analysis.temporal.since, analysis.temporal.until);
      if (inRange) score *= 1.18;
      else if (anyRange) score *= 0.72; // mentioned date, not necessarily the record date
      else if (dates.length) score *= analysis.type === "count" || analysis.type === "temporal" ? 0.16 : 0.34;
    }
    if (analysis.temporal.preferRecent && pd) {
      const ageDays = (now.getTime() - Date.parse(pd)) / 86400_000;
      if (Number.isFinite(ageDays)) score *= 1 + Math.max(0, 0.28 - ageDays / 240);
    }
    const tl = `${rep.path} ${rep.heading_path}`.toLowerCase();
    if (analysis.rareTerms.some((t) => tl.includes(t))) score *= 1.18;
    p.fused = score;
    p.heuristic = chunkIndependentScore(rep, analysis);
    cands.push(p);
  }

  const fusedOrder = [...cands].sort((a, b) => b.fused - a.fused);
  const heuristicOrder = [...cands].sort((a, b) => b.heuristic - a.heuristic);
  const fr = new Map(fusedOrder.map((p, i) => [p.path, i + 1]));
  const hr = new Map(heuristicOrder.map((p, i) => [p.path, i + 1]));
  for (const p of cands) {
    // Rank fusion again: heuristic evidence quality can promote a page, but
    // cannot erase strong multi-channel agreement (and vice versa).
    p.final = 0.58 / (RRF_K + fr.get(p.path)!) + 0.42 / (RRF_K + hr.get(p.path)!);
  }
  return cands.sort((a, b) => b.final - a.final);
}

function snippetSignature(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}

function rareCoverageSet(text: string, rareTerms: string[]): Set<string> {
  const lower = text.toLowerCase();
  return new Set(rareTerms.filter((t) => lower.includes(t)));
}

const SPORT_INSTANCE_RE = /\b(?:triathlon|marathon|half-marathon|ultramarathon|5k|10k|race|soccer|football|volleyball|basketball|tennis|badminton|swim(?:ming)?|cycling|bike race|tournament|league|hockey|baseball|golf|rowing|skiing|snowboarding)\b/i;
const ACTION_COMPLETION_RE = /\bi(?:\s+have|'ve)?(?:\s+(?:just|recently|also|finally))?\s+(?:participat\w*|compet\w*|complet\w*|finish\w*|ran|run|played?|joined?|swam|swim\w*|cycled|biked|trained)\b/i;

/** Concrete sports memories usually name the event/instance rather than the
 * hypernym "sports". Require both first-person participation and a sport
 * instance in user evidence. */
function sportsParticipationEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  if (!/\bsports?\b|\bathletic\b/i.test(analysis.raw)) return 0;
  const lines = chunk.text.split(/\n+/).filter((l) => /^\*\*user\*\*(?:\s+\([^)]*\))?:/i.test(l.trim()));
  let hits = 0;
  for (const line of lines) if (ACTION_COMPLETION_RE.test(line) && SPORT_INSTANCE_RE.test(line)) hits++;
  return Math.min(1, hits);
}

const COOKING_INSTANCE_RE = /\b(?:cake|cookies?|brownies?|bread|pastry|pastries|pie|tart|shortcake|pizza|pasta|lasagna|soup|stew|curry|salad|sandwich|dinner|lunch|breakfast|meal|dish|recipe|dessert)\b/i;
const COOKING_COMPLETION_RE = /\bi(?:\s+have|'ve)?(?:\s+(?:just|recently|also|finally))?\s+(?:cook\w*|bak\w*|made|prepared?|roast\w*|grill\w*|fried)\b/i;

/** Cooking questions often use the hypernym ("cooking something") while the
 * memory names the concrete food and a completion verb ("baked a cake"). */
function cookingCompletionEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  if (!/\b(?:cook\w*|bak\w*|food|meal|dish|recipe|dessert)\b/i.test(analysis.raw)) return 0;
  const lines = chunk.text.split(/\n+/).filter((l) => /^\*\*user\*\*(?:\s+\([^)]*\))?:/i.test(l.trim()));
  const contextTerms = analysis.rareTerms.filter((t) => !/^(cook\w*|bak\w*|food|meal|dish|recipe|dessert|couple|few|several|days?|weeks?|months?)$/.test(t));
  let hits = 0;
  let contextualHits = 0;
  for (const line of lines) {
    if (COOKING_COMPLETION_RE.test(line) && COOKING_INSTANCE_RE.test(line)) {
      hits++;
      if (!contextTerms.length || contextTerms.some((t) => termInText(t, line.toLowerCase()))) contextualHits++;
    }
  }
  // A cooking episode without the queried context (for example, for a friend)
  // is weak topical evidence, not proof that this is the requested mention.
  if (contextTerms.length && hits > 0 && contextualHits === 0) return 0.15;
  return Math.min(1, contextualHits || hits);
}

function occupationalHistoryEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  if (!(analysis.cues.userCentric && analysis.terms.includes("previous") && analysis.terms.some((t) => ["occupation", "job", "role", "profession", "career"].includes(t)))) return 0;
  const lines = chunk.text.split(/\n+/).filter((l) => /^\*\*user\*\*(?:\s+\([^)]*\))?:/i.test(l.trim()));
  if (!lines.length) return 0;
  const hit = lines.some((line) => /\b(?:previous|former|prior)\s+(?:role|job|position|occupation)|\bused\s+to\s+(?:work|be)\s+(?:as|a|an)\b|\bwas\s+(?:a|an)\s+[a-z][a-z -]{2,40}\s+(?:at|for)\b/i.test(line));
  return hit ? 1 : 0;
}

function monetaryParticipationEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  if (!(analysis.cues.userCentric && (analysis.cues.numeric || analysis.type === "count") && analysis.terms.some((t) => ["money", "spend", "spent", "cost", "paid", "price"].includes(t)))) return 0;
  const lines = chunk.text.split(/\n+/).filter((l) => /^\*\*user\*\*(?:\s+\([^)]*\))?:/i.test(l.trim()));
  if (!lines.length) return 0;
  const hit = lines.some((line) => {
    const payment = /\b(?:paid|spent)\b[^.\n]{0,45}\$\d|\$\d+[^.\n]{0,45}\b(?:paid|spent)\b/i.test(line);
    const context = analysis.rareTerms.some((t) => t.length >= 4 && termInText(t, line.toLowerCase())) || /\battended\b/i.test(line);
    return payment && context;
  });
  return hit ? 1 : 0;
}

function achievementStateEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  if (!(analysis.cues.userCentric && analysis.terms.some((t) => ["personal", "record", "achievement", "best"].includes(t)))) return 0;
  return /\b(?:personal best|pb|record|beat(?:ing)? my best|lifetime best)\b/i.test(chunk.text) ? 1 : 0;
}

function acquisitionLifecycleEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  if (!(analysis.cues.userCentric && analysis.terms.some((t) => ["new", "invest", "bought", "purchased", "got", "acquired"].includes(t)))) return 0;
  const lines = chunk.text.split(/\n+/).filter((l) => /^\*\*user\*\*(?:\s+\([^)]*\))?:/i.test(l.trim()));
  if (!lines.length) return 0;
  const kitchenQuery = analysis.terms.some((t) => ["kitchen", "gadget", "appliance", "cookware"].includes(t));
  const appliance = /\b(?:instant pot|air fryer|blender|slow cooker|pressure cooker|food processor|toaster oven|stand mixer|espresso machine|coffee maker|microwave|juicer)\b/i;
  const hit = lines.some((line) => {
    const acquired = /\b(?:my new|bought|purchased|got|invested in|invest in|acquired)\b/i.test(line);
    if (!acquired) return false;
    if (kitchenQuery) return appliance.test(line);
    return analysis.rareTerms.some((t) => t.length >= 4 && termInText(t, line.toLowerCase()));
  });
  return hit ? 1 : 0;
}

function typedEpisodicEvidence(chunk: ChunkRow, analysis: QueryAnalysis): number {
  return Math.max(sportsParticipationEvidence(chunk, analysis), cookingCompletionEvidence(chunk, analysis), occupationalHistoryEvidence(chunk, analysis), monetaryParticipationEvidence(chunk, analysis), achievementStateEvidence(chunk, analysis), acquisitionLifecycleEvidence(chunk, analysis));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match first-person performance of the queried action rather than any
 * incidental occurrence of the verb ("offer" in a university offer vs offering
 * on a property). Light morphology covers bake/baked/view/viewed without a
 * stemmer dependency. */
function firstPersonActionHit(line: string, verb: string): boolean {
  const base = verb.toLowerCase().replace(/e$/, "");
  const irregular: Record<string, string[]> = {
    make: ["made"], buy: ["bought"], go: ["went"], take: ["took"], see: ["saw"], eat: ["ate"], drink: ["drank"], run: ["ran"], swim: ["swam"], write: ["wrote"], read: ["read"],
  };
  const forms = [base, ...(irregular[verb.toLowerCase()] ?? [])].filter((x) => x.length >= 3).map(escapeRe);
  if (!forms.length) return false;
  return new RegExp(`\\bi(?:\\s+have|'ve)?(?:\\s+(?:just|recently|also|finally))?\\s+(?:${forms.join("|")})\\w*`, "i").test(line);
}

/** User-turn evidence is much stronger than assistant advice for questions
 * about what the user did, attended, bought, or prefers. Returns 0..1. */
function userTurnEvidence(chunk: ChunkRow, analysis: QueryAnalysis, namedOnly = false): number {
  if (!analysis.cues.userCentric && !analysis.entities.length) return 0;
  let hits = 0;
  for (const turn of dialogueTurns(chunk.text)) {
    const named = namedSpeakerMatches(turn.speaker, analysis);
    if (!named && (namedOnly || !analysis.cues.userCentric || turn.speaker.toLowerCase() !== "user")) continue;
    const body = turn.text.toLowerCase();
    const topical = analysis.rareTerms.some(t => termInText(t, body));
    if (analysis.cues.actionVerb && firstPersonActionHit(body, analysis.cues.actionVerb)) hits += 1;
    else if (topical) hits += analysis.cues.actionVerb ? 0.2 : 0.6;
    else if (named && analysis.cues.enumeration && /\bi(?:'ve| have)?\s+[a-z]+(?:ed|ing)\b/.test(body)) hits += 0.25;
  }
  return Math.max(Math.min(1, hits / 2), namedOnly ? 0 : typedEpisodicEvidence(chunk, analysis));
}


/** Choose at most one semantically corroborated evidence-chain expansion.
 * Verbatim propagates context across related evidence units instead of treating
 * each session as an island. The conservative adaptation here requires three
 * independent signals: a strong non-vector anchor, high chunk similarity to
 * the anchor, and an independent top-vector vote for the neighbor under the
 * original query. */
function applySemanticEvidenceChain(db: EngramDB, pages: PageCandidate[]): void {
  if (!db.hasVecTable() || pages.length < 3) return;
  let best: { target: PageCandidate; anchor: PageCandidate; score: number } | null = null;
  const anchors = pages.slice(0, 8).filter((p) => p.channels.some((c) => c !== "vec"));
  for (let ai = 0; ai < anchors.length; ai++) {
    const anchor = anchors[ai];
    for (const seed of anchor.chunks.slice(0, 2)) {
      const emb = db.db
        .prepare("SELECT embedding FROM chunks_vec WHERE chunk_id=?")
        .get(BigInt(seed.id)) as { embedding: Buffer } | undefined;
      if (!emb) continue;
      const rows = db.db
        .prepare("SELECT chunk_id, distance FROM chunks_vec WHERE embedding MATCH ? AND k = 8")
        .all(emb.embedding) as { chunk_id: number; distance: number }[];
      for (const r of rows) {
        const row = db.db.prepare("SELECT path FROM chunks WHERE id=?").get(r.chunk_id) as { path: string } | undefined;
        if (!row || row.path === anchor.path) continue;
        const target = pages.find((p) => p.path === row.path);
        if (!target) continue;
        const vr = target.ranks.vec;
        const sim = 1 - r.distance;
        if (vr === undefined || vr > 20 || sim < 0.78) continue;
        const pairScore = sim - vr * 0.002 - ai * 0.002;
        if (!best || pairScore > best.score) best = { target, anchor, score: pairScore };
      }
    }
  }
  if (best && best.target.final < best.anchor.final) {
    best.target.final = best.anchor.final * 0.995;
  }
}

/** Promote at most one page with repeated independent dense support. Verbatim
 * treats dense retrieval as a peer lane over contiguous evidence blocks rather
 * than letting isolated embedding hits be erased by lexical/cross-encoder
 * noise. A single dense head is too noisy to guarantee a final slot (vb4), so
 * this adaptation requires a cluster: several chunks in the same page, a strong
 * best hit, and a clearly larger dense mass than any competing page. */
function applyDenseConsensus(pages: PageCandidate[], vecRanks: ChannelRanks, analysis: QueryAnalysis): void {
  if (!vecRanks.size || pages.length < 3) return;
  if (!(analysis.type === "general" || analysis.type === "preference" || analysis.type === "lookup")) return;
  const scored: { page: PageCandidate; mass: number; bestRank: number }[] = [];
  for (const page of pages) {
    const ranks = page.chunks
      .map((c) => vecRanks.get(c.id))
      .filter((r): r is number => r !== undefined && r <= 40)
      .sort((a, b) => a - b);
    if (ranks.length < 3 || ranks[0] > 10) continue;
    const mass = ranks.reduce((sum, r) => sum + 1 / (r + 3), 0);
    if (mass >= 0.45) scored.push({ page, mass, bestRank: ranks[0] });
  }
  scored.sort((a, b) => b.mass - a.mass || a.bestRank - b.bestRank);
  const top = scored[0];
  if (!top) return;
  const second = scored[1];
  if (second && top.mass < second.mass * 1.25) return;
  top.page.final *= 1 + 0.5 * Math.min(1, top.mass / 0.75);
}

function enumerationCandidates(
  db: EngramDB, analysis: QueryAnalysis, primaryPaths: Set<string>, pathPrefix = "",
): { chunk: ChunkRow; snippet: string; score: number }[] {
  if ((!analysis.cues.enumeration && analysis.type !== "count") || analysis.cues.duration ||
      /\b(?:would|could|might|likely)\b/i.test(analysis.raw)) return [];
  if (!analysis.cues.userCentric && !analysis.entities.length) return [];
  const names = new Set(analysis.entities.flatMap(queryTerms));
  const shared = /\b(?:in common|share)\??$/i.test(analysis.raw);
  const topical = analysis.rareTerms.filter(t => !names.has(t) && !/^\d/.test(t)
    && !/^(?:different|separate|various|total|across|both|common|share)$/.test(t));
  const terms = [...new Set([...topical, ...(shared ? ["like", "love", "enjoy", "hobby", "favorite"] : [])])];
  const prefixes = terms.flatMap(term => {
    const stem = term.replace(/(?:ptions?|ments?|ing|ed|es|s)$/, "");
    return stem.length >= 5 && stem !== term ? [term, stem] : [term];
  });
  if (!terms.length) return [];
  const rows = db.db.prepare(`
    SELECT c.* FROM chunks_fts JOIN chunks c ON c.id=chunks_fts.rowid
    WHERE chunks_fts MATCH ? AND substr(c.path, 1, length(?)) = ?
    ORDER BY rank, c.id LIMIT 160
  `).all(ftsQuery(prefixes), pathPrefix, pathPrefix) as ChunkRow[];
  const byPath = new Map<string, { chunk: ChunkRow; snippet: string; score: number }>();
  for (const chunk of rows) {
    if (primaryPaths.has(chunk.path) || (analysis.temporal.explicit &&
        !dateOverlap(dateList(chunk), analysis.temporal.since, analysis.temporal.until))) continue;
    for (const turn of dialogueTurns(chunk.text)) {
      const correctSpeaker = namedSpeakerMatches(turn.speaker, analysis)
        || (analysis.cues.userCentric && turn.speaker.toLowerCase() === "user");
      if (!correctSpeaker) continue;
      const action = analysis.cues.actionVerb;
      const performed = action && firstPersonActionHit(turn.text, action);
      const text = queryTerms(turn.text);
      const matches = terms.filter(term => termInText(term, turn.text.toLowerCase()) ||
        (term.length >= 6 && prefixes.some(prefix => prefix !== term && term.startsWith(prefix)
          && text.some(word => word.startsWith(prefix))))).length;
      if (!matches && !performed) continue;
      const score = Number(!!performed) + matches / terms.length;
      const snippet = renderTurn(turn);
      if (countTokens(snippet) > 105 || score <= (byPath.get(chunk.path)?.score ?? 0)) continue;
      byPath.set(chunk.path, { chunk, snippet, score });
    }
  }
  return [...byPath.values()].sort((a, b) => b.score - a.score || a.chunk.path.localeCompare(b.chunk.path)).slice(0, 4);
}

async function packHits(
  db: EngramDB,
  query: string,
  channels: Channels,
  analysis: QueryAnalysis,
  opts: RecallOptions
): Promise<Hit[]> {
  const ids = new Set<number>();
  for (const ranks of Object.values(channels)) for (const id of ranks.keys()) ids.add(id);
  if (!ids.size) return [];
  const rows = db.db
    .prepare(`SELECT * FROM chunks WHERE id IN (${[...ids].map(() => "?").join(",")})`)
    .all(...ids) as ChunkRow[];
  const pages = fusePages(rows, channels, analysis, opts.now ?? new Date());
  // Optional local cross-encoder reranking. Fusion decides the candidate set;
  // the cross-encoder then models query/passage interactions that BM25 and a
  // bi-encoder cannot (e.g. "camping trips in the United States" vs Utah or
  // Yellowstone evidence). Failure or absence of the model is non-fatal.
  if (rerankerEnabled() && pages.length > 1) {
    const topn = Math.max(4, Math.min(pages.length, Number(process.env.ENGRAM_RERANK_TOPN || 32)));
    const top = pages.slice(0, topn);
    const scores = await rerankPairs(query, top.map((p) => `${p.rep.heading_path || ""}
${p.rep.text}`));
    if (scores && scores.length === top.length) {
      const maxFinal = Math.max(...top.map((p) => p.final), 1e-9);
      // MS MARCO-style cross-encoder logits are query-dependent and frequently
      // all negative on memory questions. A raw sigmoid then compresses every
      // candidate to nearly zero, making the semantic signal almost irrelevant.
      // Normalize within this query's candidate set instead; the pre-ranker
      // remains a guard against amplification when the CE sees little real
      // separation.
      const minScore = Math.min(...scores);
      const maxScore = Math.max(...scores);
      const spread = maxScore - minScore;
      for (let i = 0; i < top.length; i++) {
        const ce = spread > 1e-6 ? (scores[i] - minScore) / spread : 0.5;
        const constrained = analysis.type === "count" || analysis.type === "temporal" || analysis.type === "update";
        const defaultWeight = constrained ? 0.15 : 0.55;
        const ceWeight = Math.max(0, Math.min(1, Number(process.env.ENGRAM_CE_WEIGHT || defaultWeight)));
        top[i].final = ceWeight * ce + (1 - ceWeight) * (top[i].final / maxFinal);
      }
      // Cross-encoders judge topical relevance, but not speaker attribution.
      // For user-action aggregation/temporal questions, preserve that missing
      // dimension with a bounded deterministic user-turn evidence boost.
      const userAction = analysis.type === "count" || analysis.type === "temporal" || analysis.type === "update";
      if (userAction) {
        for (const p of pages) p.final *= 1 + 0.28 * userTurnEvidence(p.rep, analysis);
      } else if (analysis.cues.userCentric) {
        for (const p of pages) {
          // General user-centric questions do not get the broad count/temporal
          // speaker boost (too noisy). A concrete typed episodic frame is much
          // higher precision, but it can occur in a different candidate chunk
          // from the representative, so score it across the page candidates.
          const evidenceRep = p.chunks.length > 1 ? { ...p.rep, text: p.chunks.map((c) => c.text).join("\n") } : p.rep;
          p.final *= 1 + 0.48 * typedEpisodicEvidence(evidenceRep, analysis);
        }
      }
      applySemanticEvidenceChain(db, pages);
      applyDenseConsensus(pages, channels.vec, analysis);
      pages.sort((a, b) => b.final - a.final);
    }
  }
  const budget = opts.budgetTokens ?? 2048;
  const snipTok = opts.snippetTokens ?? 260;
  const maxHits = opts.maxHits ?? 12;
  const hits: Hit[] = [];
  const perFile = new Map<string, number>();
  const seenSnippets: Set<string>[] = [];
  let used = 0;
  const minUniquePages = Math.min(8, pages.length);
  const sweep = budget >= 900 && maxHits >= 8
    ? enumerationCandidates(db, analysis, new Set(pages.slice(0, 8).map(page => page.path)), opts.pathPrefix)
    : [];
  const reserved: typeof sweep = [];
  let reserve = 0;
  for (const candidate of sweep) {
    const cost = countTokens(candidate.snippet) + 24;
    if (reserve + cost > Math.min(440, Math.floor(budget * 0.16))) continue;
    reserved.push(candidate);
    reserve += cost;
  }
  let packBudget = budget - reserve;
  let packLimit = maxHits - reserved.length;

  const emit = (p: PageCandidate, chunk: ChunkRow, excerpt?: string): boolean => {
    if (hits.length >= packLimit) return false;
    const terms = analysis.rareTerms.length ? analysis.rareTerms : analysis.terms;
    const cap = Math.min(snipTok, packBudget - used - 24);
    if (cap <= 0) return false;
    const snippet = excerpt ?? packDialogue(chunk.text, terms, cap, (speaker, text) => {
      if (!namedSpeakerMatches(speaker, analysis)
        && !(analysis.cues.userCentric && speaker.toLowerCase() === "user")) return 0;
      const action = analysis.cues.actionVerb;
      return 0.22 + (action && firstPersonActionHit(text, action) ? 0.42 : 0);
    }) ?? bestWindow(chunk.text, terms, cap);
    const sig = snippetSignature(snippet);
    if (seenSnippets.some((s) => jaccard(s, sig) > 0.86)) return false;
    const t = countTokens(snippet) + 24; // +citation overhead
    if (used + t > packBudget) return false;
    used += t;
    seenSnippets.push(sig);
    perFile.set(chunk.path, (perFile.get(chunk.path) ?? 0) + 1);
    hits.push({
      chunkId: chunk.id,
      path: chunk.path,
      headingPath: chunk.heading_path,
      startLine: chunk.start_line,
      endLine: chunk.end_line,
      snippet,
      score: p.final,
      channels: p.channels,
      dates: dateList(chunk),
      tokens: t,
      confidence: p.heuristic > 0.48 ? "strong" : p.heuristic > 0.24 ? "moderate" : "weak",
      why: `matched via ${p.channels.join("+")}; terms: ${analysis.rareTerms.filter((term) => snippet.toLowerCase().includes(term)).slice(0, 6).join(", ") || "semantic/contextual"}${chunk.dates ? `; date ${dateList(chunk)[0]}` : ""}`,
    });
    return true;
  };

  // Page-first pass with marginal-relevance coverage. Evidence for one facet
  // of a compound question is not enough: after choosing a page, prefer the
  // next page that introduces discriminative query terms not yet covered. This
  // is deliberately deterministic and local — no query-time LLM required.
  const maxFinal = Math.max(...pages.map((p) => p.final), 1e-9);
  const useMmr = process.env.ENGRAM_RETRIEVAL_MMR !== "0";
  if (useMmr) {
    const covered = new Set<string>();
    const pool = [...pages];
    const denom = Math.max(1, analysis.rareTerms.length);
    while (pool.length && used < packBudget && hits.length < packLimit) {
      let bestI = 0;
      let bestScore = -Infinity;
      for (let i = 0; i < pool.length; i++) {
        const cov = rareCoverageSet(pool[i].rep.text, analysis.rareTerms);
        const novel = [...cov].filter((t) => !covered.has(t)).length / denom;
        const base = pool[i].final / maxFinal;
        // Aggregation questions need repeated mentions of the same facet across
        // many sessions; treating those repetitions as redundant hides exactly
        // the evidence the question asks us to count or combine.
        const aggregate = analysis.cues.enumeration || analysis.type === "count" || analysis.cues.order || analysis.type === "temporal";
        const score = aggregate ? base * 0.96 + novel * 0.06 : base * 0.78 + novel * 0.34;
        if (score > bestScore) { bestScore = score; bestI = i; }
      }
      const [p] = pool.splice(bestI, 1);
      for (const t of rareCoverageSet(p.rep.text, analysis.rareTerms)) covered.add(t);
      emit(p, p.rep);
    }
  } else {
    for (const p of pages) {
      if (used >= packBudget || hits.length >= packLimit) break;
      emit(p, p.rep);
    }
  }

  packBudget = budget;
  packLimit = maxHits;
  for (const { chunk, snippet, score } of reserved) {
    if (perFile.has(chunk.path)) continue;
    const page: PageCandidate = {
      path: chunk.path, chunks: [chunk], ranks: {}, fused: 0, heuristic: 0,
      final: 0, rep: chunk, channels: ["enumeration"],
    };
    page.heuristic = score / 2;
    emit(page, chunk, snippet);
  }

  // Only after every strong distinct page had a chance may a second chunk from
  // the same page enter. This preserves section-level detail without starving
  // coverage.
  const allowExtraChunks = analysis.type !== "count" && analysis.type !== "temporal";
  if (allowExtraChunks && used < budget && hits.length >= Math.min(4, minUniquePages)) {
    for (const p of pages) {
      if (used >= budget) break;
      const extras = p.chunks
        .filter((c) => c.id !== p.rep.id)
        .sort((a, b) => chunkIndependentScore(b, analysis) - chunkIndependentScore(a, analysis));
      for (const c of extras.slice(0, 1)) {
        if ((perFile.get(c.path) ?? 0) >= 2) continue;
        if (!emit(p, c)) break;
      }
    }
  }
  return hits;
}

export async function fusedQuery(
  db: EngramDB,
  query: string,
  opts: RecallOptions = {}
): Promise<FusedResult> {
  const k = opts.k ?? 48;
  const now = opts.now ?? new Date();
  const analysis = analyzeQuery(query, now);
  if (opts.since || opts.until) {
    if (opts.since) analysis.temporal.since = opts.since;
    if (opts.until) analysis.temporal.until = opts.until;
    analysis.temporal.explicit = true;
  }
  const vec = opts.embed === false ? new Map<number, number>() : await vecCandidates(db, query, k);
  const channels: Channels = {
    bm25: bm25Candidates(db, query, k, "OR"),
    strict: bm25Candidates(db, query, Math.floor(k / 2), "AND"),
    vec,
    graph: graphCandidates(db, query, k, analysis),
    temporal: temporalCandidates(db, analysis.temporal, k),
    title: titleCandidates(db, analysis, Math.floor(k / 2)),
    facts: factCandidates(db, analysis, k),
  };
  if (opts.pathPrefix) {
    const ids = new Set<number>();
    for (const ranks of Object.values(channels)) for (const id of ranks.keys()) ids.add(id);
    if (ids.size) {
      const rows = db.db.prepare(`SELECT id,path FROM chunks WHERE id IN (${[...ids].map(() => "?").join(",")})`).all(...ids) as { id: number; path: string }[];
      const allowed = new Set(rows.filter((r) => r.path.startsWith(opts.pathPrefix!)).map((r) => r.id));
      for (const ranks of Object.values(channels)) for (const id of [...ranks.keys()]) if (!allowed.has(id)) ranks.delete(id);
    }
  }
  return { hits: await packHits(db, query, channels, analysis, opts), temporal: analysis.temporal };
}

/** recall(): agent-facing context block with citations, packed under budget. */
export async function recall(
  db: EngramDB,
  question: string,
  opts: RecallOptions = {}
): Promise<{ context: string; hits: Hit[]; tokensUsed: number }> {
  const now = opts.now ?? new Date();
  const analysis = analyzeQuery(question, now);
  const totalBudget = opts.budgetTokens ?? 2048;
  const wantsDigest = analysis.type === "count" || analysis.type === "temporal" || analysis.type === "update" || analysis.type === "preference" || analysis.cues.order;
  const digestBudget = wantsDigest
    ? Math.min(analysis.type === "count" ? 900 : 650, Math.floor(totalBudget * (analysis.type === "count" ? 0.34 : 0.27)))
    : Math.min(300, Math.floor(totalBudget * 0.12));
  const digest = process.env.ENGRAM_MEMORY_DIGEST === "0"
    ? { text: "", tokens: 0, n: 0 }
    : memoryDigest(db, question, analysis, digestBudget, opts.pathPrefix);
  const evidenceBudget = Math.max(0, totalBudget - digest.tokens);
  const { hits } = await fusedQuery(db, question, { ...opts, budgetTokens: evidenceBudget });
  const bridge = attributeBridge(db, analysis, hits, opts.pathPrefix);
  if (bridge && hits.length && (opts.maxHits ?? 12) > 1) {
    const snippet = renderTurn(bridge.answer);
    if (countTokens(snippet) <= Math.min(125, Math.floor(evidenceBudget / 12))) {
      const chunk = bridge.chunk;
      const hit: Hit = {
        chunkId: chunk.id, path: chunk.path, headingPath: chunk.heading_path,
        startLine: chunk.start_line, endLine: chunk.end_line, snippet,
        score: hits[0].score, channels: ["attribute-bridge"], dates: dateList(chunk),
        tokens: countTokens(snippet) + 24, why: `same speaker resolves “${bridge.phrase}”`,
      };
      hits.splice(Math.min(6, hits.length), 0, hit);
      hits.length = Math.min(hits.length, opts.maxHits ?? 12);
    }
  }
  // Put source-backed answers first in chronological order when chronology is
  // directly requested. Do the arithmetic only over excerpts actually delivered.
  const chronological = /^\s*(?:in what order|what (?:was|is) the (?:order|sequence)|list .+ chronologically)\b/i.test(question);
  const lines: string[] = [];
  if (digest.text) lines.push(digest.text);
  const delivered: Hit[] = [];
  for (const h of chronological
    ? [...hits].sort((a, b) => (a.dates[0] ?? "9999").localeCompare(b.dates[0] ?? "9999"))
    : hits) {
    const ref = `${h.path}${h.headingPath ? "#" + h.headingPath.split(" > ").pop() : ""}`;
    const date = h.dates.length ? ` (${h.dates[0]})` : "";
    const block = `[${delivered.length + 1}] ${ref}${date}
${h.snippet}`;
    if (countTokens([...lines, block].join("\n\n")) > totalBudget) continue;
    lines.push(block);
    delivered.push(h);
  }
  const calculation = calendarDifference(question,
    delivered.map((hit, i) => ({ text: hit.snippet, citation: i + 1, date: hit.dates[0] })), now);
  if (calculation) {
    const annotated = [...lines, calculation].join("\n\n");
    if (countTokens(annotated) <= totalBudget) lines.push(calculation);
    else if (digest.text && countTokens([...lines.slice(1), calculation].join("\n\n")) <= totalBudget) {
      lines.shift();
      lines.push(calculation);
    }
  }
  const context = deliverTurnCaptions(db, lines, delivered, totalBudget);
  return { context, hits: delivered, tokensUsed: countTokens(context) };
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
