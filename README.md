# Engram

**A local-first, open-source knowledge base** — an Obsidian-compatible vault for
humans, and a token-efficient, high-accuracy memory layer for AI agents.

- 📝 **Your notes stay yours.** Plain Markdown files on disk are the source of
  truth. Point Engram at an existing Obsidian vault — it reads, never mutates
  structure. The SQLite index is a rebuildable cache.
- 🤖 **Agents get memory without burning context.** An MCP server answers
  "what do I know about X" in ~1.2k tokens instead of reading whole files.
- 🔌 **Fully offline.** Local embeddings (Ollama or ONNX), local LLMs, no
  telemetry, no account, no paid tier. Ever.
- ⚖️ **MIT licensed.**

## Quickstart

```bash
npm install -g engram        # or: npx engram (packaging TBD, run from source below)
engram -v /path/to/vault index
engram -v /path/to/vault serve          # → http://localhost:7123
```

From source:

```bash
git clone <repo> && cd engram && npm install && npm run build && npm run ui:build
node dist/cli.js -v ~/notes serve
```

Open http://localhost:7123 — file browser, CodeMirror editor with
`[[wikilink]]` autocomplete, live preview, backlinks, graph, semantic search,
daily notes, command palette (`⌘K`), dark mode.

| Editor + preview | Graph |
|---|---|
| ![editor](docs/shots/editor.png) | ![graph](docs/shots/graph.png) |

## Connect an AI agent

Engram speaks MCP over **stdio** and **HTTP** (`/mcp`).

**Claude Desktop / Cursor / any MCP client** — add to your config:

```json
{
  "mcpServers": {
    "engram": {
      "command": "engram",
      "args": ["-v", "/path/to/vault", "mcp"]
    }
  }
}
```

Or over HTTP: `http://localhost:7123/mcp` (after `engram serve`).

**Devin** — enable the `engram` MCP server pointing at your vault, or install
the packaged skill at `skills/engram/SKILL.md` which teaches progressive
disclosure (outline → section → full note).

### MCP tools

`search(query, budget_tokens, since?, until?)` ·
`recall(question, budget_tokens)` · `outline(path)` ·
`read(path, section?)` · `related(path)` · `timeline(entity)` ·
`list_notes(prefix?)` · `write_note(path, content)` ·
`append_note(path, content, heading?)` · `daily(date?)` · `vault_stats()` ·
`remember(content)` · `memory_facts(entity?, status?)` ·
`entity_profile(entity)` · `memory_stats()`

Every retrieval tool takes a **token budget** — agents control exactly how much
context a query may consume.

## Benchmarks

Retrieval is query-aware and hybrid: BM25 + exact lexical + vector + graph + title + temporal + structured-fact channels, fused with RRF, marginally diversified across evidence facets, and packed under a token budget. Memory extraction is deterministic and provenance-preserving: preferences/profile facts are typed, active facts supersede stale values, and consolidated observations point back to Markdown evidence. Measured on LongMemEval / LoCoMo against published and
local baselines — full methodology and per-category tables in
[`bench/RESULTS.md`](bench/RESULTS.md).

| | accuracy | context tokens/question | tool calls |
|---|---|---|---|
| Engram (progressive disclosure) | **98%** | 1,203 | 1.0 |
| Agent reading files directly | 54% | 1,189 | 4.4 |

*Deterministic 50-question agent eval over a 104-note vault
(`npx tsx bench/agent.ts`). LongMemEval/LoCoMo numbers land in RESULTS.md as
runs complete.*

## How it works

```
markdown files ──scan──▶ parse (frontmatter, wikilinks, tags, dates,
  (source of truth)      entities, facts, heading-aware chunks)
                              │
                              ▼
                    SQLite index (FTS5 + sqlite-vec,
                    links, backlinks, facts, entities)
                              │
        ┌─────────────────────┼──────────────────────┐
        ▼                     ▼                      ▼
   hybrid retrieval       MCP server            REST + Web UI
   BM25 ⊕ vec ⊕ graph    stdio + HTTP           editor · graph
   ⊕ temporal, RRF,      11 tools               search · daily
   token budget                                notes · palette
```

- **Indexer**: file watcher, incremental re-index by content hash, wikilink
  resolution (Obsidian basename rules), entity/temporal-fact extraction.
- **Retrieval**: query-type analysis (lookup/preference/update/count/order/
  temporal), robust relative-date parsing, reciprocal-rank fusion across lexical,
  vector, graph, title, temporal, and structured-fact channels; marginal-relevance
  evidence diversification; result packing under `budget_tokens` with per-file diversity.
- **Memory layer**: deterministic typed facts (`favorite`, `uses`, `lives_in`,
  `works_at`, episodic mentions), validity/status tracking, supersession, and
  evidence-backed observations. Notes remain the source of truth; derived memory
  is rebuildable.
- **Embeddings**: Ollama (`nomic-embed-text`) preferred;
  `@huggingface/transformers` ONNX fallback; BM25-only if neither is
  available. All local.
- **Sync**: plain files → use git, Syncthing, iCloud, whatever you like.

## CLI

```
engram -v <vault> index [--rebuild] [--no-embed]
engram -v <vault> search <query> [-b 1024] [--json]
engram -v <vault> recall <question> [-b 2048] [--json]
engram -v <vault> read <path> [-s "Section"]
engram -v <vault> outline <path> | related <path> | timeline <entity>
engram -v <vault> write <path> | append <path> [-h "Section"]
engram -v <vault> daily | stats | serve [-p 7123] | mcp
```

## Docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — module layout & data flow
- [`docs/MCP.md`](docs/MCP.md) — MCP tool reference
- [`docs/CLI.md`](docs/CLI.md) — CLI reference
- [`docs/RESEARCH.md`](docs/RESEARCH.md) — competitive analysis & benchmark survey
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — decision log
- [`bench/RESULTS.md`](bench/RESULTS.md) — benchmark methodology + tables
- [`skills/engram/SKILL.md`](skills/engram/SKILL.md) — agent usage skill

## Status

Alpha but functional. The core loop works end-to-end (index → retrieve → answer → judge), deterministic memory consolidation is active, and the UI is usable daily. Optional LLM consolidation, richer relation extraction, WebGL-scale graph layout, and desktop packaging remain in progress. See `docs/DECISIONS.md` for what's chosen
and why.
