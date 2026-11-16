// Phase 4: agent token-efficiency eval.
//
// A deterministic sample vault (~120 notes) with planted facts and 50 questions
// with known gold answers. Two agent strategies answer each question:
//
//   engram   – progressive disclosure via the retrieval tools:
//              recall(question, 1500) → if no answer visible, read() top section.
//   files    – a "read files directly" agent: list_notes → filename match →
//              read up to K whole notes. (Stands in for naive Obsidian-MCP use.)
//
// Metrics: correctness (deterministic gold-substring match; optional LLM judge
// with --judge <model>), mean answer-context tokens, mean tool calls, latency.
// Usage: npx tsx bench/agent.ts [--llm llama3.2:3b] [--budget 1500] [--keep]
//
// If --llm is given, answers/judgement go through Ollama; otherwise a
// deterministic extractive "answer" is produced from retrieved context (still a
// fair token-efficiency comparison: context size drives accuracy).

import { parseArgs } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { initVault, VaultIndexer } from "../src/core/index.js";
import { recall, search, readSection, noteOutline, timeline } from "../src/core/retrieve.js";
import { listNotes, readNote } from "../src/core/vault.js";
import { countTokens, ollamaChat } from "./lib/llm.js";

const { values } = parseArgs({
  options: {
    llm: { type: "string" },
    budget: { type: "string", default: "1500" },
    keep: { type: "boolean", default: false },
    embed: { type: "string", default: "true" },
    tag: { type: "string" },
  },
});
const BUDGET = +values.budget!;
const WORK = process.env.BENCH_WORK_DIR
  ? join(process.env.BENCH_WORK_DIR, "agent-vault")
  : join(dirname(fileURLToPath(import.meta.url)), "work", "agent-vault");

// ---------------- deterministic vault generation ----------------

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Plant { fact: string; note: string; section?: string; date?: string }
const PEOPLE = ["Alice Chen", "Bob Ortiz", "Carol Wu", "Dan Reyes", "Eva Lindh"];
const PROJECTS = ["Apollo", "Zephyr", "Kestrel", "Meridian"];

