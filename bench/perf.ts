// Vault-scale performance report. Usage:
//   npx tsx bench/perf.ts [--notes 50000] [--dir /tmp/engram-perf] [--keep]
// Generates a synthetic vault of N markdown notes, then measures:
//   indexing time (cold + incremental no-op), peak RSS, p50/p95 query latency.
// With --keep the generated vault is left on disk for inspection.

import { parseArgs } from "node:util";
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { initVault, VaultIndexer } from "../src/core/index.js";
import { search, recall, related } from "../src/core/retrieve.js";

const { values } = parseArgs({
  options: {
    notes: { type: "string", default: "50000" },
    dir: { type: "string", default: "/tmp/engram-perf-vault" },
    keep: { type: "boolean", default: false },
    embed: { type: "string", default: "true" },
  },
});

const N = +values.notes!;
const DIR = values.dir!;

const TOPICS = [
  ["Projects", "project", ["roadmap", "budget review", "launch", "retro", "migration", "incident", "hiring"]],
  ["People", "person", ["one-on-one", "feedback", "goals", "onboarding", "review"]],
  ["Areas", "area", ["health", "finance", "reading", "travel", "home"]],
  ["Daily", "daily", ["standup", "focus", "notes", "gratitude"]],
  ["Resources", "resource", ["snippet", "paper", "link", "recipe", "quote"]],
] as const;

const WORDS = (
  "alpha beta gamma delta omega sprint deploy review budget hiring test incident latency memory cache " +
  "server client database schema vector search graph temporal entity relation summary design engine " +
  "rocket engine nozzle coating budget timeline risk kickoff review meeting decision action item"
).split(" ");

function rand(seed: number) {
  // mulberry32 — deterministic vault contents
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function noteText(i: number, rng: () => number): { path: string; text: string; links: string[] } {
  const [dir, kind, tags] = TOPICS[i % TOPICS.length];
  const n = Math.floor(i / TOPICS.length);
  const name = `${kind}-${String(n).padStart(6, "0")}`;
  const path = `${dir}/${name}.md`;
  const links: string[] = [];
  for (let k = 0; k < 3; k++) {
    const j = Math.floor(rng() * N);
    const [d2, k2] = TOPICS[j % TOPICS.length];
    links.push(`${k2}-${String(Math.floor(j / TOPICS.length)).padStart(6, "0")}`);
  }
  const tag = tags[Math.floor(rng() * tags.length)];
  const date = `2024-${String(1 + (n % 12)).padStart(2, "0")}-${String(1 + Math.floor(rng() * 28)).padStart(2, "0")}`;
  const words = Array.from({ length: 40 + Math.floor(rng() * 160) }, () => WORDS[Math.floor(rng() * WORDS.length)]).join(" ");
  const text = [
    `---\ndate: ${date}\ntags: [${tag}, ${kind}]\nstatus: ${rng() > 0.5 ? "active" : "done"}\n---`,
    `# ${name}`,
    `Note about ${tag} for ${kind} number ${n}. Mentions ${links.map((l) => `[[${l}]]`).join(", ")}.`,
    `## Details\n\n${words}.`,
    `## Log\n\n- ${date}: updated ${kind} entry with ${tag} notes.\n- Reviewed [[${links[0]}]] and [[${links[1]}]].`,
  ].join("\n\n");
  return { path, text, links };
}

async function main() {
  console.log(`== engram perf: ${N} notes @ ${DIR} ==`);
  const gen0 = performance.now();
  if (existsSync(DIR)) rmSync(DIR, { recursive: true, force: true });
  const rng = rand(42);
  for (const [d] of TOPICS) mkdirSync(join(DIR, d), { recursive: true });
  for (let i = 0; i < N; i++) {
    const { path, text } = noteText(i, rng);
    writeFileSync(join(DIR, path), text);
    if (i % 10000 === 0 && i) console.log(`  generated ${i}`);
  }
  const genMs = performance.now() - gen0;
  console.log(`generate: ${N} files in ${(genMs / 1000).toFixed(1)}s`);

  initVault(DIR);
  const idx = new VaultIndexer(DIR);
  const mem = () => process.memoryUsage().rss / 1e9;
  const m0 = mem();
  const t0 = performance.now();
  const stats = await idx.scan({ embed: values.embed !== "false" });
  const indexMs = performance.now() - t0;
  const mAfterIndex = mem();
  console.log(
    `cold index: ${(indexMs / 1000).toFixed(1)}s — ${stats.indexed} files, ${stats.chunks} chunks, ${stats.embedded} embedded`
  );
  console.log(`rss: before ${m0.toFixed(2)}GB → after index ${mAfterIndex.toFixed(2)}GB`);

  const t1 = performance.now();
  const s2 = await idx.scan({ embed: false });
  console.log(`incremental no-op rescan: ${(performance.now() - t1).toFixed(0)}ms (${s2.skipped} skipped)`);

  const nFiles = readdirSync(join(DIR, "Projects")).length;

  // query latency
  const queries = [
    "rocket engine budget review",
    "hiring goals onboarding",
    "incident latency database",
    "travel reading list",
    "what changed in project alpha since February",
    "who leads the nozzle coating work",
    "temporal relation entity memory",
    "gratitude standup focus",
  ];
  const lat: number[] = [];
  for (let rep = 0; rep < 3; rep++) {
    for (const q of queries) {
      const t = performance.now();
      await search(idx.db, q, { budgetTokens: 1500 });
      lat.push(performance.now() - t);
    }
  }
  lat.sort((a, b) => a - b);
  const p = (x: number) => lat[Math.floor(x * lat.length)];
  console.log(
    `search latency (${lat.length} runs): p50 ${p(0.5).toFixed(1)}ms p95 ${p(0.95).toFixed(1)}ms p99 ${p(0.99).toFixed(1)}ms`
  );
  const rt = performance.now();
  const rr = await recall(idx.db, "summarize project status and risks", { budgetTokens: 2048 });
  console.log(`recall: ${(performance.now() - rt).toFixed(1)}ms → ${rr.tokensUsed} tokens, ${rr.hits.length} hits`);
  const rl = performance.now();
  related(idx.db, `Projects/project-000001.md`);
  console.log(`related: ${(performance.now() - rl).toFixed(1)}ms`);
  console.log(`files in Projects/: ${nFiles}; rss now ${mem().toFixed(2)}GB`);

  idx.stop();
  if (!values.keep) rmSync(DIR, { recursive: true, force: true });
  else console.log(`vault kept at ${DIR}`);
}

await main();
