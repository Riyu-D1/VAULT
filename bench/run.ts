import { createHash } from "node:crypto";
import { hindsightRecall } from "./lib/hindsight.js";
import { prepareRun, sampleStrata } from "./lib/runs.js";
import { deliveredEvidence, deliveredLmeEvidence } from "./lib/evidence.js";
// Benchmark runner. Usage:
//   npx tsx bench/run.ts --dataset lme_s --system engram --budget 3000 \
//       --answer qwen2.5:7b --judge qwen2.5:7b --stride 5 [--limit 20] [--resume]
//
// Datasets: lme_s | lme_oracle | locomo
// Systems:  engram | engram-bm25 | engram-vec | naive-rag | naive-fts |
//           fullctx | oracle | hindsight
//
// Output: bench/out/<run>.jsonl (one line/question, resumable) + summary print.

import { parseArgs } from "node:util";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { VaultIndexer } from "../src/core/index.js";
import { loadLongMemEval, loadLocomo, lmeDate, locomoSessions } from "./lib/datasets.js";
import type { LmeItem, LocomoConv } from "./lib/datasets.js";
import { vaultFromLme, vaultFromLocomo, indexVault, lmeTurnId, lmeGoldOpaqueIds, renderLocomoTurn } from "./lib/ingest.js";
import {
  lmeAnswerPrompt,
  lmeJudgePrompt,
  locomoAnswerPrompt,
  locomoJudgePrompt,
  f1,
  judge,
} from "./lib/judge.js";
import { ollamaChat, countTokens } from "./lib/llm.js";
import { SYSTEMS, type CtxResult } from "./lib/systems.js";
import { loadLmeDev100Ids, loadLmeDev60Ids, loadLocomoDev50Ids } from "./lib/devsubsets.js";

const BENCH = dirname(fileURLToPath(import.meta.url));
// BENCH_WORK_DIR / BENCH_OUT_DIR redirect scratch vaults + results so a cloned
// repo on Kaggle can checkpoint straight into /kaggle/working.
const WORK = process.env.BENCH_WORK_DIR || join(BENCH, "work");
const OUT = process.env.BENCH_OUT_DIR || join(BENCH, "out");

const { values: args } = parseArgs({
  options: {
    dataset: { type: "string", default: "lme_s" },
    system: { type: "string", default: "engram" },
    budget: { type: "string", default: "3000" },
    answer: { type: "string", default: "qwen2.5:7b" },
    judge: { type: "string", default: "qwen2.5:7b" },
    stride: { type: "string", default: "1" },
    offset: { type: "string", default: "0" },
    limit: { type: "string" },
    // --subset N: first N questions (stride 1) — quick smoke runs on Kaggle/CI.
    subset: { type: "string" },
    conversation: { type: "string" },
    dev: { type: "boolean", default: false },
    lmeSplit: { type: "string", default: "" },
    concurrency: { type: "string", default: "1" },
    resume: { type: "boolean", default: true },
    "no-resume": { type: "boolean", default: false },
    tag: { type: "string" },
  },
});

const budget = +args.budget!;
const stride = +args.stride!;
const offset = +args.offset!;
const limit = args.subset ? +args.subset : args.limit ? +args.limit : Infinity;
const runName = args.tag ?? `${args.dataset}_${args.system}_b${budget}_${args.answer!.replace(/[:/]/g, "-")}`;
const outFile = join(OUT, `${runName}.jsonl`);
const concurrency = Math.max(1, +args.concurrency! || 1);

/** Small worker pool: questions are independent, and the local OpenAI-compatible
 * servers batch concurrent requests far better than they process them strictly
 * one at a time. Results are still appended one JSON object per line. */
const deadlineMs = Number(process.env.BENCH_DEADLINE_EPOCH || 0) * 1000;
function pastDeadline(): boolean {
  return deadlineMs > 0 && Date.now() >= deadlineMs;
}

async function runPool<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length && !pastDeadline()) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
  if (next < items.length) console.log(`deadline reached: ${items.length - next} questions left for resume`);
}

interface Rec {
  qid: string;
  error?: string;
  evidence?: ReturnType<typeof deliveredEvidence> | ReturnType<typeof deliveredLmeEvidence>;
  dataset?: string;
  type: string;
  correct: boolean;
  f1: number;
  hypothesis: string;
  answer: string;
  ctxTokens: number;
  promptTokens: number;
  retrievalMs: number;
  answerMs: number;
  nItems: number;
}

