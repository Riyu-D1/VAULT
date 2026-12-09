import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VaultIndexer } from "../src/core/index.js";
import { retainMemory, recallMemory, reflectMemory, listMemoryBanks, setBankPolicy, listConflicts, writeMemoryBlock } from "../src/core/agentMemory.js";
import { unlinkedMentions, autoLinkSuggestions, applyAutoLink, queryProperties } from "../src/core/obsidian.js";
import { initHistory, snapshot, fileHistory, restoreFile } from "../src/core/history.js";
import { writeNote } from "../src/core/vault.js";

async function vault() {
  const dir = mkdtempSync(join(tmpdir(), "vault-parity-"));
  const idx = new VaultIndexer(dir);
  return { dir, idx };
}

describe("Obsidian-compatible no-lock-in vault", () => {
  it("indexes markdown, canvas, bases and attachments while leaving source files untouched", async () => {
    const { dir, idx } = await vault();
    writeFileSync(join(dir, "a.md"), "---\ntags: [project]\nstatus: active\n---\n# Alpha\n\nBeta is mentioned here.\n");
    writeFileSync(join(dir, "Beta.md"), "# Beta\n");
    writeFileSync(join(dir, "board.canvas"), JSON.stringify({ nodes: [{ type: "text", text: "canvas idea" }, { type: "file", file: "a.md" }], edges: [] }));
    writeFileSync(join(dir, "books.base"), "filters:\n  status: active\n");
    mkdirSync(join(dir, "attachments"));
    writeFileSync(join(dir, "attachments", "scan.pdf"), Buffer.from([1,2,3,4]));
    await idx.scan({ embed: false });
    expect(idx.db.getFile("board.canvas")).toBeTruthy();
    expect((idx.db.db.prepare("SELECT count(*) c FROM assets WHERE path='attachments/scan.pdf'").get() as {c:number}).c).toBe(1);
    expect(readFileSync(join(dir, "board.canvas"), "utf8")).toContain('"nodes"');
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });


  it("round-trips .canvas and non-markdown resource paths without adding .md or frontmatter", async () => {
    const { dir, idx } = await vault();
    const canvas = JSON.stringify({ nodes: [], edges: [] });
    writeNote(idx, "board.canvas", canvas);
    expect(readFileSync(join(dir, "board.canvas"), "utf8")).toBe(canvas);
    expect(existsSync(join(dir, "board.canvas.md"))).toBe(false);
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("finds unlinked mentions, suggests auto-links, and safely applies one", async () => {
    const { dir, idx } = await vault();
    writeFileSync(join(dir, "a.md"), "# Alpha\n\nBeta is mentioned here.\n");
    writeFileSync(join(dir, "Beta.md"), "# Beta\n");
    await idx.scan({ embed: false });
    expect(unlinkedMentions(idx.db, "Beta.md").some((m) => m.path === "a.md")).toBe(true);
    const sug = autoLinkSuggestions(idx.db, "a.md").find((s) => s.targetPath === "Beta.md");
    expect(sug?.reason).toContain("unlinked exact mention");
    expect(applyAutoLink(idx, sug!)).toBe(true);
    expect(readFileSync(join(dir, "a.md"), "utf8")).toContain("[[Beta|Beta]]");
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs bases-style queries over YAML properties and tags", async () => {
    const { dir, idx } = await vault();
    writeFileSync(join(dir, "a.md"), "---\nstatus: active\nrating: 5\ntags: [project]\n---\n# A\n");
    writeFileSync(join(dir, "b.md"), "---\nstatus: done\nrating: 2\n---\n# B\n");
    await idx.scan({ embed: false });
    const rows = queryProperties(idx.db, { tag: "project", where: { status: "active", rating: { gt: 4 } }, sort: "-rating" });
    expect(rows.map((r) => r.path)).toEqual(["a.md"]);
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("agent memory banks, provenance and reflection", () => {
  it("retains provenance-rich memories in per-agent banks and recalls only that bank", async () => {
    const { dir, idx } = await vault();
    retainMemory(idx, { bank: "work", agent: "agent-a", sourceType: "mcp", sourceRef: "test", content: "I prefer concise status reports" });
    retainMemory(idx, { bank: "personal", agent: "human", content: "I love gardening" });
    const banks = listMemoryBanks(idx).map((b) => b.id);
    expect(banks).toContain("work");
    const fact = idx.db.db.prepare("SELECT bank,agent,source_type,source_ref FROM facts WHERE bank='work' AND agent != '' LIMIT 1").get() as Record<string,string>;
    expect(fact.agent).toBe("agent-a");
    expect(fact.source_type).toBe("mcp");
    const r = await recallMemory(idx, "work", "status reports", { agent: "agent-a", budgetTokens: 800 });
    expect(r.context).toContain("status reports");
    expect(r.context).not.toContain("gardening");
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });


  it("supports always-visible labeled memory blocks", async () => {
    const { dir, idx } = await vault();
    writeMemoryBlock(idx, "work", "persona", "The user prefers direct answers.", { agent: "agent-a" });
    writeMemoryBlock(idx, "work", "frozen", "Do not edit.", { agent: "agent-a", readOnly: true });
    expect(() => writeMemoryBlock(idx, "work", "frozen", "changed", { agent: "agent-a" })).toThrow(/read-only/);
    const r = await recallMemory(idx, "work", "anything", { agent: "agent-a" });
    expect(r.context).toContain("Always-visible memory blocks");
    expect(r.context).toContain("direct answers");
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("enforces explicit per-agent write/read permissions", async () => {
    const { dir, idx } = await vault();
    setBankPolicy(idx, "secure", { writers: ["agent-a"], readers: ["agent-b"] });
    expect(() => retainMemory(idx, { bank: "secure", agent: "agent-x", content: "I use secret" })).toThrow(/write access/);
    retainMemory(idx, { bank: "secure", agent: "agent-a", content: "I use secret" });
    await expect(recallMemory(idx, "secure", "secret", { agent: "agent-a" })).rejects.toThrow(/read access/);
    const ok = await recallMemory(idx, "secure", "secret", { agent: "agent-b" });
    expect(ok.bank).toBe("secure");
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("detects conflicts, preserves history, and reflects consolidated state", async () => {
    const { dir, idx } = await vault();
    retainMemory(idx, { bank: "work", agent: "a", content: "My favorite color is blue", timestamp: "2024-01-01T10:00:00Z" });
    retainMemory(idx, { bank: "work", agent: "b", content: "My favorite color is green", timestamp: "2024-01-01T11:00:00Z" });
    const r = reflectMemory(idx, "work", { agent: "a", persist: true });
    expect(r.reflection).toContain("Open conflicts");
    expect(listConflicts(idx, "work").length).toBeGreaterThan(0);
    const hist = idx.db.db.prepare("SELECT count(*) c FROM fact_history").get() as { c: number };
    expect(hist.c).toBeGreaterThan(0);
    expect(r.path).toContain("memory/work/reflections/");
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("git-backed undo", () => {
  it("snapshots note versions and restores an earlier revision", async () => {
    const { dir, idx } = await vault();
    initHistory(idx);
    writeNote(idx, "a.md", "# A\n\none\n");
    snapshot(idx, "a.md", "one");
    writeNote(idx, "a.md", "# A\n\ntwo\n");
    snapshot(idx, "a.md", "two");
    const hist = fileHistory(idx, "a.md");
    expect(hist.length).toBeGreaterThanOrEqual(2);
    restoreFile(idx, "a.md", hist[0].sha);
    expect(readFileSync(join(dir, "a.md"), "utf8")).toContain("two");
    restoreFile(idx, "a.md", hist[1].sha);
    expect(readFileSync(join(dir, "a.md"), "utf8")).toContain("one");
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  }, 15000);
});
