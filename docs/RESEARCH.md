# Research — Engram (working name "Vault")

Compiled 2026-11-15. Sources are linked inline; this document is the basis for
`ARCHITECTURE.md` and `DECISIONS.md`.

## 1. Obsidian: what users love, what they complain about

Obsidian = a folder of plain Markdown files rendered as a linked knowledge base.
Core features users rely on daily:

- Plain `.md` files on disk — no lock-in, any editor/git works. This is the #1
  reason users stay.
- `[[wikilinks]]` with autocomplete, backlinks panel, unlinked mentions.
- Local + global graph view.
- Tags (`#tag`, `#nested/tag`) and frontmatter "properties" (YAML).
- Daily notes, templates, command palette, quick switcher.
- Canvas (`.canvas` JSON boards), bases (`.base` files, new in 2025), callouts,
  embedded notes `![[note]]`, block refs `[[note#^id]]`, heading refs
  `[[note#Heading]]`, attachments folder.
- 2,000+ community plugins, themes, CSS snippets.
- Fast startup on small/medium vaults; keyboard-first.

Complaints (forum/Reddit/HN, 2025–2026):

- **Closed source.** The single biggest objection for OSS-minded users; plugin
  ecosystem partly compensates but core can't be audited or extended
  arbitrarily. (privacyguides.net discussion, HN threads)
- **Sync pricing.** Obsidian Sync: $4/mo for 1 GB, $8/mo for 10 GB, $16/mo for
  100 GB (annual billing). Users call it "wildly expensive per GB" vs iCloud
  ($1/50GB). Many fall back to git/iCloud/Syncthing/live-sync plugins with worse
  UX. (forum.obsidian.md threads 103944, 106901)
- **Slow search / startup on very large vaults** (>20–50k notes); no semantic
  search built in.
- **Weak built-in AI** — needs plugins (Copilot, Smart Connections, Text
  Generator) that mostly call paid APIs.
- Mobile app is heavier/slower than desktop.

**Takeaway:** the file format is the moat. If we read/write an Obsidian vault
byte-compatibly, Obsidian stays usable side-by-side, and we inherit its whole
ecosystem for free.

## 2. Open-source alternatives — what to borrow

| App | License | Storage | Borrow |
|---|---|---|---|
| Logseq | AGPL-3.0 | md/org files (moving to DB) | Journal-first entry point; block-level addressing |
| SiYuan | AGPL-3.0 | block DB, md export | Block refs everywhere; self-hostable kernel |
| AppFlowy/AFFiNE | mixed | structured docs | Notion-style polish — but *not* file-first; skip |
| Joplin | AGPL | own md+sqlite | Web clipper idea; E2EE sync done right |
| Trilium(Next) | AGPL | sqlite | Hierarchy + code notes; but not file-portable — validates the files-first bet |
| Anytype | source-available | object store | Local-first sync protocol; too different, skip |
| Foam | MIT | md files, VS Code | Proved "vault = folder + tooling" works without a bespoke editor |
| Dendron | AGPL→sunset | md files | Cautionary tale: hierarchy-by-filename added friction; keep flat links |
| Zettlr | GPL | md files | Academic citations; niche, skip |

Common thread: every file-first tool (Obsidian, Foam, Basic Memory, mcpvault)
keeps users because the data outlives the app. Every DB-first tool struggles
with portability complaints. **Decision: files are source of truth; SQLite is a
rebuildable index, never the store.**

## 3. Agent-memory systems (the competition)

### 3.1 Hindsight (Vectorize) — the system to beat
- Paper: "Hindsight is 20/20" (arXiv:2512.12818, Dec 2025; ACL 2026 demo track).
- Repo: github.com/vectorize-io/hindsight — **MIT**, pip `hindsight-api`,
  `hindsight-all` (embedded Postgres via pg0), Docker. LLM providers include
  **ollama** → runnable locally for our benchmark.
- Architecture: **4 memory networks** — world facts, agent experiences,
  entity summaries, evolving beliefs/opinions. 3 ops:
  - `retain`: LLM extracts *narrative facts* from input, classifies into
    networks, timestamps with occurrence intervals, resolves entities
    (string-similarity + co-occurrence), builds 4 edge types
    (temporal/semantic/entity/causal).
  - `recall(query, token_budget)`: 4 parallel channels — (1) HNSW vector,
    (2) BM25 (Postgres GIN FTS), (3) graph spreading activation over
    entity/temporal/causal links, (4) temporal interval filtering — fused and
    packed under a **token budget**.
  - `reflect`: reasons over the bank; opinions gain/lose confidence
    (verbal-reinforcement-style).
