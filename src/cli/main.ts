#!/usr/bin/env node
import { Command } from "commander";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { VaultIndexer, initVault } from "../core/index.js";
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
} from "../core/vault.js";
import { loadConfig } from "../core/db.js";
import { serveStdio } from "../mcp/server.js";
import { startServer } from "../server/serve.js";
import { readFileSync } from "node:fs";

const program = new Command();
program
  .name("engram")
  .description("Local-first knowledge base — Obsidian-compatible vault + agent memory layer")
  .version("0.1.0")
  .option("-v, --vault <dir>", "vault directory", process.env.ENGRAM_VAULT ?? process.cwd());

const vaultRoot = () => resolve(program.opts().vault);

function openVault(opts: { watch?: boolean } = {}): VaultIndexer {
  const root = vaultRoot();
  if (!existsSync(resolve(root, ".engram"))) {
    console.error(`no .engram/ in ${root} — run \`engram init\` first`);
    process.exit(1);
  }
  const idx = new VaultIndexer(root);
  if (opts.watch) idx.startWatcher();
  return idx;
}

const out = (o: unknown, json: boolean) =>
  console.log(json ? JSON.stringify(o, null, 2) : typeof o === "string" ? o : JSON.stringify(o, null, 2));

program
  .command("init [dir]")
  .description("create .engram/ in a (new or existing) vault directory")
  .action((dir?: string) => {
    const root = resolve(dir ?? vaultRoot());
    initVault(root);
    console.log(`initialized engram vault at ${root}`);
  });

program
  .command("index")
  .description("scan vault and (re)build the index")
  .option("--rebuild", "drop and rebuild the whole index")
  .option("--no-embed", "skip vector embeddings (lexical index only)")
  .action(async (opts) => {
    const root = vaultRoot();
    initVault(root);
    const idx = new VaultIndexer(root);
    if (opts.rebuild) {
      idx.db.db.exec("DELETE FROM chunks_vec; DELETE FROM chunks_fts; DELETE FROM facts; DELETE FROM chunk_entities; DELETE FROM entities; DELETE FROM links; DELETE FROM tags; DELETE FROM chunks; DELETE FROM files;");
    }
    idx.onProgress = (s) => process.stderr.write(`\r${s.phase}: ${s.done}`);
    const stats = await idx.scan({ embed: opts.embed });
    console.log(
      `\nindexed ${stats.indexed}/${stats.scanned} files, ${stats.chunks} chunks, ${stats.embedded} embedded in ${stats.ms}ms`
    );
    idx.stop();
  });

program
  .command("search <query>")
  .description("ranked snippets; --budget caps returned tokens")
  .option("-b, --budget <n>", "token budget", "1024")
  .option("--json", "json output")
  .action(async (query, opts) => {
    const idx = openVault();
    const hits = await search(idx.db, query, { budgetTokens: +opts.budget });
    if (opts.json) out(hits, true);
    else {
      for (const h of hits) {
        console.log(`\x1b[36m${h.path}${h.headingPath ? " # " + h.headingPath : ""}\x1b[0m  (${h.startLine}-${h.endLine})  score=${h.score.toFixed(3)} [${h.channels.join("+")}]`);
        console.log(h.snippet.slice(0, 300).replace(/\n/g, " ") + "\n");
      }
    }
    idx.stop();
  });

program
  .command("recall <question>")
  .description("cited, token-budgeted context answering a question")
  .option("-b, --budget <n>", "token budget", "2048")
  .option("--json", "json output")
  .action(async (question, opts) => {
    const idx = openVault();
    const r = await recall(idx.db, question, { budgetTokens: +opts.budget });
    if (opts.json) out(r, true);
    else console.log(r.context);
    idx.stop();
  });

program
  .command("read <path>")
  .description("read a note or one --section")
  .option("-s, --section <heading>")
  .action((path, opts) => {
    const idx = openVault();
    if (opts.section) {
      const s = readSection(idx.db, path, opts.section);
      console.log(s ? s.text : `section not found`);
    } else {
      const t = readNote(idx.vaultRoot, path);
      console.log(t ?? `not found: ${path}`);
    }
    idx.stop();
  });

program
  .command("outline <path>")
  .description("note structure: headings, links, tags, dates")
  .action((path) => {
    const idx = openVault();
    const o = noteOutline(idx.db, path.endsWith(".md") ? path : `${path}.md`);
    console.log(o ? JSON.stringify(o, null, 2) : `not found: ${path}`);
    idx.stop();
  });

program
  .command("related <path>")
  .description("backlinks, outlinks, similar notes")
  .option("--json")
  .action((path, opts) => {
    const idx = openVault();
    out(related(idx.db, path.endsWith(".md") ? path : `${path}.md`), !!opts.json);
    idx.stop();
  });

program
  .command("timeline <entity>")
  .description("dated mentions/facts about an entity")
  .option("--json")
  .action((entity, opts) => {
    const idx = openVault();
    out(timeline(idx.db, entity), !!opts.json);
    idx.stop();
  });

program
  .command("write <path> [content]")
  .description("create/overwrite a note (content arg or stdin)")
  .action(async (path, content) => {
    const idx = openVault();
    const body = content ?? readFileSync(0, "utf8"); // stdin
    out(writeNote(idx, path, body), false);
    idx.stop();
  });

program
  .command("append <path> [content]")
  .description("append to a note; --heading to insert under a section")
  .option("-h, --heading <name>")
  .action(async (path, content, opts) => {
    const idx = openVault();
    const body = content ?? readFileSync(0, "utf8");
    out(appendNote(idx, path, body, opts.heading), false);
    idx.stop();
  });

program
  .command("daily [date]")
  .description("get/create daily note (YYYY-MM-DD, default today)")
  .action((date) => {
    const idx = openVault();
    out(dailyNote(idx, loadConfig(idx.vaultRoot), date), false);
    idx.stop();
  });

program
  .command("notes [prefix]")
  .description("list note paths")
  .action((prefix) => {
    const idx = openVault();
    for (const p of listNotes(idx, prefix ?? "")) console.log(p);
    idx.stop();
  });

program
  .command("stats")
  .description("vault + index counts")
  .action(() => {
    const idx = openVault();
    out(idx.db.stats(), false);
    idx.stop();
  });

program
  .command("serve")
  .description("REST API + web UI + MCP over HTTP at /mcp")
  .option("-p, --port <n>", "port", "7123")
  .action(async (opts) => {
    const idx = openVault({ watch: true });
    const stats = await idx.scan();
    console.log(`index: ${stats.chunks} chunks (${stats.indexed} updated, ${stats.embedded} embedded)`);
    startServer(idx, +opts.port);
  });

program
  .command("mcp")
  .description("run MCP server on stdio (for Claude Desktop/Cursor/etc)")
  .action(async () => {
    const idx = openVault();
    // ensure index exists & is fresh enough — scan in foreground (no embeddings on cold start)
    await idx.scan({ embed: false });
    idx.queueEmbed();
    idx.startWatcher();
    await serveStdio(idx);
  });

program.parseAsync().catch((e) => {
  console.error(e);
  process.exit(1);
});