function doneIds(): Set<string> {
  const s = new Set<string>();
  if (!args["no-resume"] && args.resume && existsSync(outFile)) {
    for (const line of readFileSync(outFile, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        s.add(JSON.parse(line).qid);
      } catch {
        /* partial line */
      }
    }
  }
  return s;
}

function record(rec: Rec) {
  rec.dataset = args.dataset;
  appendFileSync(outFile, JSON.stringify(rec) + "\n");
}

async function withVault<T>(dir: string, embed: boolean, fn: (idx: VaultIndexer) => Promise<T>): Promise<T> {
  const idx = await indexVault(dir, embed);
  try {
    return await fn(idx);
  } finally {
    idx.stop();
    if (process.env.BENCH_REUSE_VAULTS !== "1") rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------- LongMemEval ----------------

function lmeContextText(item: LmeItem, mode: "full" | "oracle"): string {
  const parts: string[] = [];
  item.haystack_sessions.forEach((session, i) => {
    const sid = item.haystack_session_ids[i];
    if (mode === "oracle" && !item.answer_session_ids.includes(sid)) return;
    const date = item.haystack_dates[i];
    const body = session.map((t, j) => `**${t.role}** (${lmeTurnId(i, j)}): ${t.content}`).join("\n");
    parts.push(`Session Date: ${date}\n${body}`);
  });
  return parts.join("\n\n");
}

async function runLme() {
  const data = loadLongMemEval(args.dataset === "lme_oracle" ? "oracle" : "s");
  const done = doneIds();
  const devIds = args.dev ? loadLmeDev100Ids() : null;
  let source = devIds ? data.filter((it) => devIds.has(it.question_id)) : data;
  if (!devIds && args.lmeSplit === "dev") {
    const ids = loadLmeDev60Ids();
    source = data.filter((it) => ids.has(it.question_id));
  } else if (!devIds && args.lmeSplit === "holdout") {
    source = data.filter((_, i) => i % 5 === 0);
  }
  const items = source.filter((_, i) => (i + offset) % stride === 0).slice(0, limit);
  const todo = items.filter((it) => !done.has(it.question_id));
  console.log(`[${runName}] ${todo.length} questions to run (of ${items.length} selected)`);
  const system = SYSTEMS[args.system!];
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });

  let n = 0;
  const started = Date.now();
  await runPool(todo, async (item) => {
    const t0 = Date.now();
    const isAbs = item.question_id.endsWith("_abs");
    const now = lmeDate(item.question_date);
    try {
      if (args.system === "fullctx" || args.system === "oracle" || args.system === "hindsight") {
        await runLmeExternal(item, now, isAbs);
      } else {
        if (!system.needsIndex) {
          const ctx = await system.getContext(null, item.question, {
            now,
            questionDate: item.question_date,
            budgetTokens: budget,
            lmeItem: item,
            workDir: WORK,
          });
          await answerAndJudge(item, now, isAbs, ctx);
        } else {
          const dir = vaultFromLme(WORK, item);
          // naive-fts and bm25 ablation never touch vectors — skip embeddings
          const needsVec = !["naive-fts", "engram-bm25"].includes(args.system!);
          await withVault(dir, needsVec, async (idx) => {
            const ctx = await system.getContext(idx, item.question, {
              now,
              questionDate: item.question_date,
              budgetTokens: budget,
              lmeItem: item,
              workDir: WORK,
            });
            await answerAndJudge(item, now, isAbs, ctx);
          });
        }
      }
    } catch (e) {
      record({
        qid: item.question_id,
        type: item.question_type,
        correct: false,
        f1: 0,
        error: String(e),
        hypothesis: `ERROR: ${String(e).slice(0, 200)}`,
        answer: item.answer,
        ctxTokens: 0,
        promptTokens: 0,
        retrievalMs: 0,
        answerMs: 0,
        nItems: 0,
      });
      console.error(`  ${item.question_id}: ${String(e).slice(0, 160)}`);
    }
    n++;
    if (n % 5 === 0 || n === todo.length) {
      console.log(`  [${n}/${todo.length}] elapsed ${Math.round((Date.now() - started) / 1000)}s total, ${Math.round((Date.now() - t0) / 1000)}s last`);
    }
  });
}

