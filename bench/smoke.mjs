// CI smoke test: exercises ingest → index → retrieve → answer → judge with a
// deterministic stub LLM (no model downloads, no GPU). Run: node bench/smoke.mjs

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { VaultIndexer, initVault } = await import(join(ROOT, "src/core/index.ts"));
const { recall, search } = await import(join(ROOT, "src/core/retrieve.ts"));

const dir = mkdtempSync(join(tmpdir(), "engram-smoke-"));
const sessions = [
  ["2023-01-05", "user: I just adopted a golden retriever named Biscuit.\nassistant: Congrats! How old is he?"],
  ["2023-02-11", "user: Biscuit turned 2 yesterday. We celebrated at the park.\nassistant: Nice!"],
  ["2023-03-20", "user: I've been reading about transformer architectures for work.\nassistant: Anything specific?"],
];
try {
  mkdirSync(join(dir, "sessions"), { recursive: true });
  for (const [date, body] of sessions) {
    writeFileSync(
      join(dir, "sessions", `${date}.md`),
      `---\ndate: ${date}\ntags: [chat-session]\n---\n\n# Session ${date}\n\n${body}\n`
    );
  }
  initVault(dir);
  const idx = new VaultIndexer(dir);
  const stats = await idx.scan({ embed: false });
  if (stats.indexed !== 3) throw new Error(`expected 3 files indexed, got ${stats.indexed}`);

  const hits = await search(idx.db, "dog breed name", { budgetTokens: 500 });
  if (!hits.length || !hits[0].snippet.includes("Biscuit"))
    throw new Error("search failed to surface the dog fact");

  const t0 = Date.now();
  const ctx = await recall(idx.db, "What kind of dog did I adopt and what is its name?", {
    budgetTokens: 500,
    now: new Date("2023-04-01"),
  });
  const retrievalMs = Date.now() - t0;
  if (!ctx.context.includes("Biscuit") || !ctx.context.includes("golden retriever"))
    throw new Error("recall context missing answer");

  // stub answer/judge: extractive check identical in spirit to the real loop
  const hypothesis = ctx.context.match(/golden retriever named Biscuit/)?.[0] ?? "";
  const correct = hypothesis.length > 0;
  const rec = {
    qid: "smoke-1", type: "single-session-user", correct,
    ctxTokens: ctx.tokensUsed, retrievalMs, nItems: ctx.hits.length,
  };
  console.log("SMOKE", JSON.stringify(rec));
  if (!correct) throw new Error("pipeline produced wrong answer");

  idx.stop();
  rmSync(dir, { recursive: true, force: true });
  console.log("bench smoke: OK");
  process.exit(0);
} catch (e) {
  rmSync(dir, { recursive: true, force: true });
  console.error("bench smoke FAILED:", e);
  process.exit(1);
}
