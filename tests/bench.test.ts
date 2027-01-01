import { expect, test } from "vitest";
import { locomoAnswerPrompt } from "../bench/lib/judge.js";

test("LoCoMo reader supports complete lists and grounded inference", () => {
  const prompt = locomoAnswerPrompt("Eva read a novel.", "What has Eva read?");
  expect(prompt).toContain("combine all supported items");
  expect(prompt).toContain("inference grounded in the evidence");
  expect(prompt).toContain("If the evidence is insufficient");
  expect(prompt).toContain("Context:\nEva read a novel.\n\nQuestion: What has Eva read?");
});

import { deliveredEvidence } from "../bench/lib/evidence.js";

test("evidence metrics count rendered turns and flag abstention with complete coverage", () => {
  const context = "**Eva** (D1:1): One.\n\n**Eva** (D1:2): Two.";
  expect(deliveredEvidence(context, ["D1:1", "D1:3"], "I don't know")).toMatchObject({
    deliveredTurnIds: ["D1:1", "D1:2"], goldTurnRecall: 0.5, completeEvidence: false,
  });
  expect(deliveredEvidence(context, ["D1:1"], "Not mentioned").abstainedWithCompleteEvidence).toBe(true);
  expect(deliveredEvidence(context, []).completeEvidence).toBeNull();
});

import { prepareRun, sampleStrata } from "../bench/lib/runs.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("limited runs sample across strata before taking another question", () => {
  expect(sampleStrata(["A1", "A2", "B1", "B2"], id => id[0], 3)).toEqual(["A1", "B1", "A2"]);
});

test("resume rejects changed settings and retries failures", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-resume-"));
  const path = join(dir, "run.jsonl");
  try {
    const finish = prepareRun(path, { budget: 3000 }, false);
    writeFileSync(path, '{"qid":"ok"}\n{"qid":"fail","error":"timeout"}\n');
    finish();
    expect(readFileSync(path, "utf8")).toContain("timeout");
    expect(() => prepareRun(path, { budget: 1000 }, true)).toThrow("configuration changed");
    prepareRun(path, { budget: 3000 }, true);
    expect(readFileSync(path, "utf8")).toBe('{"qid":"ok"}\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { vi } from "vitest";
import { hindsightRecall } from "../bench/lib/hindsight.js";

test("Hindsight uses retain and recall POSTs and packs the returned evidence", async () => {
  const post = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ results: [{ text: "A retained fact." }, { text: "extra ".repeat(100) }] }));
  vi.stubGlobal("fetch", post);
  try {
    const result = await hindsightRecall("http://localhost:8888", "sample#1", "What was retained?", [
      { content: "A real conversation", date: "2026-02-01" },
    ], 8);
    const [[retainPath, retain], [recallPath, recall]] = post.mock.calls;
    expect(retainPath).toMatch(/\/memories$/);
    expect(recallPath).toBe(`${retainPath}/recall`);
    expect(retain?.method).toBe("POST");
    expect(JSON.parse(String(retain?.body))).toEqual({
      async: false, items: [{ content: "A real conversation", timestamp: "2026-02-01T00:00:00.000Z" }],
    });
    expect(JSON.parse(String(recall?.body))).toMatchObject({ query: "What was retained?", max_tokens: 8 });
    expect(result).toMatchObject({ context: "A retained fact.", nItems: 1 });
  } finally {
    vi.unstubAllGlobals();
  }
});

import { renderLocomoTurn, lmeTurnId } from "../bench/lib/ingest.js";
import { deliveredLmeEvidence } from "../bench/lib/evidence.js";

test("preserves image captions with the original transcript turn reference", () => {
  const text = renderLocomoTurn({ speaker: "Mara", dia_id: "D3:2", text: "Here it is.",
    blip_caption: "A red bicycle.\n  Photo at dusk." });
  expect(text).toBe("**Mara** (D3:2): Here it is. [Image caption: A red bicycle. Photo at dusk.]");
  expect(deliveredEvidence(text, ["D3:2"]).completeEvidence).toBe(true);
});

test("measures delivered LME sessions and turns via opaque references", () => {
  const ref = lmeTurnId(2, 4);
  expect(deliveredLmeEvidence(`**user** (${ref}): Brought the bike home.`, ["s002", "s003"], [ref])).toMatchObject({
    deliveredTurnIds: ["s002:t5"], goldSessionRecall: 0.5, completeEvidence: false, goldTurnRecall: 1,
  });
});

import { recall } from "../src/core/retrieve.js";
import { testVault } from "./helpers.js";

test("attached captions keep source identity and consume only leftover recall tokens", async () => {
  const { dir, idx } = await testVault([
    { path: "first.md", content: '---\nturn_captions: {"turn:1":"Red bike beside a wall."}\n---\n\n**Mara** (turn:1): I bought a bike.' },
    { path: "second.md", content: '---\nturn_captions: {"turn:1":"A blue boat."}\n---\n\n**Finn** (turn:1): I bought a boat.' },
  ]);
  try {
    const result = await recall(idx.db, "What did Mara buy?", { budgetTokens: 256, pathPrefix: "first", embed: false });
    expect(result.context).toContain("**Mara** (turn:1): I bought a bike. [Image caption: Red bike beside a wall.]");
    expect(result.context).not.toContain("blue boat");
    expect(result.tokensUsed).toBeLessThanOrEqual(256);
  } finally {
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