function fullContextTokenCap(): number {
  // vLLM rejects prompts above --max-model-len. The full-context baseline must
  // therefore track the actually started server's context window rather than
  // blindly sending 24k tokens (which produced all-ERROR rows with ctxTokens=0
  // on the 32B/2xT4 Kaggle configuration).
  const configured = Number(process.env.BENCH_FULLCTX_TOKENS || 24000);
  const serverCtx = Number(process.env.BENCH_EFFECTIVE_MAX_CTX || 0);
  const reserve = Number(process.env.BENCH_FULLCTX_RESERVE_TOKENS || 1536);
  if (!serverCtx) return configured;
  return Math.max(1024, Math.min(configured, serverCtx - reserve));
}

async function runLmeExternal(item: LmeItem, now: Date, isAbs: boolean) {
  let ctx: CtxResult;
  if (args.system === "fullctx") {
    const t0 = Date.now();
    const text = lmeContextText(item, args.dataset === "lme_oracle" ? "oracle" : "full");
    const trimmed = trimToBudget(text, fullContextTokenCap());
    ctx = { context: trimmed, tokens: countTokens(trimmed), ms: Date.now() - t0 };
  } else if (args.system === "oracle") {
    const t0 = Date.now();
    const text = lmeContextText(item, "oracle");
    const trimmed = trimToBudget(text, fullContextTokenCap());
    ctx = { context: trimmed, tokens: countTokens(trimmed), ms: Date.now() - t0 };
  } else {
    // hindsight REST
    ctx = await hindsightCtx(item, budget);
  }
  await answerAndJudge(item, now, isAbs, ctx);
}

function tailWithinBudget(text: string, maxTokens: number): string {
  if (countTokens(text) <= maxTokens) return text;
  let lo = 0;
  let hi = text.length;
  let best = "";
  while (lo <= hi) {
    const chars = Math.floor((lo + hi) / 2);
    const candidate = text.slice(text.length - chars);
    if (countTokens(candidate) <= maxTokens) {
      best = candidate;
      lo = chars + 1;
    } else {
      hi = chars - 1;
    }
  }
  return best;
}

function trimToBudget(text: string, maxTokens: number): string {
  if (countTokens(text) <= maxTokens) return text;
  const sessions = text
    .split("\n\nSession Date: ")
    .map((part, i) => (i === 0 ? part : `Session Date: ${part}`));
  const kept: string[] = [];
  let used = 0;
  for (let i = sessions.length - 1; i >= 0; i--) {
    const joiner = kept.length ? 2 : 0;
    const cost = countTokens(sessions[i]) + joiner;
    if (used + cost <= maxTokens) {
      kept.unshift(sessions[i]);
      used += cost;
      continue;
    }
    if (!kept.length) return tailWithinBudget(sessions[i], maxTokens);
    break;
  }
  return kept.join("\n\n");
}

// Hindsight REST adapter: one memory bank per question, retain each session,
// then recall(question) under the same token budget.
const HINDSIGHT = process.env.HINDSIGHT_URL || "http://localhost:8888";
async function hindsightCtx(item: LmeItem, budget: number): Promise<CtxResult> {
  return hindsightRecall(HINDSIGHT, item.question_id, item.question, item.haystack_sessions.map((session, i) => ({
    content: session.map((t, j) => `**${t.role}** (${lmeTurnId(i, j)}): ${t.content}`).join("\n"),
    date: lmeDate(item.haystack_dates[i]).toISOString(),
  })), budget);
}



async function answerAndJudge(item: LmeItem, now: Date, isAbs: boolean, ctx: CtxResult) {
  const prompt = lmeAnswerPrompt(ctx.context, item.question_date, item.question);
  const ans = await ollamaChat(prompt, {
    model: args.answer!,
    numCtx: Math.max(2048, Math.min(40960, ctx.tokens + 1024)),
    maxTokens: 512,
  });
  const jp = lmeJudgePrompt(item.question_type, item.question, String(item.answer), ans.text, isAbs);
  const jr = await judge(jp, args.judge!);
  const f = f1(ans.text, String(item.answer));
  record({
    qid: item.question_id,
    type: item.question_type + (isAbs ? "/abs" : ""),
    evidence: deliveredLmeEvidence(ctx.context, lmeGoldOpaqueIds(item), item.haystack_sessions.flatMap((session, i) =>
      session.flatMap((turn, j) => turn.has_answer === true ? [lmeTurnId(i, j)] : []))),
    correct: jr.correct,
    f1: +f.toFixed(3),
    hypothesis: ans.text.slice(0, 2000),
    answer: String(item.answer).slice(0, 1000),
    ctxTokens: ctx.tokens,
    promptTokens: ans.promptTokens,
    retrievalMs: ctx.ms,
    answerMs: ans.ms,
    nItems: ctx.nItems ?? 0,
  });
  console.log(
    `  ${item.question_id} ${jr.correct ? "PASS" : "fail"} ctx=${ctx.tokens}t ret=${ctx.ms}ms ans=${ans.ms}ms`
  );
}

