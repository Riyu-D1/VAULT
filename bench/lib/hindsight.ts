import { randomUUID } from "node:crypto";
import { countTokens } from "./llm.js";
import type { CtxResult } from "./systems.js";

function packResults(results: { text: string }[], budget: number) {
  let context = "";
  let nItems = 0;
  for (const { text } of results) {
    if (!text) continue;
    const next = context ? `${context}\n${text}` : text;
    if (countTokens(next) > budget) continue;
    context = next;
    nItems++;
  }
  return { context, nItems };
}

export async function hindsightRecall(endpoint: string, id: string, query: string, sessions: { content: string; date: string }[], budget: number): Promise<CtxResult> {
  const bank = `bench-${randomUUID()}-${id.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 12)}`;
  const base = `${endpoint}/v1/default/banks/${bank}/memories`;
  const t0 = Date.now();
  async function post(path: string, body: object) {
    const r = await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(600_000),
    });
    if (!r.ok) throw new Error(`Hindsight ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r;
  }
  await post("", { items: sessions.map(({ content, date }) => ({
    content, timestamp: date ? new Date(date).toISOString() : undefined,
  })), async: false });
  const r = await post("/recall", { query, max_tokens: budget, budget: "mid" });
  const j = await r.json() as { results?: { text: string }[] };
  const { context, nItems } = packResults(j.results ?? [], budget);
  return { context, tokens: countTokens(context), ms: Date.now() - t0, nItems };
}
