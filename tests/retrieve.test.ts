import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VaultIndexer } from "../src/core/index.js";
import { analyzeQuery } from "../src/core/query.js";
import { recall } from "../src/core/retrieve.js";


describe("memory digest", () => {
  it("surfaces chronological cross-session event facts with citations", async () => {
    const dir = mkdtempSync(join(tmpdir(), "engram-digest-"));
    writeFileSync(join(dir, "a.md"), `---\ndate: 2023-04-29\n---\n# Trip\n\n**user**: We had a 7-day family road trip to Utah in February.\n`);
    writeFileSync(join(dir, "b.md"), `---\ndate: 2023-04-29\n---\n# Camp\n\n**user**: I just got back from a 5-day camping trip to Yellowstone last month.\n`);
    const ix = new VaultIndexer(dir);
    await ix.scan({ embed: false });
    const db = ix.db;
    const analysis = analyzeQuery("How many days did I spend on camping trips this year?", new Date("2023-04-29T12:00:00Z"));
    expect(analysis.temporal.since).toBe("2023-01-01");
    const r = await recall(db, "How many days did I spend on camping trips this year?", { now: new Date("2023-04-29T12:00:00Z"), budgetTokens: 1200 });
    expect(r.context).toContain("Extracted memory facts");
    expect(r.context).toMatch(/duration_event/);
    expect(r.context).toMatch(/a\.md|b\.md/);
    ix.stop();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("query analysis", () => {
  it("splits meaningful hyphenated compounds without losing the compound", () => {
    const a = analyzeQuery("What gardening-related activity did I do two weeks ago?", new Date("2023-05-05T12:00:00Z"));
    expect(a.terms).toContain("gardening-related");
    expect(a.terms).toContain("gardening");
    expect(a.terms).toContain("related");

    expect(analyzeQuery("How many times did I bake something in the past two weeks?", new Date("2023-05-30T12:00:00Z")).terms).toEqual(["bake"]);

    expect(analyzeQuery("How many properties did I view before making an offer?", new Date("2023-03-08T12:00:00Z")).cues.actionVerb).toBe("view");

  });
});

describe("temporal intent analysis", () => {
  it("treats future planning dates as event time rather than memory-mention time", () => {
    const a = analyzeQuery("I'm planning my meal prep next week, any suggestions for new recipes?", new Date("2023-05-30T12:00:00Z"));
    expect(a.temporal.explicit).toBe(false);
    expect(a.temporal.futureEvent).toBe(true);
    expect(a.terms).not.toContain("next");
    expect(a.terms).not.toContain("week");
    expect(a.type).toBe("general");
  });
});


it("recognizes named-person enumerations without classifying ordinary lookups", () => {
  expect(analyzeQuery("Which novels has Elena read?").cues).toMatchObject({
    enumeration: true, actionVerb: "read", userCentric: false,
  });
  expect(analyzeQuery("What is Elena's address?").cues.enumeration).toBe(false);
  expect(analyzeQuery("List the cities I visited.").cues.enumeration).toBe(true);
});

import { packDialogue } from "../src/core/pack.js";
import { countTokens } from "../src/core/parse.js";

it("clips dialogue with speaker and neighboring evidence intact under the token cap", () => {
  const text = [
    "**Eli** (D1:1): Did you keep the old passport?",
    "**Nora** (D1:2): Yes, the old passport was in the green box. " + "Unused detail. ".repeat(80),
    "**Eli** (D1:3): That was in your loft.",
  ].join("\n\n");
  const packed = packDialogue(text, ["passport"], 120, speaker => speaker === "Nora" ? 0.4 : 0)!;
  expect(packed).toContain("**Nora** (D1:2): Yes, the old passport");
  expect(packed).toContain("That was in your loft.");
  expect(packed.indexOf("D1:1")).toBeLessThan(packed.indexOf("D1:2"));
  expect(countTokens(packed)).toBeLessThanOrEqual(120);
});

import { attributeBridge } from "../src/core/bridge.js";
import { testVault } from "./helpers.js";

it("joins an indirect attribute to a value from the same speaker within the recall scope", async () => {
  const { dir, idx } = await testVault([
    { path: "allowed/a.md", content: "**Nora** (a:1): I moved from my home country." },
    { path: "allowed/b.md", content: "**Eli** (b:1): My home country is Denmark.\n\n**Nora** (b:2): My home country, Estonia, is on the Baltic." },
    { path: "other/c.md", content: "**Nora** (c:1): My home country is France." },
  ]);
  try {
    const sources = [{ path: "allowed/a.md", snippet: "**Nora** (a:1): I moved from my home country." }];
    expect(attributeBridge(idx.db, analyzeQuery("Where did Nora move from?"), sources, "allowed/"))
      .toMatchObject({ answer: { ref: "b:2" }, phrase: "home country" });
    expect(attributeBridge(idx.db, analyzeQuery("Where would Nora likely move?"), sources, "allowed/")).toBeUndefined();
  } finally {
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reserves bounded, attributed evidence from additional sessions for a list", async () => {
  const { dir, idx } = await testVault(Array.from({ length: 16 }, (_, i) => ({
    path: `session-${i}.md`,
    content: `**user** (t:${i}): I read the novel called Volume ${i}.\n\n**assistant**: You might read another novel.`,
  })));
  try {
    const result = await recall(idx.db, "Which novels have I read?", { embed: false, budgetTokens: 1100 });
    const sweep = result.hits.filter(hit => hit.channels.includes("enumeration"));
    expect(sweep.length).toBeGreaterThan(0);
    expect(sweep.length).toBeLessThanOrEqual(4);
    expect(sweep.every(hit => !hit.snippet.includes("assistant"))).toBe(true);
    expect(new Set(sweep.map(hit => hit.path)).size).toBe(sweep.length);
    expect(result.tokensUsed).toBeLessThanOrEqual(1100);
    const single = await recall(idx.db, "Did I read Volume 2?", { embed: false, budgetTokens: 1100 });
    expect(single.hits.some(hit => hit.channels.includes("enumeration"))).toBe(false);
  } finally {
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { calendarDifference } from "../src/core/timeparse.js";

it("computes calendar differences from unambiguous, cited event dates", () => {
  const evidence = [
    { text: "I adopted my dog on February 28, 2024.", citation: 2 },
    { text: "I registered my dog on March 2, 2024.", citation: 5 },
  ];
  expect(calendarDifference("How many days between I adopted my dog and I registered my dog?", evidence))
    .toBe("Calendar difference: 2024-02-28 ([2]) to 2024-03-02 ([5]) = 3 days.");
  expect(calendarDifference("How many days ago did I meet Robin?", [
    { text: "I met Robin yesterday.", date: "2024-03-01", citation: 3 },
  ], new Date("2024-03-04T12:00:00Z"))).toContain("4 days");
  expect(calendarDifference("How many days ago did I visit Rome?", [
    { text: "I visited Rome yesterday.", date: "2024-03-01", citation: 3 },
  ], new Date("2024-03-04T12:00:00Z"))).toContain("4 days");
  expect(calendarDifference("How many months between January 31, 2024 and February 29, 2024?", []))
    .toContain("1 month");
  expect(calendarDifference("How many days between February 30, 2024 and March 6, 2024?", [])).toBeUndefined();
  expect(calendarDifference("How many days between I adopted my dog and I registered my dog?", [
    ...evidence, { text: "I adopted my dog on March 1, 2024.", citation: 6 },
  ])).toBeUndefined();
});
