import { Hono } from "hono";
import { getRequestListener } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { cors } from "hono/cors";
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { VaultIndexer } from "../core/index.js";
import { createMcpServer } from "../mcp/server.js";
import {
  recall,
  search,
  noteOutline,
  readSection,
  related,
  timeline,
} from "../core/retrieve.js";
import {
  writeNote,
  appendNote,
  dailyNote,
  readNote,
  listNotes,
  vaultTree,
  listTemplates,
  newFromTemplate,
} from "../core/vault.js";
import { loadConfig } from "../core/db.js";
import { listFacts, memoryStats, entityProfile, remember } from "../core/memory.js";
import { retainMemory, recallMemory, reflectMemory, listMemoryBanks, setBankPolicy, listConflicts, factHistory, writeMemoryBlock, listMemoryBlocks } from "../core/agentMemory.js";
import { unlinkedMentions, autoLinkSuggestions, applyAutoLink, queryProperties, createCanvas, exportVault } from "../core/obsidian.js";
import { initHistory, snapshot, fileHistory, fileAtRevision, restoreFile } from "../core/history.js";

export function createApp(idx: VaultIndexer) {
  const app = new Hono();
  const cfg = loadConfig(idx.vaultRoot);
  // The server is local-first, but localhost is still a trust boundary: browsers
  // on the machine can otherwise coerce cross-origin requests into reading or
  // writing memory. Same-origin UI needs no CORS; explicit localhost origins are
  // allowed for development, and everything else is denied.
  app.use("/api/*", cors({
    origin: (origin) => {
      if (!origin) return "";
      try {
        const u = new URL(origin);
        return ["localhost", "127.0.0.1", "::1"].includes(u.hostname) ? origin : "";
      } catch {
        return "";
      }
    },
  }));
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  });

  // ---------- memory / retrieval ----------
  app.post("/api/recall", async (c) => {
    const { question, budget_tokens } = await c.req.json();
    const r = await recall(idx.db, String(question ?? ""), {
      budgetTokens: Number(budget_tokens) || 2048,
    });
    return c.json(r);
  });

  app.post("/api/search", async (c) => {
    const { query, budget_tokens, since, until } = await c.req.json();
    const hits = await search(idx.db, String(query ?? ""), {
      budgetTokens: Number(budget_tokens) || 1024,
      now: new Date(),
      since: since ? String(since) : undefined,
      until: until ? String(until) : undefined,
    });
    return c.json(
      hits.map((h) => ({
        path: h.path,
        heading: h.headingPath,
        lines: [h.startLine, h.endLine],
        dates: h.dates,
        score: +h.score.toFixed(4),
        channels: h.channels,
        snippet: h.snippet,
        why: h.why,
      }))
    );
  });

  // ---------- note-derived intelligence (registered before wildcard note reads) ----------
  app.get("/api/notes/*/unlinked", (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, "").replace(/\/unlinked$/, ""));
    return c.json(unlinkedMentions(idx.db, path));
  });
  app.get("/api/notes/*/autolink", (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, "").replace(/\/autolink$/, ""));
    return c.json(autoLinkSuggestions(idx.db, path));
  });
  app.post("/api/notes/*/autolink", async (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, "").replace(/\/autolink$/, ""));
    const s = await c.req.json();
    return c.json({ applied: applyAutoLink(idx, { ...s, sourcePath: path }) });
  });

  // ---------- notes ----------
  app.get("/api/notes", (c) => c.json({ notes: listNotes(idx, c.req.query("prefix") ?? ""), tree: vaultTree(idx) }));

  app.get("/api/notes/*", (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, ""));
    const format = c.req.query("format") ?? "raw";
    const section = c.req.query("section");
    if (format === "outline") {
      const o = noteOutline(idx.db, path);
      return o ? c.json(o) : c.json({ error: "not found" }, 404);
    }
    if (format === "related") return c.json(related(idx.db, path));
    if (section) {
      const s = readSection(idx.db, path, section);
      return s ? c.json(s) : c.json({ error: "not found" }, 404);
    }
    const text = readNote(idx.vaultRoot, path);
    return text === null ? c.json({ error: "not found" }, 404) : c.json({ path, content: text });
  });

  app.put("/api/notes/*", async (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, ""));
    const { content } = await c.req.json();
    return c.json(writeNote(idx, path, String(content ?? "")));
  });

  app.post("/api/notes/*/append", async (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, "").replace(/\/append$/, ""));
    const { content, heading } = await c.req.json();
    return c.json(appendNote(idx, path, String(content ?? ""), heading));
  });

  // ---------- graph / entities / misc ----------
  app.get("/api/graph", (c) => {
    const links = idx.db.db
      .prepare("SELECT src_path, dst_path, kind FROM links WHERE dst_path IS NOT NULL")
      .all() as { src_path: string; dst_path: string; kind: string }[];
    const nodes = idx.db.allFiles().map((f) => ({ id: f.path, title: f.title }));
    return c.json({ nodes, edges: links.map((l) => ({ from: l.src_path, to: l.dst_path, kind: l.kind })) });
  });

  app.get("/api/timeline/:entity", (c) => c.json(timeline(idx.db, c.req.param("entity"))));
  app.get("/api/tags", (c) => {
    const rows = idx.db.db
      .prepare("SELECT tag, count(*) n FROM tags GROUP BY tag ORDER BY n DESC")
      .all() as { tag: string; n: number }[];
    return c.json(rows);
  });
  app.get("/api/daily", (c) => c.json(dailyNote(idx, cfg, c.req.query("date"))));
  app.get("/api/templates", (c) => c.json(listTemplates(idx.vaultRoot, cfg)));
  app.post("/api/templates/:name/new", async (c) => {
    const { path } = await c.req.json();
    return c.json(newFromTemplate(idx, cfg, String(path ?? ""), c.req.param("name")));
  });
  // ---------- memory banks / agent memory ----------
  app.post("/api/memory/retain", async (c) => {
    const b = await c.req.json();
    try { return c.json(retainMemory(idx, b)); } catch (e) { return c.json({ error: String((e as Error).message) }, 403); }
  });
  app.post("/api/memory/recall", async (c) => {
    const b = await c.req.json();
    try { return c.json(await recallMemory(idx, String(b.bank ?? "default"), String(b.question ?? ""), b)); } catch (e) { return c.json({ error: String((e as Error).message) }, 403); }
  });
  app.post("/api/memory/reflect", async (c) => {
    const b = await c.req.json();
    try { return c.json(reflectMemory(idx, String(b.bank ?? "default"), b)); } catch (e) { return c.json({ error: String((e as Error).message) }, 403); }
  });
  app.get("/api/memory/banks", (c) => c.json(listMemoryBanks(idx)));
  app.post("/api/memory/banks/:bank/blocks/:label", async (c) => {
    const b = await c.req.json();
    try { return c.json(writeMemoryBlock(idx, c.req.param("bank"), c.req.param("label"), String(b.value ?? b.content ?? ""), b)); } catch (e) { return c.json({ error: String((e as Error).message) }, 403); }
  });
  app.get("/api/memory/banks/:bank/blocks", (c) => c.json(listMemoryBlocks(idx, c.req.param("bank"))));

  app.post("/api/memory/banks/:bank/policy", async (c) => {
    const policy = await c.req.json();
    return c.json(setBankPolicy(idx, c.req.param("bank"), policy));
  });
  app.get("/api/memory/facts", (c) => c.json(listFacts(idx.db, { entity: c.req.query("entity"), status: c.req.query("status"), limit: Number(c.req.query("limit") || 100) })));
  app.get("/api/memory/stats", (c) => c.json(memoryStats(idx.db)));
  app.get("/api/memory/entity/:entity", (c) => c.json(entityProfile(idx.db, c.req.param("entity"))));
  app.post("/api/memory/remember", async (c) => {
    const { content, date } = await c.req.json();
    return c.json(remember(idx, String(content ?? ""), date));
  });
  app.get("/api/memory/conflicts", (c) => c.json(listConflicts(idx, c.req.query("bank"))));
  app.get("/api/memory/history/:id", (c) => c.json(factHistory(idx, Number(c.req.param("id")))));

  // ---------- Obsidian-compatible knowledge features ----------
  app.post("/api/query", async (c) => c.json(queryProperties(idx.db, await c.req.json())));
  app.post("/api/canvas", async (c) => {
    const b = await c.req.json();
    return c.json(createCanvas(idx, String(b.path ?? "canvas"), String(b.title ?? "Canvas"), Array.isArray(b.notes) ? b.notes.map(String) : []));
  });
  app.get("/api/assets", (c) => c.json(idx.db.db.prepare("SELECT * FROM assets ORDER BY path").all()));
  app.post("/api/export", (c) => {
    try { return c.json(exportVault(idx)); } catch (e) { return c.json({ error: String((e as Error).message) }, 500); }
  });

  // ---------- git-backed history / undo ----------
  app.post("/api/history/init", (c) => c.json(initHistory(idx)));
  app.post("/api/history/snapshot", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    return c.json(snapshot(idx, b.path, b.message));
  });
  app.get("/api/history/*", (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/history\//, ""));
    return c.json(fileHistory(idx, path));
  });
  app.get("/api/history/*/:sha", (c) => {
    const parts = decodeURIComponent(c.req.path.replace(/^\/api\/history\//, ""));
    const sha = c.req.param("sha");
    const path = parts.replace(new RegExp(`/${sha}$`), "");
    const text = fileAtRevision(idx, path, sha);
    return text === null ? c.json({ error: "not found" }, 404) : c.json({ path, sha, content: text });
  });
  app.post("/api/history/restore", async (c) => {
    const b = await c.req.json();
    try { return c.json(restoreFile(idx, String(b.path ?? ""), String(b.sha ?? ""))); } catch (e) { return c.json({ error: String((e as Error).message) }, 400); }
  });

  app.get("/api/stats", (c) => c.json(idx.db.stats()));

  app.post("/api/reindex", async (c) => {
    const stats = await idx.scan();
    return c.json(stats);
  });

  // SSE: index progress
  app.get("/api/events", (c) => {
    const stream = new ReadableStream({
      start(controller) {
        idx.onProgress = (s) => {
          controller.enqueue(`data: ${JSON.stringify(s)}\n\n`);
        };
      },
      cancel() {
        idx.onProgress = null;
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
    });
  });

  // ---------- static UI ----------
  const uiDir = existsSync(join(dirname(fileURLToPath(import.meta.url)), "../../ui/dist"))
    ? join(dirname(fileURLToPath(import.meta.url)), "../../ui/dist")
    : join(process.cwd(), "ui/dist");
  if (existsSync(uiDir)) {
    app.use("/*", serveStatic({ root: uiDir }));
    app.get("*", serveStatic({ path: join(uiDir, "index.html") }));
  } else {
    app.get("/", (c) => c.text("engram server up; UI not built (run `npm run ui:build`)"));
  }

  return app;
}

export function startServer(idx: VaultIndexer, port = 7123): void {
  const app = createApp(idx);
  const listener = getRequestListener(app.fetch);
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/mcp")) {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const srv = createMcpServer(idx);
      void srv.connect(transport).then(() => transport.handleRequest(req, res));
      return;
    }
    void listener(req, res);
  });
  server.listen(port, () => {
    console.log(`engram: http://localhost:${port}  (vault: ${idx.vaultRoot})`);
    console.log(`mcp:    http://localhost:${port}/mcp`);
  });
}
