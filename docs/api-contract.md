# VAULT/Engram public API and MCP contract

This is the compatibility contract for application integrations. The source of truth is `src/mcp/server.ts`; README examples that mention unimplemented tools are aspirational documentation bugs, not part of the implemented contract until added there.

## Stability rules

- Markdown files remain the source of truth. `.engram/` is a derived index and may be rebuilt.
- Existing tool names, required arguments, and response shapes must not change in a minor engine release.
- Additive fields are allowed. Renames/removals require a migration note in this file.
- Retrieval quality, fact extraction, and index schema may change without breaking the contract as long as callers receive the same shape.

## MCP tools implemented today

| tool | purpose | required arguments | important optional arguments |
|---|---|---|---|
| `recall` | token-budgeted context for a question | `question` | `budgetTokens`, `maxHits`, `pathPrefix`, `since`, `until` |
| `search` | ranked chunk search | `query` | `limit`, `pathPrefix` |
| `outline` | note section outline | `path` | — |
| `read` | whole note or one section | `path` | `section` |
| `related` | graph/vector/link-related notes | `path` | `limit` |
| `timeline` | chronologically ordered note/fact evidence | `query` | `limit`, `since`, `until` |
| `write_note` | create/overwrite a Markdown note and index it | `path`, `content` | — |
| `append_note` | append Markdown to a note and reindex | `path`, `content` | — |
| `daily` | create/open daily note | — | `date` |
| `list_notes` | list indexed Markdown notes | — | `limit`, `pathPrefix` |
| `vault_stats` | index/vault counts and health | — | — |

## Memory APIs in core but not yet registered as MCP tools

The core has deterministic fact/observation functionality (`listFacts`, `memoryStats`) and README mentions `remember`, `memory_facts`, `entity_profile`, and `memory_stats`. Those four MCP tools are **not currently registered** in `src/mcp/server.ts`. App teams must not depend on them until a subsequent additive MCP release registers them and this table is updated.

## `recall` response contract

`recall` returns:

```ts
{
  context: string;
  hits: Array<{
    path: string;
    headingPath?: string;
    startLine?: number;
    endLine?: number;
    snippet: string;
    score: number;
    channels: string[];
    dates: string[];
  }>;
  tokensUsed: number;
}
```

`context` may contain an initial section headed `Extracted memory facts (verify against cited evidence):`. These facts are derived, evidence-cited working memory, not authoritative replacements for the cited raw snippets. Clients should pass both layers to the answering model.

## Configuration surface

Environment variables are configuration, not MCP arguments:

- `ENGRAM_EMBED_BACKEND`: `auto`, `ollama`, `transformers`, `openai`, `none`
- `ENGRAM_EMBED_MODEL`, `ENGRAM_OLLAMA_EMBED_MODEL`, `ENGRAM_EMBED_BASE_URL`
- `ENGRAM_RERANKER=1` enables optional local cross-encoder reranking
- `ENGRAM_RERANK_MODEL`, `ENGRAM_RERANK_TOPN`
- `ENGRAM_MEMORY_DIGEST=0` disables the derived memory digest for debugging/ablations

Secrets must only enter through environment variables or platform secret managers; they must never be written to notes, the repo, or benchmark output.
