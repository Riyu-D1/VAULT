import { describe, it, expect, afterAll } from "vitest";
import { rmSync } from "node:fs";
import { testVault, SAMPLE_NOTES } from "./helpers.js";
import { search, recall, noteOutline, readSection, related, timeline } from "../src/core/retrieve.js";
import { writeNote, appendNote, dailyNote, readNote } from "../src/core/vault.js";
import { loadConfig } from "../src/core/db.js";
import { listFacts, memoryStats } from "../src/core/memory.js";
import { join } from "node:path";

const dirs: string[] = [];
async function vault() {
  const v = await testVault(SAMPLE_NOTES);
  dirs.push(v.dir);
  return v;
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("indexer", () => {
  it("indexes all files, chunks, links, tags, entities", async () => {
    const { idx } = await vault();
    const s = idx.db.stats();
    expect(s.files).toBe(4);
    expect(s.chunks).toBeGreaterThanOrEqual(4);
    expect(s.links).toBeGreaterThanOrEqual(6);
    expect(s.entities).toBeGreaterThanOrEqual(2);
    expect(s.tags).toBeGreaterThanOrEqual(2);
    // link resolution: apollo → people/alice.md
    const row = idx.db.db
      .prepare("SELECT dst_path FROM links WHERE src_path='projects/apollo.md' AND dst_target='Alice Chen'")
      .get() as { dst_path: string };
    expect(row.dst_path).toBe("people/Alice Chen.md");
    idx.stop();
  });

  it("re-indexes only changed files", async () => {
    const { dir, idx } = await vault();
    const s1 = await idx.scan({ embed: false });
    expect(s1.indexed).toBe(0);
    const res = writeNote(idx, "new.md", "# New\n\nFresh note about delta rockets.");
    expect("path" in res && res.path === "new.md").toBe(true);
    expect(idx.db.stats().files).toBe(5);
    idx.stop();
    void dir;
  });
});

describe("retrieval", () => {
  it("bm25 finds relevant chunks with citations", async () => {
    const { idx } = await vault();
    const hits = await search(idx.db, "rocket project budget", { embed: false });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toContain("apollo");
    expect(hits[0].snippet).toMatch(/4\.2M|rocket/i);
    idx.stop();
  });

  it("recall packs under a token budget", async () => {
    const { idx } = await vault();
    const r = await recall(idx.db, "thermal tiles meeting", { budgetTokens: 300, embed: false });
    expect(r.tokensUsed).toBeLessThanOrEqual(400);
    expect(r.context).toMatch(/\[\d+\] /);
    expect(r.context).toContain("daily/2026-04-11");
    idx.stop();
  });

  it("temporal filter prefers in-range chunks", async () => {
    const { idx } = await vault();
    const hits = await search(idx.db, "budget 2025-11", { embed: false, now: new Date("2026-06-01") });
    const paths = hits.map((h) => h.path);
    expect(paths.some((p) => p.includes("zephyr"))).toBe(true);
    idx.stop();
  });

  it("readSection returns a single section", async () => {
    const { idx } = await vault();
    const s = readSection(idx.db, "projects/apollo.md", "Timeline");
    expect(s?.text).toContain("Hot-fire");
    expect(s?.headingPath).toBe("Apollo > Timeline");
    idx.stop();
  });

  it("outline + related + timeline work", async () => {
    const { idx } = await vault();
    const o = noteOutline(idx.db, "projects/apollo.md");
    expect(o?.title).toBe("Apollo");
    expect(o?.links).toContain("Alice Chen");
    expect(o?.dates).toContain("2026-03-02");
    const rel = related(idx.db, "projects/apollo.md");
    expect(rel.backlinks).toContain("daily/2026-04-11.md");
    const tl = timeline(idx.db, "Alice Chen");
    expect(tl.length).toBeGreaterThan(0);
    expect(tl[0].date <= tl[tl.length - 1].date).toBe(true);
    idx.stop();
  });
});

describe("vault ops", () => {
  it("write/append/daily keep index in sync", async () => {
    const { idx, dir } = await vault();
    writeNote(idx, "notes/x.md", "# X\n\nabout ion engines");
    expect(readNote(dir, "notes/x.md")).toContain("ion engines");
    appendNote(idx, "notes/x.md", "extra: thrusters", undefined);
    expect(readNote(dir, "notes/x.md")).toContain("thrusters");
    const cfg = loadConfig(dir);
    const d = dailyNote(idx, cfg, "2026-05-01");
    expect(d.path).toBe("Daily/2026-05-01.md");
    expect(d.created).toBe(true);
    const hits = await search(idx.db, "ion engines", { embed: false });
    expect(hits.some((h) => h.path === "notes/x.md")).toBe(true);
    idx.stop();
  });

  it("append under named heading inserts before next same-level heading", async () => {
    const { idx, dir } = await vault();
    writeNote(idx, "n.md", "# T\n\n## A\n\na-stuff\n\n## B\n\nb-stuff\n");
    appendNote(idx, "n.md", "new-in-A", "A");
    const text = readNote(dir, "n.md")!;
    expect(text.indexOf("new-in-A")).toBeLessThan(text.indexOf("## B"));
    expect(text.indexOf("new-in-A")).toBeGreaterThan(text.indexOf("a-stuff"));
    idx.stop();
  });
});

describe("memory consolidation", () => {
  it("extracts structured facts and supersedes older values", async () => {
    const { idx } = await testVault([
      { path: "daily/2026-01-01.md", content: "---\ndate: 2026-01-01\n---\n# Day\n\nMy favorite shampoo is Lavender Bar. I use it every morning.\n" },
      { path: "daily/2026-03-01.md", content: "---\ndate: 2026-03-01\n---\n# Day\n\nMy favorite shampoo is Trader Joe's Tea Tree. I switched this week.\n" },
    ]);
    dirs.push(idx.vaultRoot);
    const stats = memoryStats(idx.db);
    expect(stats.facts).toBeGreaterThan(0);
    expect(stats.observations).toBeGreaterThan(0);
    const facts = listFacts(idx.db, { entity: "shampoo", limit: 20 });
    const active = facts.filter((f) => f.status === "active");
    const superseded = facts.filter((f) => f.status === "superseded");
    expect(active.some((f) => f.object.includes("Trader Joe"))).toBe(true);
    expect(superseded.some((f) => f.object.includes("Lavender"))).toBe(true);
    idx.stop();
  });
});

it("attributes named turns and consolidates state separately per person and bank", async () => {
  const { idx, dir } = await testVault([
    { path: "memory/work/2026-01-01.md", content: "**Eva** (D1:1): My favorite color is blue.\n\n**Sam** (D1:2): My favorite color is green." },
    { path: "memory/home/2026-02-01.md", content: "**Eva** (D2:1): My favorite color is red." },
  ]);
  dirs.push(dir);
  try {
    const favorites = listFacts(idx.db).filter(f => f.predicate === "favorite:color");
    expect(favorites.map(f => [f.bank, f.subject, f.sourceRef, f.status]).sort()).toEqual([
      ["home", "eva", "D2:1", "active"],
      ["work", "eva", "D1:1", "active"],
      ["work", "sam", "D1:2", "active"],
    ]);
    expect(idx.db.db.prepare("SELECT bank FROM observations WHERE predicate='favorite:color'").all()).toHaveLength(3);
  } finally {
    idx.stop();
  }
});

it("keeps multiple preferences and activities across dates", async () => {
  const { idx, dir } = await testVault([
    { path: "2026-01-01.md", content: "I enjoy painting. I camped in the woods." },
    { path: "2026-02-01.md", content: "I enjoy swimming. I camped at the beach." },
  ]);
  dirs.push(dir);
  try {
    const facts = listFacts(idx.db).filter(f => ["enjoy", "camped"].includes(f.predicate));
    expect(facts).toHaveLength(4);
    expect(facts.every(f => f.status === "active")).toBe(true);
    const observation = idx.db.db.prepare("SELECT text FROM observations WHERE predicate='enjoy'").get();
    expect(observation).toEqual({ text: "user enjoy: swimming, painting" });
    expect(idx.db.stats().conflicts).toBe(0);
  } finally {
    idx.stop();
  }
});
