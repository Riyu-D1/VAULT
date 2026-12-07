import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VaultIndexer } from "../src/core/index.js";
import { createApp } from "../src/server/serve.js";

async function serverVault() {
  const dir = mkdtempSync(join(tmpdir(), "vault-server-"));
  writeFileSync(join(dir, "Beta.md"), "# Beta\n");
  writeFileSync(join(dir, "a.md"), "---\nstatus: active\n---\n# A\n\nBeta mention\n");
  const idx = new VaultIndexer(dir);
  await idx.scan({ embed: false });
  return { dir, idx, app: createApp(idx) };
}

describe("parity REST contract", () => {
  it("serves unlinked mentions before wildcard note reads", async () => {
    const { dir, idx, app } = await serverVault();
    const r = await app.request("/api/notes/Beta.md/unlinked");
    expect(r.status).toBe(200);
    const rows = await r.json() as { path: string }[];
    expect(rows.some((m) => m.path === "a.md")).toBe(true);
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("serves memory banks, property queries, and provenance facts", async () => {
    const { dir, idx, app } = await serverVault();
    let r = await app.request("/api/memory/retain", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bank: "work", agent: "agent-a", sourceType: "test", content: "I prefer concise answers" }) });
    expect(r.status).toBe(200);
    r = await app.request("/api/memory/banks");
    expect((await r.json() as { id: string }[]).some((b) => b.id === "work")).toBe(true);
    r = await app.request("/api/query", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ where: { status: "active" } }) });
    expect((await r.json() as { path: string }[]).some((x) => x.path === "a.md")).toBe(true);
    r = await app.request("/api/memory/facts?status=active");
    const facts = await r.json() as { agent?: string; bank?: string }[];
    expect(facts.some((f) => f.agent === "agent-a" && f.bank === "work")).toBe(true);
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates a no-lock-in export archive", async () => {
    const { dir, idx, app } = await serverVault();
    const r = await app.request("/api/export", { method: "POST" });
    expect(r.status).toBe(200);
    const out = await r.json() as { path: string };
    expect(out.path).toContain(".engram/exports/");
    expect(existsSync(out.path)).toBe(true);
    idx.stop();
    rmSync(dir, { recursive: true, force: true });
  }, 15000);
});
