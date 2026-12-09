import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { VaultIndexer } from "../core/index.js";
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
import { remember, listFacts, memoryStats, entityProfile } from "../core/memory.js";
import { retainMemory, recallMemory, reflectMemory, listMemoryBanks, listConflicts, writeMemoryBlock, listMemoryBlocks } from "../core/agentMemory.js";
import { unlinkedMentions, autoLinkSuggestions, queryProperties } from "../core/obsidian.js";
import { fileHistory, restoreFile, snapshot } from "../core/history.js";

const txt = (o: unknown) => ({ content: [{ type: "text" as const, text: String(o) }] });
const json = (o: unknown) => txt(JSON.stringify(o, null, 0));

export function createMcpServer(idx: VaultIndexer): McpServer {
  const cfg = loadConfig(idx.vaultRoot);
  const srv = new McpServer(
    { name: "engram", version: "0.1.0" },
    { instructions: "Local-first markdown knowledge base. Prefer recall/search with a token budget, then drill down with outline/read." }
  );

  srv.registerTool(
    "recall",
    {
      description: "Cited, token-budgeted context answering a question about the vault. Use first.",
      inputSchema: {
        question: z.string(),
        budget_tokens: z.number().int().min(64).max(32000).default(2048),
      },
    },
    async ({ question, budget_tokens }) => {
      const r = await recall(idx.db, question, { budgetTokens: budget_tokens });
      return json({ context: r.context, tokens: r.tokensUsed, n: r.hits.length });
    }
  );

  srv.registerTool(
    "search",
    {
      description: "Ranked note snippets matching a query. Optional date range (ISO).",
      inputSchema: {
        query: z.string(),
        budget_tokens: z.number().int().min(64).max(32000).default(1024),
        since: z.string().optional(),
        until: z.string().optional(),
      },
    },
    async ({ query, budget_tokens, since, until }) => {
      const hits = await search(idx.db, query, { budgetTokens: budget_tokens, since, until });
      return json(
        hits.map((h) => ({
          path: h.path,
          heading: h.headingPath,
          lines: `${h.startLine}-${h.endLine}`,
          date: h.dates[0] ?? null,
          snippet: h.snippet,
        }))
      );
    }
  );

  srv.registerTool(
    "outline",
    {
      description: "Note structure: title, headings w/ line ranges, links, tags, dates.",
      inputSchema: { path: z.string() },
    },
    async ({ path }) => {
      const o = noteOutline(idx.db, path.endsWith(".md") ? path : `${path}.md`);
      return o ? json(o) : txt(`not found: ${path}`);
    }
  );

  srv.registerTool(
    "read",
    {
      description: "Read a note, or only one section by heading name.",
      inputSchema: { path: z.string(), section: z.string().optional() },
    },
    async ({ path, section }) => {
      const p = path.endsWith(".md") ? path : `${path}.md`;
      if (section) {
        const s = readSection(idx.db, p, section);
        return s ? txt(s.text) : txt(`section not found: ${section} in ${p}`);
      }
      const full = readNote(idx.vaultRoot, p);
      return full !== null ? txt(full) : txt(`not found: ${p}`);
    }
  );

  srv.registerTool(
    "related",
    {
      description: "Backlinks, outlinks, and semantically similar notes for a note.",
      inputSchema: { path: z.string() },
    },
    async ({ path }) => {
      const p = path.endsWith(".md") ? path : `${path}.md`;
      return json(related(idx.db, p));
    }
  );

  srv.registerTool(
    "timeline",
    {
      description: "Dated mentions/facts about an entity, oldest first.",
      inputSchema: { entity: z.string() },
    },
    async ({ entity }) => json(timeline(idx.db, entity))
  );

  srv.registerTool(
    "write_note",
    {
      description: "Create or overwrite a note (markdown). Adds frontmatter if absent.",
      inputSchema: { path: z.string(), content: z.string() },
    },
    async ({ path, content }) => json(writeNote(idx, path, content))
  );

  srv.registerTool(
    "append_note",
    {
      description: "Append markdown to a note, optionally under a named heading.",
      inputSchema: {
        path: z.string(),
        content: z.string(),
        heading: z.string().optional(),
      },
    },
    async ({ path, content, heading }) => json(appendNote(idx, path, content, heading))
  );

  srv.registerTool(
    "daily",
    {
      description: "Get (creating if needed) the daily note for a date (YYYY-MM-DD, default today).",
      inputSchema: { date: z.string().optional() },
    },
    async ({ date }) => json(dailyNote(idx, cfg, date))
  );

  srv.registerTool(
    "list_notes",
    {
      description: "List note paths, optionally filtered by folder prefix.",
      inputSchema: { prefix: z.string().optional() },
    },
    async ({ prefix }) => {
      const notes = listNotes(idx, prefix ?? "");
      return json({ notes, count: notes.length });
    }
  );

  srv.registerTool(
    "remember",
    {
      description: "Durable user memory write, stored as provenance-rich Markdown in the daily note.",
      inputSchema: { content: z.string(), date: z.string().optional() },
    },
    async ({ content, date }) => json(remember(idx, content, date))
  );

  srv.registerTool(
    "memory_facts",
    {
      description: "List structured memory facts, optionally filtered by entity/status.",
      inputSchema: { entity: z.string().optional(), status: z.string().optional(), limit: z.number().int().max(500).default(100) },
    },
    async ({ entity, status, limit }) => json(listFacts(idx.db, { entity, status, limit }))
  );

  srv.registerTool(
    "entity_profile",
    {
      description: "Facts and consolidated observations about one entity.",
      inputSchema: { entity: z.string() },
    },
    async ({ entity }) => json(entityProfile(idx.db, entity))
  );

  srv.registerTool(
    "memory_stats",
    {
      description: "Counts of facts, active/superseded memory, observations, and entities.",
      inputSchema: {},
    },
    async () => json(memoryStats(idx.db))
  );

  srv.registerTool(
    "retain",
    {
      description: "Hindsight-style retain: write content to a named memory bank with agent/source provenance.",
      inputSchema: {
        bank: z.string(), content: z.string(), agent: z.string().optional(),
        source_type: z.string().optional(), source_ref: z.string().optional(), timestamp: z.string().optional(),
      },
    },
    async (args) => json(retainMemory(idx, { bank: args.bank, content: args.content, agent: args.agent, sourceType: args.source_type, sourceRef: args.source_ref, timestamp: args.timestamp }))
  );

  srv.registerTool(
    "memory_recall",
    {
      description: "Recall a named per-agent memory bank with provenance-preserving evidence.",
      inputSchema: { bank: z.string(), question: z.string(), agent: z.string().optional(), budget_tokens: z.number().int().min(64).max(32000).default(2048) },
    },
    async ({ bank, question, agent, budget_tokens }) => json(await recallMemory(idx, bank, question, { agent, budgetTokens: budget_tokens }))
  );

  srv.registerTool(
    "reflect",
    {
      description: "Consolidate a memory bank and produce a deterministic conflict/state reflection.",
      inputSchema: { bank: z.string(), topic: z.string().optional(), agent: z.string().optional(), persist: z.boolean().default(false) },
    },
    async ({ bank, topic, agent, persist }) => json(reflectMemory(idx, bank, { topic, agent, persist }))
  );

  srv.registerTool(
    "write_memory_block",
    {
      description: "Create or update a Letta-style always-visible labeled memory block in a bank.",
      inputSchema: { bank: z.string(), label: z.string(), value: z.string(), agent: z.string().optional(), description: z.string().optional(), read_only: z.boolean().optional() },
    },
    async ({ bank, label, value, agent, description, read_only }) => json(writeMemoryBlock(idx, bank, label, value, { agent, description, readOnly: read_only }))
  );

  srv.registerTool(
    "memory_blocks",
    { description: "List always-visible labeled memory blocks in a bank.", inputSchema: { bank: z.string() } },
    async ({ bank }) => json(listMemoryBlocks(idx, bank))
  );

  srv.registerTool(
    "memory_banks",
    { description: "List memory banks, fact counts, and access policy.", inputSchema: {} },
    async () => json(listMemoryBanks(idx))
  );

  srv.registerTool(
    "memory_conflicts",
    { description: "List open contradictory memory values with provenance.", inputSchema: { bank: z.string().optional() } },
    async ({ bank }) => json(listConflicts(idx, bank))
  );

  srv.registerTool(
    "unlinked_mentions",
    { description: "Obsidian-style unlinked mentions of a note title.", inputSchema: { path: z.string() } },
    async ({ path }) => json(unlinkedMentions(idx.db, path.endsWith(".md") ? path : `${path}.md`))
  );

  srv.registerTool(
    "autolink_suggestions",
    { description: "Exact-title unlinked mentions that can be converted to wikilinks, with confidence and reason.", inputSchema: { path: z.string() } },
    async ({ path }) => json(autoLinkSuggestions(idx.db, path.endsWith(".md") ? path : `${path}.md`))
  );

  srv.registerTool(
    "query_properties",
    {
      description: "Bases-style structured query over Markdown YAML properties.",
      inputSchema: { path: z.string().optional(), tag: z.string().optional(), where: z.record(z.string(), z.unknown()).optional(), sort: z.string().optional(), limit: z.number().int().max(5000).optional() },
    },
    async (args) => json(queryProperties(idx.db, args))
  );

  srv.registerTool(
    "note_history",
    { description: "Git-backed version history for a note.", inputSchema: { path: z.string() } },
    async ({ path }) => json(fileHistory(idx, path))
  );

  srv.registerTool(
    "snapshot_note",
    { description: "Commit a git-backed snapshot of one note or the vault.", inputSchema: { path: z.string().optional(), message: z.string().optional() } },
    async ({ path, message }) => json(snapshot(idx, path, message))
  );

  srv.registerTool(
    "restore_note",
    { description: "Undo/restore a note to a git revision; the restore is itself committed.", inputSchema: { path: z.string(), sha: z.string() } },
    async ({ path, sha }) => json(restoreFile(idx, path, sha))
  );

  srv.registerTool(
    "vault_stats",
    {
      description: "Vault + index counts and freshness.",
      inputSchema: {},
    },
    async () => json(idx.db.stats())
  );

  return srv;
}

export async function serveStdio(idx: VaultIndexer): Promise<void> {
  const srv = createMcpServer(idx);
  await srv.connect(new StdioServerTransport());
}
