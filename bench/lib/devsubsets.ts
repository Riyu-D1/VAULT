// Fixed benchmark development subsets. The generated JSON files commit only
// question identifiers and allocation metadata — never dataset content — while
// this module documents and reproduces the deterministic stratified sampling.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { LmeItem, LocomoConv } from "./datasets.js";

const BENCH = dirname(fileURLToPath(import.meta.url));
const DEVSET_DIR = join(BENCH, "../devsets");

function hashKey(seed: string, id: string): string {
  return createHash("sha256").update(`${seed}|${id}`).digest("hex");
}

function pickHashed<T>(items: T[], n: number, id: (x: T) => string, seed: string): T[] {
  return [...items]
    .sort((a, b) => hashKey(seed, id(a)).localeCompare(hashKey(seed, id(b))))
    .slice(0, n);
}

export const LME_DEV100_ALLOCATION = {
  "multi-session": 27,
  "temporal-reasoning": 27,
  "knowledge-update": 15,
  "single-session-user": 14,
  "single-session-assistant": 11,
  "single-session-preference": 6,
} as const;

export const LME_ABS_TARGET = 6;

/** Deterministically sample 100 LME questions, preserving type proportions and
 * approximately the 6% abstention rate. Selection is random-looking but fixed:
 * ids are ordered by SHA-256(seed|qid), not by dataset order. */
export function selectLmeDev100(data: LmeItem[]): LmeItem[] {
  const seed = "vault-dev100-v1";
  const selected = new Map<string, LmeItem>();
  const entries = Object.entries(LME_DEV100_ALLOCATION) as [LmeItem["question_type"], number][];
  // Largest-remainder allocation of the six abstention slots across the types
  // that actually contain abstention questions.
  const ideal = entries.map(([type, n]) => {
    const pool = data.filter((x) => x.question_type === type);
    const absPool = pool.filter((x) => x.question_id.endsWith("_abs"));
    return { type, n, pool, absPool, exact: absPool.length ? (n * absPool.length) / pool.length : 0 };
  });
  let absTotal = ideal.reduce((a, x) => a + Math.floor(x.exact), 0);
  const absAlloc = new Map(ideal.map((x) => [x.type, Math.floor(x.exact)]));
  for (const x of [...ideal].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (absTotal >= LME_ABS_TARGET) break;
    if (x.absPool.length > absAlloc.get(x.type)!) {
      absAlloc.set(x.type, absAlloc.get(x.type)! + 1);
      absTotal++;
    }
  }
  for (const x of ideal) {
    const absNeed = absAlloc.get(x.type) ?? 0;
    const abs = pickHashed(x.absPool, absNeed, (q) => q.question_id, seed);
    const normalPool = x.pool.filter((q) => !q.question_id.endsWith("_abs"));
    const normal = pickHashed(normalPool, x.n - abs.length, (q) => q.question_id, seed);
    for (const q of [...abs, ...normal]) selected.set(q.question_id, q);
  }
  if (selected.size !== 100) throw new Error(`LME dev subset has ${selected.size} questions`);
  // Stable presentation order: hash once more, rather than grouping by type.
  return pickHashed([...selected.values()], 100, (q) => q.question_id, `${seed}|order`);
}

/** Deterministically sample 60 questions from the non-holdout rows
 * (original dataset index % 5 != 0). Holdout remains exactly index % 5 == 0. */
export function selectLmeDev60(data: LmeItem[]): LmeItem[] {
  const seed = "vault-lme-dev60-v1";
  const pool = data.filter((_, i) => i % 5 !== 0);
  const out = pickHashed(pool, 60, (q) => q.question_id, seed);
  if (out.length !== 60) throw new Error(`LME dev60 subset has ${out.length} questions`);
  return out;
}

export const LOCOMO_DEV50_ALLOCATION = { 1: 9, 2: 10, 3: 4, 4: 27 } as const;

export interface LocomoQaRef {
  qid: string; // `${sample_id}#${qa_index}`
  sample_id: string;
  qa_index: number;
  category: 1 | 2 | 3 | 4;
}

export function locomoQaRefs(conv: LocomoConv): LocomoQaRef[] {
  return conv.qa.flatMap((qa, i) => {
    if (qa.category < 1 || qa.category > 4 || qa.answer === undefined) return [];
    return [{
      qid: `${conv.sample_id}#${i}`,
      sample_id: conv.sample_id,
      qa_index: i,
      category: qa.category as 1 | 2 | 3 | 4,
    }];
  });
}

/** Deterministically sample 50 LoCoMo questions with category proportions
 * rounded to a useful small-dev mix (27/10/9/4 for cats 4/2/1/3). */
export function selectLocomoDev50(convs: LocomoConv[]): LocomoQaRef[] {
  const seed = "vault-locomo-dev50-v1";
  const refs = convs.flatMap(locomoQaRefs);
  const out: LocomoQaRef[] = [];
  for (const [catS, n] of Object.entries(LOCOMO_DEV50_ALLOCATION)) {
    const cat = +catS as 1 | 2 | 3 | 4;
    const pool = refs.filter((r) => r.category === cat);
    out.push(...pickHashed(pool, n, (r) => r.qid, seed));
  }
  if (out.length !== 50) throw new Error(`LoCoMo dev subset has ${out.length} questions`);
  return pickHashed(out, 50, (r) => r.qid, `${seed}|order`);
}

export interface LmeDevFile {
  name: string;
  version: number;
  allocation: Record<string, number>;
  abstention_target: number;
  qids: string[];
}

export interface LocomoDevFile {
  name: string;
  version: number;
  allocation: Record<string, number>;
  questions: LocomoQaRef[];
}

export function loadLmeDev60Ids(): Set<string> {
  const j = JSON.parse(readFileSync(join(DEVSET_DIR, "longmemeval-dev60.json"), "utf8")) as LmeDevFile;
  return new Set(j.qids);
}

export function loadLmeDev100Ids(): Set<string> {
  const j = JSON.parse(readFileSync(join(DEVSET_DIR, "longmemeval-dev100.json"), "utf8")) as LmeDevFile;
  return new Set(j.qids);
}

export function loadLocomoDev50Ids(): Set<string> {
  const j = JSON.parse(readFileSync(join(DEVSET_DIR, "locomo-dev50.json"), "utf8")) as LocomoDevFile;
  return new Set(j.questions.map((q) => q.qid));
}
