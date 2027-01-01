import type { ChunkRow, EngramDB } from "./db.js";
import { queryTerms, termInText, type QueryAnalysis } from "./query.js";
import { dialogueTurns, type DialogueTurn } from "./turns.js";

interface Bridge {
  answer: DialogueTurn;
  chunk: ChunkRow;
  phrase: string;
}

/** Resolve a speaker's indirect reference through a second, explicit statement
 * by that speaker. Require a repeated phrase and a value-bearing construction. */
export function attributeBridge(
  db: EngramDB,
  analysis: QueryAnalysis,
  sources: { path: string; snippet: string }[],
  pathPrefix = "",
): Bridge | undefined {
  if (!/^(?:where|who|what|which)\b/i.test(analysis.raw.trim()) ||
      /\b(?:would|could|likely|might|if)\b/i.test(analysis.raw) ||
      analysis.cues.enumeration) return;
  const speakers = new Set(analysis.entities.map(name => name.toLowerCase().replace(/['’]s$/, "")));
  if (analysis.cues.userCentric) speakers.add("user");
  if (!speakers.size) return;
  const terms = analysis.rareTerms.filter(term => !speakers.has(term) && !/^\d/.test(term));
  if (!terms.length) return;

  const lookup = db.db.prepare(`
    SELECT c.* FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid
    WHERE chunks_fts MATCH ? AND substr(c.path, 1, length(?)) = ?
    ORDER BY rank, c.id LIMIT 10
  `);
  const tried = new Set<string>();
  for (const { path, snippet } of sources.slice(0, 6)) {
    for (const anchor of dialogueTurns(snippet)) {
      const speaker = anchor.speaker.toLowerCase();
      if (!speakers.has(speaker) || !terms.some(term => termInText(term, anchor.text.toLowerCase()))) continue;
      const refs = anchor.text.matchAll(/\bmy\s+([a-z]{3,}\s+[a-z]{3,})\b/gi);
      for (const [, ref] of refs) {
        const phrase = ref.toLowerCase().replace(/\s+/g, " ");
        if (queryTerms(phrase).length !== 2) continue;
        const key = JSON.stringify([speaker, phrase]);
        if (tried.has(key)) continue;
        if (tried.size >= 4) return;
        tried.add(key);
        const rows = lookup.all(`"${phrase}"`, pathPrefix, pathPrefix) as ChunkRow[];
        const value = new RegExp(`\\bmy ${phrase}(?:\\s+(?:is|was|called|named)\\s+\\S|,\\s+[A-Z0-9])`);
        for (const chunk of rows) {
          if (chunk.path === path) continue;
          const answer = dialogueTurns(chunk.text).find(turn => turn.speaker.toLowerCase() === speaker &&
            value.test(turn.text.replace(/\bMy\b/g, "my")));
          if (answer && !sources.some(source => source.path === chunk.path && source.snippet.includes(answer.text))) {
            return { answer, chunk, phrase };
          }
        }
      }
    }
  }
}
