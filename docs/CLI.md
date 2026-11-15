# Engram CLI reference

`engram` — one binary for indexing, querying, serving, and MCP. Global flag:
`-v, --vault <dir>` (default `$ENGRAM_VAULT` else cwd). Query commands print
human-readable output; `--json` for machine consumption.

## Commands

| Command | Args / flags | What it does |
|---|---|---|
| `init [dir]` | — | Create `.engram/` (config, index dir, templates). Idempotent. |
| `index` | `--rebuild` drop all rows first · `--no-embed` lexical only | Scan + incrementally reindex the vault. |
| `search <query>` | `-b, --budget <tok>` (1024) · `--json` | Ranked snippets with paths, headings, dates, match channels. |
| `recall <question>` | `-b, --budget <tok>` (2048) · `--json` | Cited context block for an agent to answer from. |
| `read <path>` | `-s, --section <heading>` | Print a note or one section. |
| `outline <path>` | — | Title, heading tree w/ line ranges, links, tags, dates (JSON). |
| `related <path>` | `--json` | Backlinks, outlinks, semantically similar notes. |
| `timeline <entity>` | `--json` | Dated mentions/facts about a person/project, oldest→newest. |
| `write <path> [content]` | content or stdin | Create/overwrite a note (reindexed). |
| `append <path> [content]` | `-h, --heading <name>` | Append to a note, optionally under a section. |
| `daily [date]` | `YYYY-MM-DD`, default today | Get/create `Daily/<date>.md`. |
| `stats` | — | File/chunk/entity/link counts, index freshness. |
| `serve` | `-p, --port <n>` (7123) | REST API + web UI + MCP-over-HTTP at `/mcp` + SSE `/api/events`. Starts the file watcher. |
| `mcp` | — | MCP server on stdio for Claude Desktop/Cursor/etc. Indexes first (no embeddings on cold start; embeds queue in background). |

## Environment

| Var | Effect |
|---|---|
| `ENGRAM_VAULT` | default vault dir for all commands |
| `ENGRAM_EMBED_BACKEND` | `ollama` (default auto), `transformers`, `none`/`off` → BM25-only |
| `OLLAMA_HOST` | Ollama endpoint (default `http://localhost:11434`) |
| `ENGRAM_OLLAMA_EMBED_MODEL` | Ollama embedding model (default `nomic-embed-text`) |
| `ENGRAM_EMBED_MODEL` | Transformers.js fallback model (default `Snowflake/snowflake-arctic-embed-s`) |

## Examples

```bash
engram -v ~/notes init
engram -v ~/notes index                 # first scan
engram -v ~/notes recall "what did I decide about the Zephyr latch?" -b 3000
engram -v ~/notes search "thermal" --json
engram -v ~/notes serve                 # UI at http://localhost:7123
```
