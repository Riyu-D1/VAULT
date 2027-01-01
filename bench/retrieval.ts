import { recall } from "../src/core/retrieve.js";
import { deliveredEvidence } from "./lib/evidence.js";
// Retrieval-only benchmark: measure gold-session recall without paying for an
// answer or judge model. This is the fast iteration loop for ranking changes.
//
//   ENGRAM_EMBED_BACKEND=none npx tsx bench/retrieval.ts --dataset lme_s --stride 20
//
// Metrics follow LongMemEval's retrieval evaluation convention: abstention
// questions are excluded, sessions are deduplicated in rank order, recall_all@k
// requires every gold session in the top-k distinct retrieved sessions.

import { parseArgs } from "node:util";
import { existsSync, mkdirSync, appendFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { search, type Hit } from "../src/core/retrieve.js";
import { loadLongMemEval, loadLocomo, lmeDate, type LmeItem, type LocomoConv } from "./lib/datasets.js";
import { vaultFromLme, vaultFromLocomo, indexVault, lmeGoldOpaqueIds } from "./lib/ingest.js";
import { loadLmeDev100Ids, loadLmeDev60Ids, loadLocomoDev50Ids, locomoQaRefs } from "./lib/devsubsets.js";
import { prebuildVerbatim, verbatimRetrieve } from "./lib/verbatim.js";

const BENCH = dirname(fileURLToPath(import.meta.url));
const WORK = process.env.BENCH_WORK_DIR || join(BENCH, "work");
const OUT = process.env.BENCH_OUT_DIR || join(BENCH, "out");

const { values: args } = parseArgs({
  options: {
    dataset: { type: "string", default: "lme_s" },
    stride: { type: "string", default: "1" },
    offset: { type: "string", default: "0" },
    limit: { type: "string" },
    qid: { type: "string" },
    subset: { type: "string" },
    dev: { type: "boolean", default: false },
    lmeSplit: { type: "string", default: "" },
    k: { type: "string", default: "5" },
    budget: { type: "string", default: "12000" },
    snippet: { type: "string", default: "180" },
    embed: { type: "boolean", default: false },
    candidates: { type: "string", default: "80" },
    tag: { type: "string" },
    system: { type: "string", default: "engram" },
    resume: { type: "boolean", default: true },
  },
});

const stride = args.subset ? 1 : +args.stride!;
const offset = +args.offset!;
const limit = args.subset ? +args.subset : args.limit ? +args.limit : Infinity;
const topK = +args.k!;
const budgetTokens = +args.budget!;
const snippetTokens = +args.snippet!;
const candidates = +args.candidates!;
const systemName = args.system ?? "engram";
const runName = args.tag ?? `retrieval_${args.dataset}${systemName === "engram" ? "" : `_${systemName}`}${args.embed ? "_hybrid" : "_bm25"}`;

interface Row {
  evidence?: ReturnType<typeof deliveredEvidence>;
  qid: string;
  type: string;
  gold: string[];
  retrieved: string[];
  goldRanks: Record<string, number | null>;
  recallAll: boolean;
  recallAny: boolean;
  recallFrac: number;
  ndcg: number;
  ms: number;
  hits: { rank: number; session: string; path: string; score: number; channels: string[] }[];
}

function sessionFromPath(path: string): string {
  const name = path.split("/").pop()!.replace(/\.md$/i, "");
  // LME/LoCoMo ingest names files `${iso}_${sid}`; ISO dates are 10 chars.
  return name.length > 11 ? name.slice(11) : name;
}

function hitSessions(hits: Hit[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    const sid = sessionFromPath(h.path);
    if (!seen.has(sid)) {
      seen.add(sid);
      out.push(sid);
    }
  }
  return out;
}

function scoreRow(
  qid: string,
  type: string,
  gold: string[],
  hits: Hit[],
  ms: number
): Row {
  const retrieved = hitSessions(hits).slice(0, topK);
  const ranks: Record<string, number | null> = {};
  let found = 0;
  for (const g of gold) {
    const r = retrieved.indexOf(g);
    ranks[g] = r === -1 ? null : r + 1;
    if (r !== -1) found++;
  }
  let dcg = 0;
  retrieved.forEach((sid, i) => {
    if (gold.includes(sid)) dcg += 1 / Math.log2(i + 2);
  });
  const ideal = Math.min(gold.length, topK);
  let idcg = 0;
  for (let i = 0; i < ideal; i++) idcg += 1 / Math.log2(i + 2);
  return {
    qid,
    type,
    gold,
    retrieved,
    goldRanks: ranks,
    recallAll: gold.length > 0 && found === gold.length,
    recallAny: found > 0,
    recallFrac: gold.length ? found / gold.length : 0,
    ndcg: idcg ? dcg / idcg : 0,
    ms,
    hits: hits.slice(0, Math.max(topK, 12)).map((h, i) => ({
      rank: i + 1,
      session: sessionFromPath(h.path),
      path: h.path,
      score: +h.score.toFixed(6),
      channels: h.channels,
    })),
  };
}

function summarize(rows: Row[]) {
  const scored = rows.filter((r) => r.gold.length);
  const byType = new Map<string, Row[]>();
  for (const r of scored) {
    const key = r.type.replace(/\/abs$/, "");
    byType.set(key, [...(byType.get(key) ?? []), r]);
  }
  const agg = (rs: Row[]) => ({
    n: rs.length,
    recall_all: rs.filter((r) => r.recallAll).length / Math.max(1, rs.length),
    recall_any: rs.filter((r) => r.recallAny).length / Math.max(1, rs.length),
    recall_frac: rs.reduce((a, r) => a + r.recallFrac, 0) / Math.max(1, rs.length),
    ndcg: rs.reduce((a, r) => a + r.ndcg, 0) / Math.max(1, rs.length),
    vec_rows: rs.filter((r) => r.hits.some((h) => h.channels.includes("vec"))).length,
    ms_p50: rs.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(rs.length / 2)] ?? 0,
  });
  return {
    k: topK,
    total_rows: rows.length,
    scored_rows: scored.length,
    excluded_abstention: rows.length - scored.length,
    overall: agg(scored),
    by_type: Object.fromEntries([...byType.entries()].sort().map(([t, rs]) => [t, agg(rs)])),
  };
}

