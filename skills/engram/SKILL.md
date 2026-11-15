---
name: engram
description: Query an Engram knowledge vault efficiently — progressive disclosure (outline → section → full note), token-budgeted retrieval, and temporal/entity-aware recall for persistent agent memory.
---

# Engram

Engram is a local-first Markdown knowledge base with a hybrid (BM25 + vector + graph + temporal) index. It exposes an MCP server and a REST API. Markdown files are the source of truth; the SQLite index is a rebuildable cache.

## Golden rule: progressive disclosure

Never read whole notes to find something. Spend tokens in this order:

1. **`search(query, budget_tokens)`** — get ranked *snippets* with paths, headings, and dates. Usually enough.
2. **`get_outline(path)`** — a note's heading tree, tags, links, and dates (~50-200 tokens). Decide which section you need.
3. **`read(path, section)`** — fetch only the section you identified.
4. `read(path)` with no section — only when you truly need the whole note.

Use `budget_tokens` on every search/recall call. Prefer 500–1500 for lookups, 2000–4000 for synthesis questions.

## Tools (MCP)

- `search(query, budget_tokens?, since?, until?)` → ranked snippets `{path, heading, dates, snippet, channels}`.
- `recall(question, budget_tokens?)` → a compact cited context `[1] path#heading (date) …` ready to answer from. Start here for questions.
- `get_outline(path)` → `{title, headings[{path, lines}], links, tags, dates}`.
- `read(path, section?)` → note or section text.
- `related(path)` → `{backlinks, outlinks, similar}` — graph + vector neighbors.
- `timeline(entity)` → dated facts about a person/project, oldest→newest.
- `list_notes(prefix?)` → note paths (filter by folder prefix).
- `write_note(path, content)` / `append_note(path, content, heading?)` → create/update notes.
- `daily_note(date?)` → open/create `Daily/YYYY-MM-DD.md`.
- `stats()` → index counts.

## Recipes

**"What do I know about X?"** → `recall("X …", 2048)`. If the answer needs more, `read` the top-cited path's relevant section.

**"What changed in project Y since March?"** → `timeline("Y")` then `search("Y", since="YYYY-03-01")`. Dates on results let you filter without reading.

**"Find contradictions about Z"** → `recall("Z", 3000)`, then `timeline("Z")` — dated facts in conflict are contradictions; cite both dates.

**"Summarize my notes on X"** → `search(X)` → `get_outline(top paths)` → `read` only the sections that matter.

**Writing** → prefer `append_note` with a `heading` to add under a section rather than rewriting whole notes. New facts belong in `daily_note` or an existing topic note; use `[[wikilinks]]` to connect.

## Conventions

- Paths are vault-relative (`Projects/Apollo.md`). `[[Alice Chen]]` resolves to `People/Alice Chen.md` by basename — link by title, not path.
- `channels` tells you how a hit matched: `bm25` (lexical), `vec` (semantic), `graph` (linked from a strong hit), `temporal`.
- Facts are dated where the vault records dates; `since`/`until` take `YYYY-MM-DD`.
- The index updates automatically via file watching; writes are indexed within ~1s.

## REST equivalent

`POST /api/search`, `POST /api/recall`, `GET /api/notes/{path}?format=outline|related&section=`, `GET /api/timeline/{entity}`, `GET /api/notes`, `PUT /api/notes/{path}`, `POST /api/notes/{path}/append`, `GET /api/daily`, `GET /api/stats` — same shapes, `budget_tokens` in POST bodies.
