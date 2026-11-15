# Contributing to Engram

Thanks for your interest! Engram is a local-first, open-source knowledge base —
both an Obsidian alternative for humans and a memory layer for AI agents.

## Ground rules

- **Markdown is the source of truth.** The SQLite index must always be
  rebuildable from `.md` files. Never write code that treats the index as
  canonical or mutates note files implicitly.
- **Local-first, no paid service required.** Everything must work fully
  offline with local models. Optional remote providers may exist in config but
  can never be required.
- **No telemetry by default.**
- Keep code simple and typed. Clear module boundaries:
  `src/core` (indexing/retrieval) · `src/mcp` · `src/server` · `src/cli` · `ui/`.

## Dev setup

```bash
npm install
npm run dev -- -v /path/to/vault index   # CLI via tsx
npm test                               # vitest
npm run typecheck
npm run build                          # dist/cli.js
npm run ui:dev                         # UI dev server (needs `engram serve` running for the API)
npm run ui:build
```

Open a vault: `engram -v /path/to/vault serve` then http://localhost:7123.
An existing Obsidian vault works unmodified.

## Benchmarks

See `bench/README` methodology in `bench/RESULTS.md`. Rules:

- Same answering LLM and judge for every system in a run.
- Never tune retrieval on test answers; keep a held-out split.
- Report exact commands, dataset variants, model versions, budgets, seeds.
- Report wins **and** losses honestly.

## Pull requests

- Small, reviewable commits. Fix root causes, no placeholder features.
- Include tests for parser/indexer/retrieval changes.
- Run `npm run typecheck && npm test && npm run build` before submitting.
