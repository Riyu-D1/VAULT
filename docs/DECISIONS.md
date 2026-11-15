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