// ---------------- LoCoMo ----------------

async function runLocomo() {
  const convs = loadLocomo();
  const done = doneIds();
  const system = SYSTEMS[args.system!]!;
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });

  const devIds = args.dev ? loadLocomoDev50Ids() : null;
  const eligible = convs.filter(conv => !args.conversation || conv.sample_id === args.conversation)
    .flatMap(conv => conv.qa.map((qa, idx) => ({ conv, qa, idx }))
      .filter(({ qa, idx }) => qa.category >= 1 && qa.category <= 4 && qa.answer != null
        && (!devIds || devIds.has(`${conv.sample_id}#${idx}`))))
    .filter((_, i) => (i + offset) % stride === 0);
  const selected = args.conversation ? eligible.slice(0, limit)
    : sampleStrata(eligible, ({ conv, qa }) => `${conv.sample_id}/${qa.category}`, limit);
  for (const conv of convs) {
    const qas = selected.filter(row => row.conv === conv);
    const todo = qas.filter(({ idx }) => !done.has(`${conv.sample_id}#${idx}`));
    if (!todo.length) continue;
    console.log(`conv ${conv.sample_id}: ${todo.length} questions`);
    // external systems (fullctx) read the raw conversation; indexed systems get a vault
    if (!system) {
      const sharedCtx = args.system === "fullctx" ? fullLocomoCtx(conv) : null;
      await runPool(todo, async ({ qa, idx }) => {
        const qid = `${conv.sample_id}#${idx}`;
        try {
          const ctx = args.system === "hindsight"
            ? await hindsightRecall(HINDSIGHT, qid, qa.question, locomoSessions(conv.conversation).map(s => ({
              content: s.turns.map(renderLocomoTurn).join("\n"), date: s.date,
            })), budget)
            : sharedCtx ?? oracleLocomoCtx(conv, qa);
          await answerLocomo(conv, qid, qa, ctx);
        } catch (e) {
          console.error(`  ${qid}: ${String(e).slice(0, 160)}`);
          record({ qid, type: `cat${qa.category}`, correct: false, f1: 0, error: String(e), hypothesis: `ERROR ${String(e).slice(0, 150)}`, answer: "", ctxTokens: 0, promptTokens: 0, retrievalMs: 0, answerMs: 0, nItems: 0 });
        }
      });
      continue;
    }
    const dir = vaultFromLocomo(WORK, conv);
    const needsVec = !["naive-fts", "engram-bm25"].includes(args.system!);
    await withVault(dir, needsVec, async (idx) => {
      await runPool(todo, async ({ qa, idx: qn }) => {
        const qid = `${conv.sample_id}#${qn}`; // stable across resumes
        try {
          const ctx = await system.getContext(idx, qa.question, { budgetTokens: budget });
          await answerLocomo(conv, qid, qa, ctx);
        } catch (e) {
          console.error(`  ${qid}: ${String(e).slice(0, 160)}`);
          record({ qid, type: `cat${qa.category}`, correct: false, f1: 0, error: String(e), hypothesis: `ERROR ${String(e).slice(0, 150)}`, answer: "", ctxTokens: 0, promptTokens: 0, retrievalMs: 0, answerMs: 0, nItems: 0 });
        }
      });
    });
  }
}

function fullLocomoCtx(conv: LocomoConv): CtxResult {
  const t0 = Date.now();
  const text = locomoSessions(conv.conversation)
    .map((s) => `Session Date: ${s.date}\n` + s.turns.map(renderLocomoTurn).join("\n"))
    .join("\n\n");
  const trimmed = trimToBudget(text, fullContextTokenCap());
  return { context: trimmed, tokens: countTokens(trimmed), ms: Date.now() - t0 };
}