- Published scores (vectorize.io + paper): LongMemEval-S **91.4%**
  (Gemini-3), 89.0% (OSS-120B), 83.6% (OSS-20B) vs 39.0% full-context OSS-20B
  and 60.2% full-context GPT-4o. Website claims 94.6% LME-S, **92.0% LoCoMo**,
  86.6% PersonaMem, 85.7% PrecisionMemBench, 71.5% LifeBench, 64.1% BEAM-10M;
  paper reports LoCoMo 89.61% vs 75.78% for best prior open system.
- Key ideas to adopt: token budget on every recall; multi-channel recall fused;
  temporal facts with validity intervals; entity linking; *separation of
  evidence vs inference* (facts vs opinions).
- Where we can differ: Engram is document-first (no LLM needed to ingest — a
  vault of notes is already structured). Hindsight's retain is expensive
  (LLM call per input). Our edge: free/instant ingestion, real citations to
  files+sections, and the same retrieval machinery serving humans and agents.

### 3.2 Mem0 (arXiv:2504.19413)
- Pipeline: per message-pair, LLM extracts candidate facts using (conversation
  summary S + recency window m=10) → for each candidate, retrieve top-s=10
  similar memories → LLM picks ADD/UPDATE/DELETE/NOOP via tool call.
- Mem0^g adds a Neo4j-style entity graph for relational queries.
- Storage: SQL for facts + vector store + entity store. v3 is ADD-only.
- Published: LoCoMo 66.88% (Mem0), 68.44% (Mem0^g); "Mem0 New" self-reported
  91.6% (Apr 2026). Full-context baseline in their own paper: **72.90%** — i.e.
  memory hurt accuracy; their real claim is tokens/latency.
- Weaknesses: LLM-per-write cost; fact lossiness; no citations back to raw
  source beyond memory IDs.

### 3.3 Zep / Graphiti (arXiv:2501.13956)
- Bi-temporal knowledge graph, 3 tiers: episode subgraph (raw data, non-lossy
  provenance) → semantic entity subgraph (entities, edges=facts) → community
  subgraph (Leiden/Louvain clusters with summaries).
- Every fact edge has **valid_at/invalid_at** (event time) + created/expired
  (transaction time); invalidation on contradiction keeps temporal history.
- Retrieval: hybrid search over edges (fact text), nodes (name+summary),
  communities; graph distance + reranking.