function verbatimHits(sessionIds: string[]): Hit[] {
  return sessionIds.map((sid, i) => ({
    chunkId: i + 1,
    path: `verbatim/0000-00-00_${sid}.md`,
    headingPath: "",
    startLine: 0,
    endLine: 0,
    snippet: "",
    score: 1 / (i + 1),
    channels: ["verbatim"],
    dates: [],
    tokens: 0,
  }));
}

async function retrieveLmeVerbatim(item: LmeItem): Promise<Row> {
  const t0 = performance.now();
  const r = await verbatimRetrieve(item, WORK, {
    tokenBudget: budgetTokens,
    qx: !/^(0|false|off)$/i.test(process.env.VERBATIM_QX || ""),
  });
  // Spawning the Python adapter is bench-harness overhead, not verbatim
  // retrieval latency. Use the provider's own end-to-end retrieve timing
  // (including QX/packing) so comparisons are not dominated by process startup.
  const ms = typeof r.retrieve_ms === "number" ? r.retrieve_ms : performance.now() - t0;
  const ids = (r.hit_doc_ids?.length ? r.hit_doc_ids : r.doc_ids) ?? [];
  const hits = verbatimHits(ids);
  const gold = item.question_id.endsWith("_abs") ? [] : lmeGoldOpaqueIds(item);
  return scoreRow(item.question_id, item.question_type, gold, hits, ms);
}

async function retrieveLme(item: LmeItem): Promise<Row> {
  const dir = vaultFromLme(WORK, item);
  const idx = await indexVault(dir, args.embed);
  try {
    const stats = idx.db.stats();
    if (args.embed && stats.embedded !== stats.chunks) {
      throw new Error(`embedding validation failed: ${stats.embedded}/${stats.chunks} chunks embedded`);
    }
    const t0 = performance.now();
    const hits = await search(idx.db, item.question, {
      budgetTokens,
      snippetTokens,
      k: candidates,
      embed: args.embed,
      now: lmeDate(item.question_date),
    });
    const ms = performance.now() - t0;
    const gold = item.question_id.endsWith("_abs") ? [] : lmeGoldOpaqueIds(item);
    return scoreRow(item.question_id, item.question_type, gold, hits, ms);
  } finally {
    idx.stop();
    if (process.env.BENCH_REUSE_VAULTS !== "1") rmSync(dir, { recursive: true, force: true });
  }
}

function locomoGoldSessions(conv: LocomoConv, evidence: string[]): string[] {
  // Evidence dialog ids look like D3:14 — session_3, turn 14.
  return [...new Set(evidence.map((e) => {
    const m = e.match(/^D(\d+):/);
    return m ? `session_${m[1]}` : e;
  }))];
}

