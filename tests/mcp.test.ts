import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp/server.js";
import { testVault, SAMPLE_NOTES } from "./helpers.js";

let client: Client;
let cleanup: () => void;

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return text;
}

const json = (t: string) => JSON.parse(t);

beforeAll(async () => {
  const { idx } = await testVault(SAMPLE_NOTES);
  const srv = createMcpServer(idx);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([srv.connect(st), client.connect(ct)]);
  cleanup = () => idx.stop();
});

afterAll(() => cleanup());

describe("mcp tools", () => {
  it("lists tools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const t of ["recall", "search", "outline", "read", "related", "timeline", "write_note", "append_note", "daily", "vault_stats"])
      expect(names).toContain(t);
    // tool descriptions must stay short to save agent context
    for (const t of tools) expect(t.description!.length).toBeLessThan(120);
  });

  it("recall returns cited context under budget", async () => {
    const r = json(await callTool("recall", { question: "who leads the rocket project", budget_tokens: 1000 }));
    expect(r.context).toContain("Apollo");
    expect(r.tokens).toBeLessThanOrEqual(1000);
    expect(r.n).toBeGreaterThan(0);
  });

  it("search returns ranked snippets", async () => {
    const r = json(await callTool("search", { query: "thermal tiles", budget_tokens: 500 }));
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].path).toBe("daily/2026-04-11.md");
    expect(r[0].snippet).toContain("thermal");
  });

  it("outline gives heading tree + links", async () => {
    const r = json(await callTool("outline", { path: "projects/apollo.md" }));
    expect(r.title).toBe("Apollo");
    expect(r.headings.map((h: { path: string }) => h.path)).toContain("Apollo > Timeline");
    expect(r.links).toContain("Alice Chen");
  });

  it("read returns full note and single section", async () => {
    const full = await callTool("read", { path: "projects/apollo.md" });
    expect(full).toContain("Budget approved");
    const sec = await callTool("read", { path: "projects/apollo.md", section: "Timeline" });
    expect(sec).toContain("Hot-fire test");
    expect(sec).not.toContain("Budget approved");
  });

  it("related gives backlinks and outlinks", async () => {
    const r = json(await callTool("related", { path: "people/Alice Chen.md" }));
    expect(r.backlinks).toContain("projects/apollo.md");
    expect(r.outlinks).toContain("projects/apollo.md");
  });

  it("timeline returns dated facts", async () => {
    const r = json(await callTool("timeline", { entity: "Apollo" }));
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("write_note + append_note roundtrip through the index", async () => {
    await callTool("write_note", { path: "scratch.md", content: "# Scratch\n\nInitial content about comets.\n" });
    const r = json(await callTool("search", { query: "comets", budget_tokens: 500 }));
    expect(r[0].path).toBe("scratch.md");
    await callTool("append_note", { path: "scratch.md", content: "More about asteroids.", heading: "Scratch" });
    const text = await callTool("read", { path: "scratch.md" });
    expect(text).toContain("asteroids");
  });

  it("daily creates a dated note", async () => {
    const r = json(await callTool("daily", { date: "2026-05-04" }));
    expect(r.path).toContain("2026-05-04");
    const text = await callTool("read", { path: r.path });
    expect(text).toContain("2026-05-04");
  });

  it("vault_stats reports counts", async () => {
    const r = json(await callTool("vault_stats"));
    expect(r.files).toBeGreaterThanOrEqual(5); // 4 samples + daily/scratch writes
    expect(r.links).toBeGreaterThan(0);
  });
});
