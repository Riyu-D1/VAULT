# VAULT/Engram public API and MCP contract

This is the compatibility contract for application and agent integrations. The implementation sources of truth are `src/mcp/server.ts`, `src/server/serve.ts`, and `src/sdk/client.ts`.

## Stability rules

- Markdown + YAML frontmatter files in the user folder are the source of truth. `.engram/` is a derived index/cache and may be rebuilt.
- Existing tool names, required arguments, endpoint paths, and response shapes must not change in a minor release.
- Additive response fields are allowed. Renames/removals require a migration note in this file.
- Retrieval quality, extraction heuristics, and index schema may change if callers receive the same shape.
- Secrets enter only through environment variables or platform secret managers, never through notes, repository files, or benchmark output.

## Core objects

### Hit

Returned by `search` and inside `recall`:

```ts
{
  path: string;
  headingPath?: string;
  startLine?: number;
  endLine?: number;
  snippet: string;
  score: number;
  channels: string[];       // bm25, strict, vec, graph, temporal, title, facts
  dates: string[];
  tokens: number;
  confidence?: "strong" | "moderate" | "weak";
  why?: string;             // additive explainability field
}
```

### MemoryFact

```ts
{
  id: number;
  path: string;
  line: number;
  text: string;
  date: string;
  subject: string;
  predicate: string;
  object: string;
  status: "active" | "superseded" | string;
  confidence: number;
  importance: number;
  source: string;
  bank?: string;
  agent?: string;
  sourceType?: string;
  sourceRef?: string;
  writtenAt?: string;
}
```

## MCP tools

### Original stable vault tools

| tool | purpose | required arguments | important optional arguments |
|---|---|---|---|
| `recall` | token-budgeted context for a question | `question` | `budgetTokens`, `maxHits`, `pathPrefix`, `since`, `until` |
| `search` | ranked chunk search | `query` | `limit`, `pathPrefix` |
| `outline` | note section outline | `path` | — |
| `read` | whole note or one section | `path` | `section` |
| `related` | backlinks/outlinks/similar notes | `path` | `limit` |
| `timeline` | chronological note/fact evidence | `query` | `limit`, `since`, `until` |
| `write_note` | create/overwrite a Markdown note and index it | `path`, `content` | — |
| `append_note` | append Markdown to a note and reindex | `path`, `content` | — |
| `daily` | create/open daily note | — | `date` |
| `list_notes` | list indexed notes | — | `limit`, `pathPrefix` |
| `vault_stats` | index/vault counts and health | — | — |

### Memory tools added in `vault-parity`

| tool | purpose | required arguments | important optional arguments |
|---|---|---|---|
| `remember` | durable human/user memory write | `content` | `date` |
| `memory_facts` | list structured facts | — | `entity`, `status`, `limit` |
| `entity_profile` | facts/observations for an entity | `entity` | — |
| `memory_stats` | memory counters | — | — |
| `retain` | provenance-rich write to a memory bank | `bank`, `content` | `agent`, `source_type`, `source_ref`, `timestamp` |
| `memory_recall` | recall one memory bank | `bank`, `question` | `agent`, `budget_tokens` |
| `reflect` | consolidate and reflect over a bank | `bank` | `topic`, `agent`, `persist` |
| `memory_banks` | list banks and policies | — | — |
| `memory_conflicts` | list contradictory active values | — | `bank` |
| `write_memory_block` | create/update an always-visible labeled memory block | `bank`, `label`, `value` | `agent`, `description`, `read_only` |
| `memory_blocks` | list always-visible memory blocks | `bank` | — |

### Knowledge/history tools added in `vault-parity`

| tool | purpose | required arguments | important optional arguments |
|---|---|---|---|
| `unlinked_mentions` | find plain-text mentions of a note title | `path` | — |
| `autolink_suggestions` | generate safe wikilink suggestions | `path` | — |
| `query_properties` | Bases-style query over YAML properties | — | `path`, `tag`, `where`, `sort`, `limit` |
| `note_history` | git history for a note | `path` | — |
| `snapshot_note` | commit a note/vault snapshot | — | `path`, `message` |
| `restore_note` | restore a note to a git revision, committing the restore | `path`, `sha` | — |

## REST endpoints

### Existing vault endpoints