async function runLme() {
  const data = loadLongMemEval("s");
  const devIds = args.dev ? loadLmeDev100Ids() : null;
  let source = devIds ? data.filter((it) => devIds.has(it.question_id)) : data;
  if (!devIds && args.lmeSplit === "dev") {
    const ids = loadLmeDev60Ids();
    source = data.filter((it) => ids.has(it.question_id));
  } else if (!devIds && args.lmeSplit === "holdout") {
    source = data.filter((_, i) => i % 5 === 0);
  }
  const qids = args.qid ? new Set(args.qid.split(",")) : null;
  const items = source
    .filter((it) => !qids || qids.has(it.question_id))
    .filter((_, i) => (i + offset) % stride === 0)
    .slice(0, limit);
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  const outFile = join(OUT, `${runName}.jsonl`);
  const rows: Row[] = [];
  if (args.resume && existsSync(outFile)) {
    for (const line of readFileSync(outFile, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line) as Row); } catch { /* ignore partial tail */ }
    }
  } else {
    writeFileSync(outFile, "");
  }
  const done = new Set(rows.map((r) => r.qid));
  const pending = items.filter((it) => !done.has(it.question_id));
  if (systemName === "verbatim") {
    console.log(`prebuilding ${items.length} verbatim haystacks in ${WORK}/verbatim-stores`);
    await prebuildVerbatim(items, WORK);
  } else if (systemName !== "engram") {
    throw new Error(`retrieval harness supports only engram and verbatim, got ${systemName}`);
  }
  for (const [i, item] of pending.entries()) {
    const row = systemName === "verbatim" ? await retrieveLmeVerbatim(item) : await retrieveLme(item);
    rows.push(row);
    appendFileSync(outFile, JSON.stringify(row) + "\n");
    const vec = row.hits.some((h) => h.channels.includes("vec")) ? 1 : 0;
    console.log(`${rows.length}/${items.length} ${row.qid} all=${row.recallAll ? 1 : 0} any=${row.recallAny ? 1 : 0} vec=${vec} gold=[${row.gold}] top=[${row.retrieved.join(",")}] ${row.ms.toFixed(1)}ms`);
  }
  const summary = summarize(rows);
  writeFileSync(outFile.replace(/\.jsonl$/, ".summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

async function runLocomo() {
  const convs = loadLocomo();
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  const outFile = join(OUT, `${runName}.jsonl`);
  writeFileSync(outFile, "");
  const rows: Row[] = [];
  for (const conv of convs) {
    const devIds = args.dev ? loadLocomoDev50Ids() : null;
    const stableRefs = new Map(locomoQaRefs(conv).map((r) => [r.qa_index, r.qid]));
    const qas = conv.qa
      .map((qa, qaIndex) => ({ qa, qaIndex }))
      .filter(({ qa }) => qa.category >= 1 && qa.category <= 4)
      .filter(({ qaIndex }) => !devIds || devIds.has(stableRefs.get(qaIndex) ?? `${conv.sample_id}#${qaIndex}`))
      .filter((_, i) => (i + offset) % stride === 0)
      .slice(0, limit);
    if (!qas.length) continue;
    const dir = vaultFromLocomo(WORK, conv);
    const idx = await indexVault(dir, args.embed);
    try {
      const stats = idx.db.stats();
      if (args.embed && stats.embedded !== stats.chunks) {
        throw new Error(`embedding validation failed: ${stats.embedded}/${stats.chunks} chunks embedded`);
      }
      for (const { qa, qaIndex } of qas) {
        const t0 = performance.now();
        const { hits, context } = await recall(idx.db, qa.question, {
          budgetTokens,
          snippetTokens,
          k: candidates,
          embed: args.embed,
        });
        const ms = performance.now() - t0;
        const row = { ...scoreRow(stableRefs.get(qaIndex) ?? `${conv.sample_id}#${qaIndex}`, `cat${qa.category}`, locomoGoldSessions(conv, qa.evidence ?? []), hits, ms),
          evidence: deliveredEvidence(context, qa.evidence ?? []) };
        rows.push(row);
        appendFileSync(outFile, JSON.stringify(row) + "\n");
      }
    } finally {
      idx.stop();
      if (process.env.BENCH_REUSE_VAULTS !== "1") rmSync(dir, { recursive: true, force: true });
    }
    console.log(`${conv.sample_id}: cumulative rows ${rows.length}`);
  }
  const summary = summarize(rows);
  writeFileSync(outFile.replace(/\.jsonl$/, ".summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

if (args.dataset === "locomo") await runLocomo();
else await runLme();