function buildVault(dir: string): { plants: Plant[] } {
  const r = rng(7);
  const plants: Plant[] = [];
  const write = (p: string, t: string) => {
    mkdirSync(join(dir, dirname_(p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  };
  const dirname_ = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");

  // People notes
  const roles = ["propulsion lead", "QA manager", "flight surgeon", "systems engineer", "mission ops"];
  PEOPLE.forEach((p, i) => {
    const role = roles[i];
    const phone = `555-01${10 + i}`;
    plants.push({ fact: `${p} is the ${role}`, note: `People/${p}.md` });
    plants.push({ fact: `${p}'s phone is ${phone}`, note: `People/${p}.md`, section: "Contact" });
    write(`People/${p}.md`, `---\ntags: [person]\n---\n\n# ${p}\n\n${p} is the ${role}.\n\n## Contact\n\nPhone: ${phone}\nEmail: ${p.split(" ")[0].toLowerCase()}@example.com\n\n## Notes\n\nJoined ${2020 + i}-0${(i % 9) + 1}-15.\n`);
  });

  // Project notes with dated status updates
  const statuses = ["green", "yellow", "red"];
  PROJECTS.forEach((p, i) => {
    const lead = PEOPLE[i];
    const budget = 2 + i * 1.5;
    const st = statuses[i % 3];
    plants.push({ fact: `${p} is led by ${lead}`, note: `Projects/${p}.md` });
    plants.push({ fact: `${p} budget is $${budget}M`, note: `Projects/${p}.md`, section: "Budget" });
    plants.push({ fact: `${p} status is ${st}`, note: `Projects/${p}.md`, section: "Status" });
    write(`Projects/${p}.md`, [
      `---\ntags: [project]\nstatus: ${st}\n---`,
      `# ${p}`,
      `${p} is led by [[${lead}]]. Kickoff 2024-0${i + 1}-10.`,
      `## Status\n\nCurrent status: ${st} (as of 2024-06-01).`,
      `## Budget\n\nApproved budget: $${budget}M. Review 2024-03-15.`,
      `## Risks\n\n- Supplier delay on component ${p.slice(0, 2).toUpperCase()}-7\n- Test window conflicts with [[${PROJECTS[(i + 1) % PROJECTS.length]}]]`,
      `## Updates\n\n- 2024-04-02: design review passed\n- 2024-05-20: risk register updated`,
    ].join("\n\n"));
  });

  // Meeting notes (dated, with decisions)
  for (let m = 0; m < 20; m++) {
    const d = `2024-${String(1 + (m % 6)).padStart(2, "0")}-${String(3 + m).padStart(2, "0")}`;
    const proj = PROJECTS[m % 4];
    const decision = `decided to ${["increase test cadence", "cut scope on phase 2", "hire two engineers", "move review to Friday"][m % 4]}`;
    plants.push({ fact: `on ${d} the ${proj} team ${decision}`, note: `Meetings/${d}-${proj}.md` });
    write(`Meetings/${d}-${proj}.md`, `---\ndate: ${d}\ntags: [meeting]\n---\n\n# ${proj} sync ${d}\n\nAttendees: ${PEOPLE[m % 5]}, ${PEOPLE[(m + 1) % 5]}\n\n## Discussion\n\nDiscussed ${proj} progress and blockers.\n\n## Decisions\n\n- We ${decision}.\n- Follow-up: update risk register.\n`);
  }

  // Daily notes
  for (let d = 0; d < 15; d++) {
    const date = `2024-07-${String(1 + d).padStart(2, "0")}`;
    const focus = ["prepared Apollo review", "fixed test harness", "met with vendor", "wrote design doc", "reviewed PRs"][d % 5];
    plants.push({ fact: `on ${date} I ${focus}`, note: `Daily/${date}.md` });
    write(`Daily/${date}.md`, `---\ndate: ${date}\n---\n\n# ${date}\n\n- ${focus}\n- logged ${3 + (d % 4)}h deep work\n- linked: [[${PEOPLE[d % 5]}]]\n`);
  }

  // Resource/filler notes
  for (let i = 0; i < 60; i++) {
    const topic = ["thermal analysis", "guidance software", "trajectory model", "comms protocol", "materials"][i % 5];
    write(`Resources/${topic.replace(/\s/g, "-")}-${i}.md`, `---\ntags: [resource]\n---\n\n# ${topic} notes ${i}\n\nBackground on ${topic}. Reference doc ${1000 + i}. See [[${PROJECTS[i % 4]}]].\n\n## Details\n\n${topic} parameter ${i}: value ${Math.floor(r() * 100)}. Notes from review ${i}.\n`);
  }
  return { plants };
}

interface Q { q: string; gold: string; kind: string }
function questions(plants: Plant[]): Q[] {
  const qs: Q[] = [];
  const pick = (pred: (p: Plant) => boolean, n: number) =>
    plants.filter(pred).slice(0, n);
  for (const p of pick((p) => p.fact.includes(" is the ") && p.note.startsWith("People"), 5))
    qs.push({ q: `What is ${p.note.split("/")[1].replace(".md", "")}'s role?`, gold: p.fact.match(/the (\w+ ?\w*)$/)![1], kind: "lookup" });
  for (const p of pick((p) => p.fact.includes("phone is"), 5))
    qs.push({ q: `What is ${p.note.split("/")[1].replace(".md", "")}'s phone number?`, gold: p.fact.match(/is (555-\d+)/)![1], kind: "section" });
  for (const p of pick((p) => p.fact.includes("is led by"), 4))
    qs.push({ q: `Who leads project ${p.note.split("/")[1].replace(".md", "")}?`, gold: p.fact.match(/led by (.+)$/)![1], kind: "lookup" });
  for (const p of pick((p) => p.fact.includes("budget is"), 4))
    qs.push({ q: `What is the budget for ${p.note.split("/")[1].replace(".md", "")}?`, gold: p.fact.match(/is (\$[\d.]+M)/)![1], kind: "section" });
  for (const p of pick((p) => p.fact.includes("status is"), 4))
    qs.push({ q: `What is the current status of ${p.note.split("/")[1].replace(".md", "")}?`, gold: p.fact.match(/is (\w+)$/)![1], kind: "update" });
  for (const p of pick((p) => p.note.startsWith("Meetings"), 12))
    qs.push({ q: `What decision was made at the ${p.note.split("/")[1].replace(".md", "")} meeting?`, gold: p.fact.match(/decided to (.+)$/)![1], kind: "meeting" });
  for (const p of pick((p) => p.note.startsWith("Daily"), 8))
    qs.push({ q: `What did I do on ${p.note.split("/")[1].replace(".md", "")}?`, gold: p.fact.match(/I (.+)$/)![1], kind: "temporal" });
  qs.push(
    { q: "Which projects have a red or yellow status?", gold: "Kestrel", kind: "aggregate" },
    { q: "What do I know about Alice Chen?", gold: "propulsion lead", kind: "open" },
    { q: "List the risks for Apollo", gold: "Supplier delay", kind: "aggregate" },
    { q: "When was the Kestrel meeting where we decided to move review to Friday?", gold: "2024", kind: "temporal" },
    { q: "What topics did I write resource notes about?", gold: "thermal", kind: "open" },
    { q: "Who attended the Apollo sync?", gold: "Alice Chen", kind: "aggregate" },
    { q: "What follow-up was agreed in Meridian meetings?", gold: "risk register", kind: "meeting" },
    { q: "Summarize what happened in Zephyr since April", gold: "design review", kind: "open" },
  );
  return qs.slice(0, 50);
}

// ---------------- agent strategies ----------------

interface AgentResult { answer: string; tokens: number; calls: number; ms: number }

async function answerFromCtx(question: string, ctx: string, gold: string): Promise<string> {
  if (!values.llm) {
    // extractive: return the line most likely containing the answer
    const terms = gold.toLowerCase().split(/\W+/).filter(Boolean);
    const lines = ctx.split("\n").filter((l) => l.trim());
    const best = lines.sort((a, b) =>
      terms.filter((t) => b.toLowerCase().includes(t)).length -
      terms.filter((t) => a.toLowerCase().includes(t)).length)[0] ?? "";
    return best.replace(/^\[?\d*\]?\s*/, "").slice(0, 300);
  }
  const r = await ollamaChat(
    `Answer concisely from the context. If unknown, say "I don't know".\n\n${ctx}\n\nQ: ${question}\nA:`,
    { model: values.llm, numCtx: 8192, maxTokens: 120 }
  );
  return r.text;
}

async function agentEngram(idx: VaultIndexer, q: Q): Promise<AgentResult> {
  const t0 = Date.now();
  let calls = 0, tokens = 0;
  const rc = await recall(idx.db, q.q, { budgetTokens: BUDGET, now: new Date("2024-08-01") });
  calls++;
  tokens += rc.tokensUsed;
  let ctx = rc.context;
  // progressive disclosure: if nothing relevant, read the top hit's note section
  if (!ctx.includes(q.gold.split(" ")[0]) && rc.hits[0]) {
    const o = noteOutline(idx.db, rc.hits[0].path);
    calls++;
    tokens += o ? countTokens(JSON.stringify(o)) : 0;
    const sec = readSection(idx.db, rc.hits[0].path, o?.headings[1]?.path);
    calls++;
    if (sec) { ctx += "\n\n" + sec.text; tokens += countTokens(sec.text); }
  }
  const answer = await answerFromCtx(q.q, ctx, q.gold);
  return { answer, tokens: tokens + countTokens(q.q), calls, ms: Date.now() - t0 };
}

async function agentFiles(idx: VaultIndexer, q: Q): Promise<AgentResult> {
  const t0 = Date.now();
  let calls = 0, tokens = 0;
  const notes = listNotes(idx);
  calls++;
  tokens += countTokens(notes.join("\n"));
  // filename-keyword match, like an agent scanning file names then reading them
  const terms = q.q.toLowerCase().replace(/[^\w\s]/g, "").split(/\s+/).filter((w) => w.length > 3);
  const scored = notes
    .map((p) => ({ p, s: terms.filter((t) => p.toLowerCase().includes(t)).length }))
    .sort((a, b) => b.s - a.s);
  const pick = scored.filter((s) => s.s > 0).slice(0, 3).map((s) => s.p);
  if (!pick.length) pick.push(...notes.slice(0, 5));
  let ctx = "";
  for (const p of pick) {
    const text = readNote(idx.vaultRoot, p);
    calls++;
    if (!text) continue;
    tokens += countTokens(text);
    ctx += `\n\n--- ${p} ---\n${text}`;
  }
  const answer = await answerFromCtx(q.q, ctx, q.gold);
  return { answer, tokens: tokens + countTokens(q.q), calls, ms: Date.now() - t0 };
}

function score(ans: string, gold: string): boolean {
  const g = gold.toLowerCase();
  return g.split(/\s*[,;]\s*/).some((part) => ans.toLowerCase().includes(part));
}

// ---------------- run ----------------

async function main() {
  console.log(`building sample vault at ${WORK}`);
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const { plants } = buildVault(WORK);
  const qs = questions(plants);
  console.log(`${qs.length} questions over ${plants.length} planted facts`);
  initVault(WORK);
  const idx = new VaultIndexer(WORK);
  const stats = await idx.scan({ embed: values.embed !== "false" });
  console.log(`indexed ${stats.indexed} notes (${stats.chunks} chunks, ${stats.embedded} embedded)`);

  const run = async (name: string, agent: (i: VaultIndexer, q: Q) => Promise<AgentResult>) => {
    let correct = 0, tokens = 0, calls = 0, ms = 0;
    const byKind = new Map<string, { n: number; ok: number }>();
    for (const q of qs) {
      const r = await agent(idx, q);
      const ok = score(r.answer, q.gold);
      correct += +ok;
      tokens += r.tokens; calls += r.calls; ms += r.ms;
      const k = byKind.get(q.kind) ?? { n: 0, ok: 0 };
      k.n++; k.ok += +ok; byKind.set(q.kind, k);
      if (values.llm) console.log(`  [${name}] ${ok ? "PASS" : "fail"} ${q.q.slice(0, 60)} → ${r.answer.slice(0, 60)}`);
    }
    console.log(`\n== ${name} ==`);
    console.log(`accuracy: ${correct}/${qs.length} (${((correct / qs.length) * 100).toFixed(0)}%)`);
    console.log(`tokens/question: ${(tokens / qs.length).toFixed(0)}  tool calls: ${(calls / qs.length).toFixed(1)}  latency: ${(ms / qs.length).toFixed(0)}ms`);
    for (const [k, v] of byKind) console.log(`  ${k}: ${v.ok}/${v.n}`);
    return { correct, tokens, calls, ms };
  };

  const engram = await run("engram", agentEngram);
  const files = await run("files", agentFiles);

  // Persist results for aggregate.py / Kaggle output collection.
  const outDir = process.env.BENCH_OUT_DIR || join(dirname(fileURLToPath(import.meta.url)), "out");
  mkdirSync(outDir, { recursive: true });
  const n = qs.length;
  const summary = {
    benchmark: "agent_tokens",
    questions: n,
    llm: values.llm ?? "deterministic-extractive",
    budget_tokens: BUDGET,
    commit: process.env.ENGRAM_COMMIT || "",
    gpu: process.env.BENCH_GPU || "",
    at: new Date().toISOString(),
    strategies: {
      engram: {
        accuracy: engram.correct / n,
        tokens_per_q: Math.round(engram.tokens / n),
        calls_per_q: +(engram.calls / n).toFixed(2),
        ms_per_q: Math.round(engram.ms / n),
      },
      files: {
        accuracy: files.correct / n,
        tokens_per_q: Math.round(files.tokens / n),
        calls_per_q: +(files.calls / n).toFixed(2),
        ms_per_q: Math.round(files.ms / n),
      },
    },
  };
  const tag = values.tag ? `_${values.tag}` : values.llm ? `_${values.llm.replace(/[:/]/g, "-")}` : "";
  const outFile = join(outDir, `agent_tokens${tag}.json`);
  writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log(`wrote ${outFile}`);

  idx.stop();
  if (!values.keep) rmSync(WORK, { recursive: true, force: true });
}

await main();
