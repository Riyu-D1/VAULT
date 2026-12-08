# VAULT Engine API Contract (v0.1, minimal)

This contract is the interface guaranteed to VAULT Desktop. It is intentionally
small: desktop features are built only on these endpoints and MCP tools. The
reference implementation is the local VAULT/Engram engine; `vault-engine-v2`
may extend responses, but must not remove or change these fields.

## Process model

- The engine runs locally as a sidecar and binds only to `127.0.0.1`.
- Desktop chooses the vault folder. The engine never moves or hides source
  Markdown files; index files live under `<vault>/.engram/` (or `.vault/` in v2)
  and are rebuildable caches.
- Base URL: `http://127.0.0.1:<port>` (default `7123`).
- No authentication is required on loopback. Secrets, if any future connector
  needs them, are passed only through environment variables.

## HTTP endpoints

### `GET /api/stats`
Returns engine/vault health and counts.

```json
{
  "files": 12,
  "chunks": 120,
  "links": 80,
  "entities": 40,
  "facts": 30,
  "embedded": 100,
  "lastIndex": "2026-12-07T00:00:00.000Z"
}
```

All fields except `files` are optional in v0.1; desktop treats missing values as
zero/null.

### `GET /api/notes?prefix=`
Returns vault-relative Markdown note paths and a tree.

```json
{ "notes": ["Inbox/Example.md"], "tree": { "Inbox": { "Example.md": "Inbox/Example.md" } } }
```

### `GET /api/notes/{path}`
`path` is URL-encoded and vault-relative. Returns raw Markdown.

```json
{ "path": "Inbox/Example.md", "content": "---\n...\n---\n\n# Example" }
```

With `?format=outline`, returns `{title, headings, links, tags, dates}`.
With `?format=related`, returns `{backlinks, outlinks, similar}`.
With `?section=<heading>`, returns the selected section text or object.

### `PUT /api/notes/{path}`
Body `{ "content": "..." }`. Creates or overwrites a Markdown note and indexes it.
Response `{ "path": "..." }` or `{ "error": "..." }`.

### `POST /api/notes/{path}/append`
Body `{ "content": "...", "heading": "optional" }`. Appends Markdown and indexes
it. Response `{ "path": "..." }` or `{ "error": "..." }`.

### `POST /api/search`
Body:

```json
{ "query": "alice project", "budget_tokens": 1024, "since": "2026-01-01", "until": "2026-12-31" }
```

`since`/`until` are optional ISO dates. Returns an array of hits:

```json
[{
  "path": "People/Alice.md",
  "heading": "Work",
  "lines": [12, 20],
  "dates": ["2026-03-01"],
  "score": 0.91,
  "channels": ["bm25", "vec", "graph", "facts"],
  "snippet": "..."
}]
```

`channels` is the explanation surface used by the Memory Inspector. Implementations
may add fields such as `confidence`, `fact`, or `provenance`.

### `POST /api/recall`
Body `{ "question": "...", "budget_tokens": 2048 }`. Returns token-budgeted,
cited context:

```json
{ "context": "[1] People/Alice.md#Work ...", "tokens": 1200, "n": 4, "hits": [] }
```

`hits` is optional in v0.1; when present it uses the same shape as search hits.

### `GET /api/graph`
Returns the vault link graph.

```json
{
  "nodes": [{ "id": "People/Alice.md", "title": "Alice" }],
  "edges": [{ "from": "Inbox/Example.md", "to": "People/Alice.md", "kind": "wiki" }]
}
```

Implementations may add node fields (`tags`, `dates`, `degree`, `size`) and edge
fields (`weight`). Desktop must tolerate missing optional metadata.

### `GET /api/timeline/{entity}`
Returns dated facts/mentions oldest-first:

```json
[{ "date": "2026-03-01", "text": "Alice joined Project VAULT", "path": "People/Alice.md", "status": "active" }]
```

### `GET /api/memory/facts?entity=&status=&limit=`
Returns derived memory facts newest-first. Each fact carries provenance:

```json
[{ "id": 1, "path": "Daily/2026-12-07.md", "text": "Alice prefers tea", "date": "2026-12-07", "subject": "Alice", "predicate": "likes", "object": "tea", "status": "active", "confidence": 0.8, "importance": 0.6, "source": "note" }]
```

### `GET /api/memory/stats`
Returns `{facts, activeFacts, supersededFacts, observations, entities}`.

### `GET /api/memory/entity/{entity}`
Returns facts and consolidated observations for one entity.

### `POST /api/memory/remember`
Body `{ "content": "...", "date": "optional YYYY-MM-DD" }`. Writes durable memory
as ordinary Markdown evidence (normally in the daily note), reindexes it, and
returns `{path, remembered}`.

### `POST /api/reindex`
Rebuilds/stale-checks the index. Response is implementation-specific stats.

## MCP tools

The engine exposes equivalent MCP tools over stdio and streamable HTTP at
`/mcp`. VAULT Desktop and integrations depend on these names:

- `search(query, budget_tokens?, since?, until?)`
- `recall(question, budget_tokens?)`
- `outline(path)`
- `read(path, section?)`
- `related(path)`
- `timeline(entity)`
- `list_notes(prefix?)`
- `write_note(path, content)`
- `append_note(path, content, heading?)`
- `daily(date?)`
- `remember(content, date?)`
- `memory_facts(entity?, status?, limit?)`
- `entity_profile(entity)`
- `memory_stats()`
- `vault_stats()`

## Compatibility rules

1. Field names above are stable; additive fields are allowed.
2. Errors are JSON `{ "error": "human-readable message" }` with a 4xx/5xx status.
3. Paths are vault-relative POSIX-style paths and never absolute paths.
4. Markdown files remain canonical. Derived graph/fact/embedding data is cache.