| method/path | purpose |
|---|---|
| `GET /api/notes` | list notes/tree |
| `GET /api/notes/*` | read note (`?format=outline` for outline) |
| `PUT /api/notes/*` | write note |
| `POST /api/notes/*` | append note |
| `GET /api/related/*` | backlinks/outlinks/similar notes |
| `POST /api/search` | ranked search; includes additive `why` field |
| `POST /api/recall` | token-budgeted recall context |
| `GET /api/timeline` | timeline evidence |
| `GET /api/daily` | daily note |
| `GET /api/tags` | tag counts |
| `GET /api/graph` | vault graph |
| `POST /api/reindex` | rebuild/refresh index |
| `GET /api/stats` | vault/index statistics |

### Memory endpoints added in `vault-parity`

| method/path | purpose |
|---|---|
| `POST /api/memory/retain` | write bank memory with `{bank,content,agent,sourceType,sourceRef,timestamp}` |
| `POST /api/memory/recall` | recall one bank with `{bank,question,agent,budgetTokens}` |
| `POST /api/memory/reflect` | reflect/consolidate a bank |
| `GET /api/memory/banks` | list banks and access policies |
| `POST /api/memory/banks/:bank/policy` | set `{readers,writers,public}` policy |
| `POST /api/memory/banks/:bank/blocks/:label` | write always-visible memory block |
| `GET /api/memory/banks/:bank/blocks` | list memory blocks |
| `GET /api/memory/facts` | list facts (`entity`, `status`, `limit` query args) |
| `GET /api/memory/stats` | fact/observation counters |
| `GET /api/memory/entity/:entity` | entity profile |
| `POST /api/memory/remember` | human durable memory write |
| `GET /api/memory/conflicts` | open conflict records (`bank` optional) |
| `GET /api/memory/history/:id` | fact status history |

### Knowledge/no-lock-in endpoints added in `vault-parity`

| method/path | purpose |
|---|---|
| `GET /api/notes/*/unlinked` | Obsidian-style unlinked mentions |
| `GET /api/notes/*/autolink` | auto-link suggestions |
| `POST /api/notes/*/autolink` | apply one auto-link suggestion |
| `POST /api/query` | Bases-style property query |
| `POST /api/canvas` | create a valid `.canvas` file and index it |
| `GET /api/assets` | indexed attachment metadata/content hashes |
| `POST /api/export` | create a `.tar.gz` no-lock-in export under `.engram/exports` |

### Git history endpoints added in `vault-parity`

| method/path | purpose |
|---|---|
| `POST /api/history/init` | initialize git backing store if absent |
| `POST /api/history/snapshot` | commit `{path?,message?}` |
| `GET /api/history/*` | list versions for path |
| `GET /api/history/*/:sha` | read file content at revision |
| `POST /api/history/restore` | restore `{path,sha}` and commit the restore |

## SDKs

- TypeScript: `src/sdk/client.ts`, built as `dist/sdk.js`, zero external dependencies.
- Python: `sdk/python/vault_memory.py`, zero external dependencies.

Both SDKs cover retain, memory recall, reflect, ordinary recall/search, banks, memory blocks, property queries, and export. Additional endpoints can be called directly while the SDK surface expands.

## Configuration surface

Environment variables are configuration, not MCP arguments:

- `ENGRAM_EMBED_BACKEND`: `auto`, `ollama`, `transformers`, `openai`, `none`
- `ENGRAM_EMBED_MODEL`, `ENGRAM_OLLAMA_EMBED_MODEL`, `ENGRAM_EMBED_BASE_URL`
- `ENGRAM_RERANKER=1` enables optional local cross-encoder reranking
- `ENGRAM_RERANK_MODEL`, `ENGRAM_RERANK_TOPN`
- `ENGRAM_MEMORY_DIGEST=0` disables the derived memory digest for debugging/ablations

Vault configuration lives in `.engram/config.json`:

```json
{
  "dailyFolder": "Daily",
  "templatesFolder": "Templates",
  "memoryFolder": "memory",
  "ignoreDirs": [".obsidian", ".git", ".engram", "node_modules", ".trash"],
  "embedModel": "Snowflake/snowflake-arctic-embed-s",
  "banks": {
    "work": { "readers": ["agent-a"], "writers": ["agent-a"], "public": false }
  },
  "gitAutoCommit": false
}
```

Absent bank readers/writers lists preserve existing open local behavior. Once a list is present it is explicit; `*` may be used for all local principals.
