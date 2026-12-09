import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { selectLmeDev100, selectLmeDev60, selectLocomoDev50 } from "../bench/lib/devsubsets.js";
import type { LmeItem, LocomoConv } from "../bench/lib/datasets.js";

function syntheticLme(): LmeItem[] {
  const specs: [LmeItem["question_type"], number, number][] = [
    ["multi-session", 133, 12],
    ["temporal-reasoning", 133, 6],
    ["knowledge-update", 78, 6],
    ["single-session-user", 70, 6],
    ["single-session-assistant", 56, 0],
    ["single-session-preference", 30, 0],
  ];
  const out: LmeItem[] = [];
  for (const [type, n, abs] of specs) {
    for (let i = 0; i < n; i++) {
      out.push({
        question_id: `${type}-${i}${i < abs ? "_abs" : ""}`,
        question_type: type,
        question: "", answer: "", question_date: "2023/01/01",
        haystack_session_ids: [], haystack_dates: [], haystack_sessions: [], answer_session_ids: [],
      });
    }
  }
  return out;
}

function syntheticLocomo(): LocomoConv[] {
  return [{
    sample_id: "conv-synthetic",
    conversation: { speaker_a: "A", speaker_b: "B" },
    qa: [
      ...Array.from({ length: 20 }, (_, i) => ({ question: "", answer: "x", evidence: [], category: 1 as const })),
      ...Array.from({ length: 20 }, (_, i) => ({ question: "", answer: "x", evidence: [], category: 2 as const })),
      ...Array.from({ length: 10 }, (_, i) => ({ question: "", answer: "x", evidence: [], category: 3 as const })),
      ...Array.from({ length: 40 }, (_, i) => ({ question: "", answer: "x", evidence: [], category: 4 as const })),
    ],
  }];
}

describe("fixed dev subsets", () => {
  it("selects exactly 100 stratified LongMemEval questions deterministically", () => {
    const a = selectLmeDev100(syntheticLme());
    const b = selectLmeDev100(syntheticLme());
    expect(a.map((q) => q.question_id)).toEqual(b.map((q) => q.question_id));
    expect(new Set(a.map((q) => q.question_id)).size).toBe(100);
    const count = (t: string) => a.filter((q) => q.question_type === t).length;
    expect(count("multi-session")).toBe(27);
    expect(count("temporal-reasoning")).toBe(27);
    expect(count("knowledge-update")).toBe(15);
    expect(count("single-session-user")).toBe(14);
    expect(count("single-session-assistant")).toBe(11);
    expect(count("single-session-preference")).toBe(6);
    expect(a.filter((q) => q.question_id.endsWith("_abs")).length).toBe(6);
  });

  it("selects exactly 60 non-holdout LongMemEval questions deterministically", () => {
    const data = syntheticLme();
    const a = selectLmeDev60(data);
    const b = selectLmeDev60(data);
    expect(a.map((q) => q.question_id)).toEqual(b.map((q) => q.question_id));
    expect(new Set(a.map((q) => q.question_id)).size).toBe(60);
  });

  it("selects exactly 50 stratified LoCoMo questions deterministically", () => {
    const a = selectLocomoDev50(syntheticLocomo());
    const b = selectLocomoDev50(syntheticLocomo());
    expect(a).toEqual(b);
    expect(new Set(a.map((q) => q.qid)).size).toBe(50);
    const count = (c: number) => a.filter((q) => q.category === c).length;
    expect(count(1)).toBe(9);
    expect(count(2)).toBe(10);
    expect(count(3)).toBe(4);
    expect(count(4)).toBe(27);
  });

  it("dev manifests carry question identifiers and allocation metadata only", () => {
    const lme = JSON.parse(readFileSync("bench/devsets/longmemeval-dev100.json", "utf8"));
    const locomo = JSON.parse(readFileSync("bench/devsets/locomo-dev50.json", "utf8"));
    expect(lme.qids).toHaveLength(100);
    expect(Object.keys(lme).sort()).toEqual(["abstention_target", "allocation", "name", "qids", "seed", "version"]);
    expect(locomo.questions).toHaveLength(50);
    for (const q of locomo.questions) {
      expect(Object.keys(q).sort()).toEqual(["category", "qa_index", "qid", "sample_id"]);
    }
  });
});
