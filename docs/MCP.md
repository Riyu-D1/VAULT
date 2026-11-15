# Engram MCP tool reference

Transports: **stdio** (`engram -v <vault> mcp`) and **streamable HTTP**
(`POST /mcp` on `engram serve`, default :7123). Same tools on both.

Tool descriptions are deliberately terse — they ship inside the agent's
context. All paths are vault-relative (`Projects/Apollo.md`; the `.md`
suffix may be omitted on tools that take `path`).

| Tool | Args | Returns | When to use |
|---|---|---|---|
| `recall` | `question`, `budget_tokens?` (default 2048, max 32000) | `{context, tokens, n}` — cited context block `[n] path#heading (date)` | **Start here** for any question about the vault. Hybrid BM25+vec+graph+temporal retrieval packed under budget. |
| `search` | `query`, `budget_tokens?` (1024), `since?`, `until?` (ISO dates) | ranked `[{path, heading, lines, date, snippet}]` | Keyword-ish lookups, date-windowed queries ("since 2026-03-01"). |
| `outline` | `path` | `{title, headings[{path, lines}], links, tags, dates}` | Decide which section to read (~50–200 tokens). |
| `read` | `path`, `section?` | note text or the named section's text | Fetch a section identified via `outline` or a `search` heading. |
| `related` | `path` | `{backlinks, outlinks, similar}` | Graph neighbours + semantically similar notes. |
| `timeline` | `entity` | dated facts/mentions, oldest→newest | "What changed about X", contradiction hunting. |
| `list_notes` | `prefix?` | `{notes[], count}` | Enumerate the vault / a folder. |
| `write_note` | `path`, `content` | created/updated note | Create or overwrite a note (reindexed immediately). |
| `append_note` | `path`, `content`, `heading?` | updated note | Append under a section rather than rewriting. |
| `daily` | `date?` (YYYY-MM-DD, default today) | daily note path + content | Journal-style entries. |
| `vault_stats` | — | index counts + freshness | Health check. |

## Token-budget discipline

Every retrieval tool accepts `budget_tokens`. Recommended:
- lookups: 500–1500 · synthesis questions: 2000–4000 · deep dives: recall
  first, then `read` one section rather than raising the budget.

## Progressive disclosure pattern

```
question ──▶ recall(q, 2048) ──▶ enough? answer with [n] citations
                  │ no
                  ▼
        outline(top path) → read(path, section) → answer
```

`channels` on a hit tells you how it matched: `bm25` (lexical), `vec`
(semantic similarity), `graph` (entity/link neighbourhood). `temporal`
constraints come from `since`/`until` args or date words in the query.

## Client config snippets

Claude Desktop / Cursor:
```json
{ "mcpServers": { "engram": {
  "command": "engram", "args": ["-v", "/path/to/vault", "mcp"] } } }
```

HTTP (Devin/agents with URL-based MCP):
`http://localhost:7123/mcp` after `engram -v /path/to/vault serve`.
