import { countTokens } from "./parse.js";
import { termCoverage } from "./query.js";
import { dialogueTurns, renderTurn } from "./turns.js";

/** Keep dialogue in source order and reserve room for an anchor's neighbors. */
export function packDialogue(
  text: string,
  terms: string[],
  maxTokens: number,
  speakerScore: (speaker: string, text: string) => number,
): string | undefined {
  const turns = dialogueTurns(text);
  if (!turns.length) return;
  const ranked = turns.map((turn, index) => ({
    index,
    score: termCoverage(terms, turn.text).coverage + speakerScore(turn.speaker, turn.text),
  })).sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = new Map<number, string>();
  const render = () => [...chosen.entries()].sort(([a], [b]) => a - b).map(([, line]) => line).join("\n\n");
  const add = (index: number, cap: number) => {
    if (chosen.has(index) || !turns[index] || cap <= 0) return;
    const turn = turns[index];
    let body = turn.text;
    let line = renderTurn(turn);
    while (body.length > 1 && countTokens(line) > cap) {
      body = body.slice(0, Math.floor(body.length * 0.8)).trimEnd();
      line = renderTurn({ ...turn, text: body + "…" });
    }
    if (!body || countTokens(line) > cap) return;
    chosen.set(index, line);
    if (countTokens(render()) > maxTokens) chosen.delete(index);
  };
  const first = ranked[0].index;
  const cap = Math.max(16, Math.floor(maxTokens * 0.48));
  add(first, cap);
  // Pronouns and questions often resolve in an adjacent speaker's turn.
  add(first + 1, Math.floor(maxTokens * 0.22));
  add(first - 1, Math.floor(maxTokens * 0.19));
  for (const { index, score } of ranked) {
    if (score <= 0) break;
    add(index, Math.min(cap, maxTokens - countTokens(render()) - 2));
  }
  return render() || undefined;
}
