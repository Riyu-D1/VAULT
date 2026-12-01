# Decision log

Format: date — decision — rationale — alternatives rejected.

- 2026-11-15 — **Name: Engram** (working name "Vault" retired). "Engram" = the
  neuroscience term for a physical memory trace; captures both the note-taking
  and agent-memory halves. `vault` collides with HashiCorp Vault everywhere.
  npm/binary naming uses `engram` / `@engram/*` scopes (checked free-ish;
  final registry check deferred to release).
- 2026-11-15 — **TypeScript/Node over Rust or Python** for the whole codebase.
  MCP SDK, transformers.js (ONNX embeddings), better-sqlite3+sqlite-vec, and
  React UI share one language → one install (`npx engram`) covers MCP+CLI+UI.
  Rust+Tauri was tempting for desktop polish but doubles the language surface
  and slows the benchmark-critical work; Python splits the codebase.
- 2026-11-15 — **SQLite (better-sqlite3 + FTS5 + sqlite-vec), no external DB.**
  Single file inside `.engram/`, zero services, `npx` friendly. Postgres/pgvector
  rejected: requires users to run a DB — kills the 5-command quickstart.
- 2026-11-15 — **Embeddings: Snowflake/snowflake-arctic-embed-s (384d, q8) via
  Transformers.js.** MTEB-retrieval ≈51.98 (≥10pts over all-MiniLM-L6-v2), 33M
  params, Apache-2.0, official ONNX, CPU-friendly. `-m-v1.5` (55.2) is ~3×
  slower per chunk — hurts 50k-note indexing; configurable for users who want it.
- 2026-11-15 — **No LLM in the ingest path.** Markdown structure (headings,
  wikilinks, tags, frontmatter dates) already carries what Mem0/Graphiti pay
  LLM tokens to extract. Entities come from wikilinks + capitalization
  heuristics; facts come from date-stamped sentences. LLM summarization is an
  opt-in config. This is our structural cost advantage (research §3, §7).
- 2026-11-15 — **UI = local web app (Vite+React) served by `engram serve`,
  Tauri deferred.** Covers desktop+browser with one stack; Tauri adds a Rust
  build chain + signing for marginal UX gain. Revisit post-benchmarks.
- 2026-11-15 — **Benchmark LLM = Ollama qwen2.5:7b for answer+judge.** No API
  keys in this environment; a local open model makes the whole harness
  reproducible by anyone for free. Vendor-published numbers reported alongside
  with explicit judge differences noted.
- 2026-11-15 — **Competitor local runs on stratified subsets.** Hindsight/Mem0/
  Graphiti need an LLM per ingest; at ~30-60 tok/s local that's days for the
  full 57M-token LongMemEval-S corpus → subset (every 5th question, n=100)
  for them, full 500 for Engram + non-LLM baselines; all comparators also run
  on the same subset so the table is apples-to-apples.
- 2026-11-15 — **RRF fusion over learned reranker for v1.** Optional
  cross-encoder interface kept; default off (CPU cost, marginal gain at our
  chunk granularity per published ablations e.g. Mnemo BM25-fusion results).
- 2026-11-15 — **`.engram/` metadata dir inside the vault**, models cached in
  `~/.engram/models`. Keeps vault portable; `.obsidian/` untouched — Engram can
  run *inside* a live Obsidian vault without conflict.
- 2026-11-15 — **Embedding backend = Ollama `nomic-embed-text` (768d) with
  Transformers.js fallback.** On this machine Node runs x64 under Rosetta and
  onnxruntime-node ships no darwin-x64 binary — Ollama (native arm64) embeds at
  ~10× the speed. `ENGRAM_EMBED_BACKEND=ollama|transformers|none` selects;
  `none` exists for CI/smoke tests (BM25-only mode is a first-class path).
  The vector dim is stored in `meta`; a dim mismatch recreates `chunks_vec`.
- 2026-11-15 — **better-sqlite3 v13 binds JS numbers as REAL** — sqlite-vec
  rejects REAL for its integer args. Integer params use BigInt. Cost us an
  hour; documented so nobody re-discovers it.
- 2026-11-15 — **Snippet = densest query-term window, not chunk head.**
  Head-truncation was dropping answers buried mid-chunk (verified on live
  benchmark failures: gold file ranked #1 yet answer missing from context).
  `bestWindow()` picks the ~`snippetTokens` span with the densest query-term
  cluster — same trick Obsidian/every search UI uses. BM25-only retrieval
  improved visibly on diagnostic cases.
- 2026-11-15 — **Baselines that don't use vectors skip embedding at ingest**
  (`naive-fts`, `engram-bm25`): ~2-4min/question saved, no effect on their
  results.
- 2026-11-15 — **50k-note index: one SQLite tx + cached statements +
  basename-map link resolution.** `LIKE '%/name'` per link was O(files×links)
  — effectively hung at 50k. Basename map is O(1)/lookup (case-folded to keep
  SQLite-LIKE's case-insensitive forgiveness). Result: 104.8s cold index
  (≈2ms/note, linear), p50 search 222ms, RSS 1.77GB on 50k notes.
- 2026-11-15 — **Benchmark answer/judge switched to `llama3.2:3b`.**
  qwen2.5:7b answers correctly but ~192s/question and it pressured 16GB RAM
  into swap with the embed model resident. 3b is ~4× faster; we log answer
  model + judge in every result row so runs are comparable apples-to-apples.
  Known cost: some "I don't have information" answers occur when gold IS in
  context (weak extraction) — reported honestly in RESULTS.md.

- 2026-12-01 — **Typed deterministic memory facts with supersession.** First-person
  preferences/profile/event statements are extracted without an LLM, typed by
  predicate, dated, and consolidated into observations. Newer conflicting state
  supersedes older values while preserving evidence rows. LLM rewriting is
  rejected for the default path because memory provenance must remain auditable
  and Markdown remains authoritative.
- 2026-12-01 — **Query-aware multi-channel retrieval.** Query analysis classifies
  lookup/preference/update/count/order/temporal intent and parses robust relative
  dates. Retrieval channels now include BM25-OR, strict-AND, vector, entity graph,
  title/path, temporal windows, and structured facts. Page-level RRF plus
  marginal-relevance diversification replaced chunk-level fusion because compound
  questions need complementary evidence sessions, not five redundant chunks.
- 2026-12-01 — **Asymmetric embedding prefixes are part of the vector contract.**
  nomic uses `search_query:`/`search_document:`, e5/bge use `query:`/`passage:`,
  and Snowflake Arctic uses its retrieval prompt. The full backend+model+prefix
  signature is stored in SQLite; changes invalidate vectors so stale embeddings
  are never silently mixed.