function oracleLocomoCtx(conv: LocomoConv, qa: LocomoConv["qa"][number]): CtxResult {
  const t0 = Date.now();
  const wanted = new Set((qa.evidence ?? []).flatMap((e) => e.match(/D\d+:\d+/g) ?? []));
  let found = 0;
  const parts: string[] = [];
  for (const s of locomoSessions(conv.conversation)) {
    const turns = s.turns.filter((t) => wanted.has(t.dia_id));
    if (!turns.length) continue;
    found += turns.length;
    parts.push(`Session Date: ${s.date}\n` + turns.map(renderLocomoTurn).join("\n"));
  }
  const text = parts.join("\n\n");
  const trimmed = trimToBudget(text, fullContextTokenCap());
  return { context: trimmed, tokens: countTokens(trimmed), ms: Date.now() - t0, nItems: found };
}

async function answerLocomo(conv: LocomoConv, qid: string, qa: LocomoConv["qa"][number], ctx: CtxResult) {
  const t0 = Date.now();
  const prompt = locomoAnswerPrompt(ctx.context, qa.question);
  const ans = await ollamaChat(prompt, {
    model: args.answer!,
    numCtx: Math.max(2048, Math.min(40960, ctx.tokens + 1024)),
    maxTokens: 256,
  });
  const ref = String(qa.answer ?? qa.adversarial_answer ?? ""); // answers can be numbers (e.g. 2022)
  const jr = await judge(locomoJudgePrompt(qa.question, ref, ans.text), args.judge!);
  record({
    qid,
    type: `cat${qa.category}`,
    evidence: deliveredEvidence(ctx.context, qa.evidence ?? [], ans.text),
    correct: jr.correct,
    f1: +f1(ans.text, ref).toFixed(3),
    hypothesis: ans.text.slice(0, 2000),
    answer: ref.slice(0, 1000),
    ctxTokens: ctx.tokens,
    promptTokens: ans.promptTokens,
    retrievalMs: ctx.ms,
    answerMs: ans.ms,
    nItems: ctx.nItems ?? 0,
  });
  const di = +qid.split("#")[1];
  if (di % 10 === 0) console.log(`  ${di} done (${Math.round((Date.now() - t0) / 1000)}s/q)`);
}


async function main() {
  if (!args.system) throw new Error("--system required");
  if (!SYSTEMS[args.system] && !["fullctx", "oracle", "hindsight"].includes(args.system))
    throw new Error(`unknown system ${args.system}; have ${Object.keys(SYSTEMS).join(",")}, fullctx, oracle, hindsight`);
  // Reproducibility metadata: models, seed, commit, GPU, timings → .meta.json
  // alongside the .jsonl results in OUT.
  let commit = process.env.ENGRAM_COMMIT || "";
  if (!commit) {
    try {
      commit = execSync("git rev-parse HEAD", { cwd: BENCH }).toString().trim();
    } catch { /* not in a git checkout */ }
  }
  const meta: Record<string, unknown> = {
    run: runName, dataset: args.dataset, system: args.system,
    budget_tokens: budget, answer_model: args.answer, judge_model: args.judge,
    seed: 0, temperature: 0,
    stride, offset, subset: args.subset ? +args.subset : null,
    concurrency, commit, node: process.version,
    gpu: process.env.BENCH_GPU || "",
    llm_backend: process.env.BENCH_MOCK_LLM === "1" ? "mock"
      : process.env.BENCH_LLM_BASE_URL ? `openai:${process.env.BENCH_LLM_BASE_URL}`
      : `ollama:${process.env.OLLAMA_HOST || "http://localhost:11434"}`,
    limit: args.limit ?? null, dev: args.dev, lmeSplit: args.lmeSplit,
    conversation: args.conversation ?? null,
    dataHash: createHash("sha256").update(JSON.stringify(args.dataset === "locomo" ? loadLocomo()
      : loadLongMemEval(args.dataset === "lme_oracle" ? "oracle" : "s"))).digest("hex"),
    retrievalConfigHash: createHash("sha256").update(JSON.stringify(Object.entries(process.env)
      .filter(([key]) => /^(?:ENGRAM_|BENCH_|OLLAMA_HOST$|HINDSIGHT_URL$)/.test(key)
        && !/DEADLINE|DIR$/.test(key)).sort(([a], [b]) => a.localeCompare(b)))).digest("hex"),
  };
  mkdirSync(OUT, { recursive: true });
  const finish = prepareRun(outFile, meta, !!args.resume && !args["no-resume"]);
  if (args.dataset === "locomo") await runLocomo();
  else await runLme();
  console.log(`done in ${finish()}s → ${outFile}`);
}

await main();