- Published: LoCoMo 75.14%±0.17 (corrected; initial 84% claim had a scoring bug
  counting cat-5 correctly in numerator but excluding from denominator —
  Mem0's repro: 58.44%). LongMemEval 71.2% (Hindsight table).
- Borrow: temporal validity windows on facts; episodes→derived layers
  rebuildable; community summaries ≈ our folder/vault summaries.

### 3.4 Letta / MemGPT (arXiv:2310.08560)
- OS metaphor: main context (in-context) vs external context; agent self-edits
  core memory blocks via function calls (core_memory_append/replace), searches
  recall (full conversation log) and archival (vector store) memory.
- Memory blocks: labeled, size-limited, persisted, Jinja-compiled into prompt.
- Borrow: explicit context-budget blocks; self-directed retrieval is a usage
  pattern, not storage — our MCP gives agents the same tools.

### 3.5 Cognee
- ECL pipeline (extract→cognify→load): chunk → LLM entity/relation extraction →
  KG + LanceDB vectors + Ladybug embedded graph; `memify` prunes/reweights.
  14 retrieval modes. Self-reported BEAM-100K 0.79 (SOTA claimed).
- Takeaway: multi-view memory (chunks + graph + summaries + global context
  tree) outperforms single-view.

### 3.6 Basic Memory (basicmachines-co, MIT)
- Closest prior art to Engram: plain Markdown + SQLite index + MCP server +
  file sync watcher. Observations/relations create a graph; `bm_context` tool
  traverses links. Semantic search with optional cross-encoder rerank.
- Gaps we'll exploit: no token-budget packing, no hybrid retrieval with fusion,
  no temporal filtering, no summarization layers, toolset not designed around
  progressive disclosure, no published benchmark numbers.

### 3.7 Obsidian MCP servers (the agent-facing baseline)
- Landscape (Nov 2026, Glama/Pinto Notes): `obsidian-local-rest-api` plugin
  (built-in MCP since v4.0, 3.1k★, needs Obsidian running + API key);
  `MarkusPfundstein/mcp-obsidian` (4.5k★, Python via that REST plugin, 7 tools);
  `cyanheads/obsidian-mcp-server` (14 tools, Apache-2.0, needs plugin);
  `StevenStavrakis/obsidian-mcp` (filesystem, 11 tools);
  `bitbonsai/mcpvault` (filesystem, AST-safe frontmatter);
  `obsidian-hybrid-search` (indexes + hybrid/semantic search tools).
- Common weakness: file-level granularity. Agents get whole notes or dumb
  search results — no chunking, no budgets, no structured context, no
  temporal/entity views. This is the token-efficiency gap Engram targets.

## 4. Benchmarks — exact scoring

### LongMemEval (Wu et al., ICLR 2025; arXiv:2410.10813)
- 500 questions; abilities: information extraction, multi-session reasoning,
  temporal reasoning, knowledge updates, abstention (30 `_abs` questions).
- Question types/counts: multi-session 133, temporal-reasoning 133,
  knowledge-update 78, single-session-user 70 (6 abs), single-session-assistant
  56, single-session-preference 30.
- Datasets (github.com/xiaowu0162/LongMemEval,
  HF `xiaowu0162/longmemeval-cleaned`):
  - `longmemeval_s_cleaned.json` — ~40–62 sessions/question, ≈115k tokens →
    **the standard comparable variant**.
  - `longmemeval_m_cleaned.json` — ~500 sessions, ≈1.5M tokens (optional).
  - `longmemeval_oracle.json` — evidence sessions only (sanity ceiling).
- Fields: question_id, question_type, question, answer, question_date,
  haystack_session_ids, haystack_dates, haystack_sessions (turns w/ role,
  content, `has_answer` on evidence turns), answer_session_ids.
- Scoring: **LLM-as-judge, binary 0/1, per-type judge prompts** (official
  prompts in the repo; paper used gpt-4o, ~97% human agreement). Also reports
  Recall@k / NDCG@k on `answer_session_ids` for retrieval-quality eval.
- Comps to beat (published): Hindsight 91.4/94.6%, Zep 71.2% (GPT-4o),
  full-context GPT-4o 60.2%, full-context OSS-20B 39.0%.

### LoCoMo (Maharana et al., ACL 2024)
- `locomo10.json` (snap-research/locomo): 10 conversations, 272 sessions,
  5,882 turns, 1,986 QA annotations. Categories: 1 single-hop, 2 multi-hop,
  3 temporal, 4 open-domain, 5 adversarial.
- **Convention: score categories 1–4 only (1,540 questions).** Cat-5 scoring
  caused the Zep 84%→58.44% flap; we exclude cat-5 from headline and report it
  separately.
- Judge: no canonical grader — every vendor ships their own prompt. Common:
  LLM judge 0–3 (≥2 correct) or binary; F1 reported secondarily. We use a fixed
  binary LLM judge + report F1.
- Published: Zep 75.14%±0.17 (corrected, GPT-4.1 judge); Mem0 66.88,
  Mem0^g 68.44, full-context 72.90 (their paper, GPT-4o judge); Hindsight
  89.61–92.0%; GUMem 92.9% (self-reported); Mem0-new 91.6% (self-reported).

### Others considered
- **BEAM** (arXiv:2510.27246): 100 convs × 100K–10M tokens, 2,000 questions,
  10 abilities, LLM-judge nuggets + Kendall tau-b. Too large for a local-model
  run in CI; leave for a frontier-model run.
- **MemoryAgentBench** (arXiv:2507.05257, ICLR 2026): 4 competencies
  (accurate retrieval, test-time learning, long-range understanding, conflict
  resolution) via incremental multi-turn; code at HUST-AI-HYZ/MemoryAgentBench.
  Optional phase-2 target.
- PersonaMem, LifeBench, PrecisionMemBench: secondary, skip for v1.

### Practical constraint (recorded honestly)
No API keys are available in this environment → all runs use **local Ollama
models** (answer + judge). Judges therefore differ from vendor-published
gpt-4o/gpt-4.1 judges; absolute numbers across systems *within our harness* are
comparable, and we report vendor-published numbers separately with sources.
Ingestion with LLM fact-extraction (Hindsight/Mem0/Graphiti) through a local
7B model is throughput-bound → competitor runs use a **stratified subset** of
LongMemEval-S, while Engram+non-LLM baselines run the full 500.

## 5. Token-efficient retrieval — techniques adopted

| Technique | Evidence | Engram plan |
|---|---|---|
| Hybrid BM25 + vector | Every top system (Hindsight, Zep, Mnemo 82.4→84.4 w/ BM25) | FTS5 bm25 + sqlite-vec cosine, RRF fuse |
| Chunking by heading/block | LongMemEval R@k studies; Obsidian-native structure | Chunk = heading section or ≥N-token block group, with breadcrumb `A > B > C` |
| Token budget per query | Hindsight recall(token_budget); MemGPT blocks | `budget_tokens` on every tool; pack greedily by score |
| Progressive disclosure | Agent-skill best practice; Basic Memory pattern | Tools return outlines/snippets+offsets; `read_section` fetches full text |
| Temporal filtering | Hindsight channel 4; Zep valid/invalid windows | Chunks carry file mtime + frontmatter date + session dates; queries can filter/boost by range; facts get valid_from/valid_to when dated |
| Graph traversal | Hindsight spreading activation; Zep | 1–2 hop wikilink/backlink/entity expansion as a third recall channel |
| Entity extraction | Hindsight (string-sim+cooccur), Mem0^g | Index-time: wikilink targets + capitalized n-gram/NER-lite → `entities` table; link notes↔entities |
| Hierarchical summaries | Zep communities; Cognee context tree | Optional LLM-free extractive summaries (first para + headings) note→folder→vault; LLM summaries opt-in |
| Query rewriting | standard RAG practice | `recall` accepts question; light rewrite (coref/date expansion) via rules; LLM rewrite optional |
| Dedup + compression | context-engineering best practice | Per-note snippet caps, MMR-ish diversity, dedup by (file,heading) |
| Reranker | Basic Memory optional cross-encoder | Pluggable; default off (CPU cost) — RRF is the floor |

## 6. Embedding + storage stack choice

- SQLite: `better-sqlite3` 13.x — FTS5 (bm25 built in) + `sqlite-vec` 0.1.9
  (vec0 virtual tables, cosine KNN, single-file, zero services).
- Embeddings: `@huggingface/transformers` (Transformers.js, ONNX Runtime,
  local, no API key). Model: **`Snowflake/snowflake-arctic-embed-s`** —
  33M params, 384 dims, MTEB-retrieval 51.98 ≈ bge-small (51.68), Apache-2.0,
  official ONNX, quantizable q8. Independent evals (robertn702, sotaro.io)
  show it ≥10 pts above all-MiniLM-L6-v2 on retrieval.
  Rationale vs `-xs` (50.15, faster) and `-m-v1.5` (55.2, ~3× slower):
  `s` is the knee of the curve for a CPU-first app; configurable.
- Lazy embedding queue: FTS index is usable the moment a file is scanned;
  vectors fill in on a background queue. Search degrades gracefully to
  BM25-only until embeddings land.
- LLM (optional, bench/agent-eval only): Ollama `qwen2.5:7b` — Apache-2.0-ish
  (Qwen license), runs on 16GB, reproducible.

## 7. Design conclusions

1. **Files-first, index-second.** Obsidian-compatible vault; SQLite index is
   disposable and rebuildable (`engram index --rebuild`).
2. **Ingest is free** (no LLM) — our structural advantage: markdown structure =
   headings, links, tags, dates are already the "extraction" competitors pay
   tokens for.
3. **Recall = 4 channels** (BM25, vector, graph, temporal) fused by RRF, packed
   to a caller-specified token budget, with citations (path#heading, mtime).
4. **Progressive disclosure** as the MCP contract: `search`/`recall` return
   compact snippets+refs; `read`/`outline` drill down; agents spend tokens on
   evidence, not scanning.
5. **Human UI = local web app** (Vite+React served by `engram serve`) covering
   Obsidian-core daily-driver features; Tauri shell deferred (see DECISIONS).
6. **Honest benchmarking**: same ollama answer+judge for every system in a run;
   report tokens-in per question, latency, accuracy overall + per ability;
   competitors that can't run locally are compared via published numbers with
   source links and caveats.
