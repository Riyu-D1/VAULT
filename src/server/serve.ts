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
import { entityProfile, listFacts, memoryStats, remember } from "../core/memory.js";

export function createApp(idx: VaultIndexer) {
  const app = new Hono();
  const cfg = loadConfig(idx.vaultRoot);

  type VaultEvent = { type: "progress" | "read" | "write" | "remember"; path?: string; at: string; [key: string]: unknown };
  const eventClients = new Set<(event: VaultEvent) => void>();
  const emitVaultEvent = (event: Partial<VaultEvent> & { type: VaultEvent["type"] }) => {
    const full: VaultEvent = { ...event, at: new Date().toISOString() };
    for (const send of eventClients) {
      try { send(full); } catch { eventClients.delete(send); }
    }
  };
  // The server is local-first, but localhost is still a trust boundary: browsers
  // on the machine can otherwise coerce cross-origin requests into reading or
  // writing memory. Same-origin UI needs no CORS; explicit localhost origins are
  // allowed for development, and everything else is denied.
  app.use("/api/*", cors({
    origin: (origin) => {
      if (!origin) return "";
      try {
        const u = new URL(origin);
        return ["localhost", "127.0.0.1", "::1", "tauri.localhost"].includes(u.hostname) || u.protocol === "tauri:" || u.protocol === "vault:" ? origin : "";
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
      }))
    );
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
    if (text !== null) emitVaultEvent({ type: "read", path });
    return text === null ? c.json({ error: "not found" }, 404) : c.json({ path, content: text });
  });

  app.put("/api/notes/*", async (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, ""));
    const { content } = await c.req.json();
    const result = writeNote(idx, path, String(content ?? ""));
    emitVaultEvent({ type: "write", path });
    return c.json(result);
  });

  app.post("/api/notes/*/append", async (c) => {
    const path = decodeURIComponent(c.req.path.replace(/^\/api\/notes\//, "").replace(/\/append$/, ""));
    const { content, heading } = await c.req.json();
    const result = appendNote(idx, path, String(content ?? ""), heading);
    emitVaultEvent({ type: "write", path });
    return c.json(result);
  });

  // ---------- graph / entities / misc ----------
  app.get("/api/graph", (c) => {
    const links = idx.db.db
      .prepare("SELECT src_path, dst_path, kind FROM links WHERE dst_path IS NOT NULL")
      .all() as { src_path: string; dst_path: string; kind: string }[];
    const tagRows = idx.db.db.prepare("SELECT path, tag FROM tags").all() as { path: string; tag: string }[];
    const tagsByPath = new Map<string, string[]>();
    for (const row of tagRows) tagsByPath.set(row.path, [...(tagsByPath.get(row.path) ?? []), row.tag]);
    const dateRows = idx.db.db
      .prepare("SELECT DISTINCT c.path, f.date FROM facts f JOIN chunks c ON c.id=f.chunk_id WHERE f.date != ''")
      .all() as { path: string; date: string }[];
    const datesByPath = new Map<string, string[]>();
    for (const row of dateRows) {
      const list = datesByPath.get(row.path) ?? [];
      if (!list.includes(row.date)) list.push(row.date);
      datesByPath.set(row.path, list);
    }
    const nodes = idx.db.allFiles().map((f) => ({
      id: f.path,
      title: f.title,
      tags: tagsByPath.get(f.path) ?? [],
      dates: (datesByPath.get(f.path) ?? (f.created ? [f.created] : [])).sort(),
      created: f.created,
      modified: f.modified,
    }));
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
  app.get("/api/stats", (c) => c.json(idx.db.stats()));

  // Memory inspector / durable memory writes. Markdown remains canonical;
  // these endpoints expose the derived fact layer plus its provenance.
  app.get("/api/memory/facts", (c) =>
    c.json(
      listFacts(idx.db, {
        entity: c.req.query("entity") || undefined,
        status: c.req.query("status") || undefined,
        limit: Number(c.req.query("limit")) || 150,
      })
    )
  );
  app.get("/api/memory/stats", (c) => c.json(memoryStats(idx.db)));
  app.get("/api/memory/entity/:entity", (c) => c.json(entityProfile(idx.db, c.req.param("entity"))));
  app.post("/api/memory/remember", async (c) => {
    const { content, date } = await c.req.json();
    const text = String(content ?? "").trim();
    if (!text) return c.json({ error: "content is required" }, 400);
    const result = remember(idx, text, date ? String(date) : undefined);
    emitVaultEvent({ type: "remember", path: result.path });
    return c.json(result);
  });

  app.post("/api/reindex", async (c) => {
    const stats = await idx.scan();
    return c.json(stats);
  });

  // SSE: index progress
  app.get("/api/events", (c) => {
    const encoder = new TextEncoder();
    let clientSend: ((event: VaultEvent) => void) | null = null;
    const stream = new ReadableStream({
      start(controller) {
        const send = (event: VaultEvent) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        };
        clientSend = send;
        eventClients.add(send);
        idx.onProgress = (s) => emitVaultEvent({ type: "progress", ...s });
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "progress", at: new Date().toISOString() })}\n\n`));
      },
      cancel() {
        if (clientSend) eventClients.delete(clientSend);
        if (!eventClients.size) idx.onProgress = null;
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
