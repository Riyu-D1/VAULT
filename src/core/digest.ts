import type { EngramDB } from "./db.js";
import type { QueryAnalysis } from "./query.js";
import { countTokens } from "./parse.js";
import { overlapsRange } from "./timeparse.js";

function termCoverage(terms: string[], text: string): { coverage: number; hits: string[] } {
  if (!terms.length) return { coverage: 0, hits: [] };
  const hay = ` ${text.toLowerCase()} `;
  const hits = terms.filter((t) => hay.includes(t));
  return { coverage: hits.length / terms.length, hits };
}

interface FactDigestRow {
  id: number;
  chunk_id: number;
  path: string;
  text: string;
  date: string;
  subject: string;
  predicate: string;
  object: string;
  status: string;
  confidence: number;
  importance: number;
  event_start?: string;
  event_end?: string;
  mention_date?: string;
  temporal_kind?: string;
}

function factDigestScore(r: FactDigestRow, analysis: QueryAnalysis): number {
  const hay = `${r.text} ${r.object} ${r.predicate} ${r.subject}`;
  const cov = termCoverage(analysis.terms, hay);
  const rare = termCoverage(analysis.rareTerms, hay);
  let score = cov.coverage * 0.46 + rare.coverage * 0.4 + r.importance * 0.08 + r.confidence * 0.06;
  if (r.predicate === "mentioned") score -= 0.16;
  if (r.predicate === "event_mention" && (analysis.type === "count" || analysis.type === "temporal")) score += 0.12;
  if (analysis.cues.preference && /^(favorite:|like|love|enjoy|prefer|hate|dislike)/.test(r.predicate)) score += 0.22;
  if (analysis.type === "update") score += r.status === "active" ? 0.18 : -0.06;
  if (analysis.temporal.explicit) {
    score += overlapsRange(r.event_start ?? r.date, r.event_end ?? r.event_start ?? r.date, analysis.temporal.since, analysis.temporal.until) ? 0.24 : -0.18;
    if (r.temporal_kind === "exact" || r.temporal_kind === "period") score += 0.08;
  }
  if (analysis.cues.numeric && /\b\d+(?:\.\d+)?\b/.test(hay)) score += 0.1;
  return score;
}

/** Compact evidence-cited memory digest across sessions. Raw chunks remain the
 * proof; typed facts expose counts, updates and temporal ordering that would
 * otherwise be scattered across many snippets. */
export function memoryDigest(
  db: EngramDB,
  question: string,
  analysis: QueryAnalysis,
  budgetTokens: number,
  pathPrefix?: string
): { text: string; tokens: number; n: number } {
  if (budgetTokens < 120) return { text: "", tokens: 0, n: 0 };
  let rows: FactDigestRow[] = [];
  try {
    rows = db.db
      .prepare(
        `SELECT f.rowid id,f.chunk_id,c.path,f.text,f.date,f.subject,f.predicate,f.object,f.status,f.confidence,f.importance,
                f.event_start,f.event_end,f.mention_date,f.temporal_kind
         FROM facts f JOIN chunks c ON c.id=f.chunk_id
         ORDER BY f.date DESC LIMIT 8000`
      )
      .all() as FactDigestRow[];
  } catch {
    return { text: "", tokens: 0, n: 0 };
  }
  if (pathPrefix) rows = rows.filter((r) => r.path.startsWith(pathPrefix));
  if (!rows.length) return { text: "", tokens: 0, n: 0 };
  const scored = rows
    .map((r) => ({ r, score: factDigestScore(r, analysis) }))
    .filter((x) => x.score > 0.32)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { text: "", tokens: 0, n: 0 };
  const chronological = analysis.type === "temporal" || analysis.type === "count" || analysis.cues.order;
  const pool = chronological
    ? [...scored].sort((a, b) => (a.r.event_start ?? a.r.date).localeCompare(b.r.event_start ?? b.r.date) || b.score - a.score)
    : scored;
  const maxItems = analysis.type === "count" ? 24 : analysis.type === "temporal" ? 18 : 12;
  const seen = new Set<string>();
  const lines: string[] = [];
  const header = "Extracted memory facts (verify against cited evidence):";
  let used = countTokens(header) + 8;
  for (const { r } of pool) {
    if (lines.length >= maxItems) break;
    const key = `${r.subject}|${r.predicate}|${r.object}|${r.event_start ?? r.date}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const start = r.event_start ?? r.date;
    const end = r.event_end && r.event_end !== start ? `..${r.event_end}` : "";
    const state = r.status === "active" ? "" : ` [${r.status}]`;
    const quote = r.text.length > 170 ? `${r.text.slice(0, 167)}…` : r.text;
    const line = `- [F${lines.length + 1}] ${start}${end} ${r.subject} ${r.predicate}: ${r.object}${state} — “${quote}” (${r.path})`;
    const t = countTokens(line) + 2;
    if (used + t > budgetTokens && lines.length) break;
    if (used + t > budgetTokens) continue;
    used += t;
    lines.push(line);
  }
  if (!lines.length) return { text: "", tokens: 0, n: 0 };
  return { text: `${header}\n${lines.join("\n")}`, tokens: used, n: lines.length };
}
