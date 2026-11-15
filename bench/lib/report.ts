// Aggregate JSONL results → accuracy tables. Usage:
//   npx tsx bench/lib/report.ts bench/out/*.jsonl

import { readFileSync } from "node:fs";

export interface Rec {
  qid: string;
  type: string;
  correct: boolean;
  f1: number;
  ctxTokens: number;
  promptTokens: number;
  retrievalMs: number;
  answerMs: number;
}

export interface Summary {
  run: string;
  n: number;
  accuracy: number;
  meanF1: number;
  meanCtxTokens: number;
  meanPromptTokens: number;
  p50RetrievalMs: number;
  p95RetrievalMs: number;
  perType: Record<string, { n: number; acc: number }>;
}

export function summarize(file: string): Summary {
  const recs: Rec[] = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const n = recs.length || 1;
  const pct = (arr: number[], p: number) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
  };
  const perType: Record<string, { n: number; acc: number }> = {};
  for (const r of recs) {
    const t = r.type;
    perType[t] ??= { n: 0, acc: 0 };
    perType[t].n++;
    perType[t].acc += r.correct ? 1 : 0;
  }
  for (const t of Object.keys(perType)) perType[t].acc /= perType[t].n;
  return {
    run: file.split("/").pop()!.replace(/\.jsonl$/, ""),
    n: recs.length,
    accuracy: recs.filter((r) => r.correct).length / n,
    meanF1: recs.reduce((a, r) => a + (r.f1 ?? 0), 0) / n,
    meanCtxTokens: Math.round(recs.reduce((a, r) => a + (r.ctxTokens ?? 0), 0) / n),
    meanPromptTokens: Math.round(recs.reduce((a, r) => a + (r.promptTokens ?? 0), 0) / n),
    p50RetrievalMs: Math.round(pct(recs.map((r) => r.retrievalMs ?? 0), 50)),
    p95RetrievalMs: Math.round(pct(recs.map((r) => r.retrievalMs ?? 0), 95)),
    perType,
  };
}

export function table(s: Summary): string {
  const lines = [
    `| ${s.run} | n=${s.n} | **${(s.accuracy * 100).toFixed(1)}%** | f1 ${s.meanF1.toFixed(2)} | ctx ${s.meanCtxTokens}t | p50 ${s.p50RetrievalMs}ms | p95 ${s.p95RetrievalMs}ms |`,
  ];
  for (const [t, v] of Object.entries(s.perType).sort()) {
    lines.push(`|  — ${t} | n=${v.n} | ${(v.acc * 100).toFixed(1)}% | | | | |`);
  }
  return lines.join("\n");
}

if (process.argv[1] && process.argv[1].endsWith("report.ts")) {
  for (const f of process.argv.slice(2)) {
    console.log(table(summarize(f)));
    console.log();
  }
}
