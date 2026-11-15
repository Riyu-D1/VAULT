# Engram — Architecture

One TypeScript codebase, one binary: `engram`. Plain-Markdown vault is the
source of truth; a single-file SQLite index (`<vault>/.engram/index.db`)
accelerates search/graph/memory queries and can be rebuilt at any time.

```
┌─────────────────────────── engram ───────────────────────────┐
│  ui/  (Vite+React SPA, served statically by `engram serve`)   │
├──────────────────────────────────────────────────────────────┤
│  src/mcp     MCP server (stdio + streamable HTTP)             │
│  src/cli     engram <cmd>                                     │
│  src/server  REST API + static UI + watcher fan-out           │
├──────────────────────────────────────────────────────────────┤
│  src/core                                                   │
│   ├─ parse.ts    md → frontmatter, blocks, links, tags, dates │
│   ├─ scan.ts     vault walker (md files, ignores dotdirs)     │
│   ├─ db.ts       schema + queries (better-sqlite3)            │
│   ├─ index.ts    incremental indexer + chokidar watcher       │
│   ├─ embed.ts    transformers.js snowflake-arctic-embed-s     │
│   ├─ retrieve.ts hybrid recall: bm25+vec+graph+temporal, RRF, │
│   │              token-budget packing, progressive disclosure │
│   └─ vault.ts    note CRUD, daily notes, templates            │
└──────────────────────────────────────────────────────────────┘
        source of truth: <vault>/**/*.md   (Obsidian-compatible)
```

## Storage

`<vault>/.engram/` holds `index.db`, `config.json`, `templates/`, and the HF
model cache pointer (models themselves live in `~/.engram/models` shared across
vaults). Everything under `.engram/` is regenerable except `config.json` and
`templates/`; `.engram/index.db` is added to `.gitignore` on first init.

### Schema (SQLite)

- `files(path PK, mtime, size, hash, title, frontmatter_json, created, modified)`
- `chunks(id PK, path, heading_path, seq, text, start_line, end_line, tokens, mtime, created)`
  — one chunk ≈ one heading section (merged if < ~120 tokens, split if > ~800).
- `chunks_fts` — FTS5(content=text + heading_path + path), `bm25()` ranking.
- `chunks_vec` — vec0 virtual table (384-dim float32 cosine, sqlite-vec).
- `links(src_path, dst_target, dst_path?, kind)` — kind: wiki|embed|heading|block; unresolved targets kept (Obsidian does this).
- `tags(path, tag)` — from frontmatter `tags` + inline `#tag` (not in code blocks).
- `entities(name PK, canonical, kind)` + `chunk_entities(chunk_id, entity)` —
  wikilink targets become entities for free; capitalized-phrase extraction adds
  more. Feeds the graph-recall channel and `timeline(entity)`.
- `facts(chunk_id, text, valid_from, valid_to, entity)` — dated statements
  extracted cheaply (frontmatter `date`, ISO dates, "since/from/until" markers).
  Lightweight Zep-style validity windows without LLM cost.
- `summaries(scope PK, path, text)` — extractive note/folder/vault summaries
  (first paragraph + heading skeleton; LLM-written summaries are opt-in).
- `meta(key, value)` — schema version, index state.

## Indexer

1. Walk vault (`**/*.md`, skip `.*/`, `node_modules`, attachments dirs by config).
2. Per file: hash → unchanged? skip : reparse → replace rows in one txn.
3. Embed queue: chunks needing vectors go to a background batcher
   (batch 32, snowflake-arctic-embed-s q8). `files.embedded=0/1` flag.
4. Watcher (chokidar): debounce 300ms → same incremental path. UI gets SSE.
5. `engram index --rebuild` drops and rebuilds everything.

Chunking rules: split on ATX headings; a chunk keeps `heading_path`
("Parent > Child") so snippets are self-describing; setext `===`/`---` and
list blocks merge into their section. Code fences never split mid-fence.
Date extraction: frontmatter `date|created`, `YYYY-MM-DD` filename prefix,
file birth/mtime as fallback.

## Retrieval engine (`retrieve.ts`)

`recall(query, {budget_tokens=2048, kinds, since, until, k=40})`:

1. **Channels** (parallel, each returns up to `k` candidates):
   - `bm25`: FTS5 `bm25(chunks_fts)` on ANDed/ORED terms w/ prefix match.
   - `vec`: sqlite-vec KNN on query embedding (skipped until model loaded).
   - `graph`: seed = entities mentioned in query ∩ entity table → chunks linked
     via `chunk_entities` + 1-hop `links` expansion.
   - `temporal`: when query has date words/range (parser: ISO, "last week",
     month names relative to `now`), restrict/boost chunks whose dates overlap.
2. **Fuse**: Reciprocal Rank Fusion (k=60), small boosts: exact title match
   ×1.5, tag match ×1.2, recency ×(≤1.1 within `since/until`).
3. **Pack**: sort by RRF; emit snippets trimmed to ~`snippet_tokens` (default
   180) until `budget_tokens` exhausted. Every item carries
   `{path, heading_path, lines, score, channels, date}` → citable.
4. **Progressive disclosure**: `recall`/`search` never return whole notes;
   `read(path, section?)` and `outline(path)` fetch structure/full text on
   demand. `related(path)` = backlinks+outlinks+nearest-vec neighbors.

`recall` also assembles a **context block**: token-budgeted, citation-tagged
(`[n] path#heading`) markdown the agent can paste into a prompt — this is the
"answer context" format used by the benchmark harness.

## Agent interfaces

### MCP tools (stdio + streamable HTTP at `/mcp`)
Terse descriptions (agent context is precious):

| tool | args → returns |
|---|---|
| `search` | `query, budget_tokens?, since?, until?` → ranked snippets+refs |
| `recall` | `question, budget_tokens?` → cited context block (search+pack+temporal+graph) |
| `read` | `path, section?` → note text or one heading section |
| `outline` | `path` → title, headings w/ line ranges, links, tags |
| `related` | `path` → backlinks, outlinks, semantically-nearest notes |
| `timeline` | `entity` → dated facts/mentions ascending |
| `write_note` | `path, content` → create/overwrite (w/ frontmatter) |
| `append_note` | `path, content, section?` → append at end or under heading |
| `daily` | `date?` → get/create daily note, returns path |
| `vault_stats` | → counts, index freshness |

### CLI
`engram init <dir>`, `index [--rebuild]`, `search <q> [--budget N] [--json]`,
`recall <q>`, `read <path> [--section H]`, `related <path>`,
`timeline <entity>`, `write`/`append`, `daily`, `serve [--port]`,
`mcp` (stdio), `stats`. All query commands accept `--json`.

### REST (`engram serve`, default :7123)
`/api/search`, `/api/recall`, `/api/notes/*` (CRUD, outline, related),
`/api/timeline/:entity`, `/api/daily`, `/api/stats`, `/api/graph`,
`/api/events` (SSE for index progress), static `/` → UI.

### Agent Skill
`skills/engram/SKILL.md` — teaches: `recall` first, `outline`→`read section`
to drill, `timeline` for "what changed", budget discipline, cite paths.

## Human UI (`ui/`)

Vite + React + TypeScript SPA, served by `engram serve` (browser app; a Tauri
wrapper is a non-goal for v1 — see DECISIONS.md).

- Editor: CodeMirror 6 (markdown + `[[` autocomplete via @codemirror/autocomplete),
  side-by-side live preview (markdown-it + wikilink/embed/callout plugins).
- Sidebar: file tree, search box, tags, daily-note button.
- Panels: backlinks + unlinked mentions, outline, related-notes (AI panel:
  semantic neighbors, suggested links, stale-note flag via contradiction-of-date
  heuristic), entity timeline drawer.
- Graph view: canvas force-directed graph of `links` (own impl., ~200 LOC,
  no dep); click→open, drag, zoom, local-graph mode.
- Command palette (Cmd-K), quick switcher (Cmd-P), dark/light themes (CSS vars),
  keyboard-first navigation, frontmatter properties editor, templates, daily
  notes calendar-lite.

## Sync
None built-in beyond being file-friendly: vault is plain files → git, Syncthing,
iCloud all work. `engram` never locks or rewrites files it didn't write.
No telemetry, ever.

## Testing / perf targets
- vitest: parser, indexer, retrieval fusion, budget packing, MCP tools (in-proc
  client), REST, e2e happy paths; Playwright for UI smoke.
- Target: 50k-note vault cold-index < 10 min incl. embeddings on an M-series
  laptop; p50 query < 150 ms, p95 < 500 ms; RSS < 1.5 GB.
- CI (GitHub Actions): lint (tsc --noEmit + eslint), vitest, bench smoke
  (20 LongMemEval questions, tiny model) — gated green.
