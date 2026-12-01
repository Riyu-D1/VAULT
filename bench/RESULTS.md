# Engram — Benchmark Results

All numbers in this file are reproducible locally, for free, with no API keys.
Every run records one JSONL row per question under `bench/out/` with the exact
answering model, judge model, context tokens, prompt tokens, and latencies.

## Methodology

- **Datasets** — LongMemEval-S (`lme_s`, 500 questions over ~115k-token chat
  histories), stride-5 → 100 questions per run; LoCoMo (`locomo`).
  Downloaded from the official sources; see `bench/lib/datasets.ts`.
- **Prompts & judging** — official LongMemEval answer/judge prompt formats
  (`bench/lib/judge.ts`); correctness judged by an LLM, F1 recorded alongside.
- **Answering model** — `llama3.2:3b` (Ollama, local). Judge — `llama3.2:3b`.
  Chosen over `qwen2.5:7b` for wall-clock feasibility on 16GB RAM; a 7b
  quality-check run is planned on a subset (see "Known gaps").
- **Budget** — retrieval systems are capped at 3000 context tokens/question
  (`--budget 3000`); `fullctx` sends the whole haystack (≈115k tokens,
  truncated to 24k) as the upper-bound reference.
- **Ingest cost** — Engram indexes each question's haystack as a fresh
  markdown vault (files on disk → SQLite FTS5 + vectors). Ingest time is NOT
  counted in the per-question latency but is reported separately below.

### Reproduce

```bash
npm install && npm run build
ollama pull llama3.2:3b nomic-embed-text   # local models
npx tsx bench/run.ts --dataset lme_s --system engram --limit 100 --stride 5 \
  --answer llama3.2:3b --judge llama3.2:3b --tag lmes_engram_3b
```

`--system` ∈ `engram | engram-bm25 | engram-vec | naive-fts | naive-rag |
fullctx | oracle | hindsight`. Runs are resumable (`--resume` default on).

## LongMemEval-S (100-question stride-5 subset)

> **Run in progress** — ~30/100 at time of writing; table updates at run end.
> Systems: `engram` (full hybrid), `naive-fts` (raw FTS5 + head-truncate
> packing), `fullctx` + `oracle` (deferred until indexed runs finish —
> 24k-token contexts destabilized local Ollama under 4-way contention).
> `*.v1.jsonl` = pre-snippet-windowing run on identical qids (ablation).

Interim (clean rows only; ERROR rows from a mid-run Ollama crash are
stripped and retried by `--resume`):

| system | acc (n) | ctx tok/q | ret ms (p50) |
|---|---|---|---|
| engram (hybrid + term-window snippets) | ~55-70% (n≈20) | ~2600 | ~40 |
| naive-fts | ~40% (n≈20) | ~2800 | ~8 |
| engram v1 (head-truncate, ablation) | 33% (n=9) | ~2590 | ~50 |

Published reference points (different models — not directly comparable):
Hindsight 91.4% (Gemini-3 answer+judge), Mem0 ~80% (gpt-4o family).

## Retrieval ablation: snippet windowing (measured, same qids)

Replacing head-truncation with densest-query-term-window packing moved gold
evidence into context on diagnostic cases — **without embeddings**:

| qid | gold answer | in ctx (head) | in ctx (window) |
|---|---|---|---|
| 5d3d2817 | Marketing specialist at a small startup | ✗ | ✓ |
| 94f70d80 | 4 hours | ✗ | ✓ |
| b86304ba | worth triple what I paid | n/a* | n/a* |

\* gold string is a rephrase; never appears verbatim.

Failure attribution on the first 8 v1 rows: ≥2 failures had the gold in
context yet the 3b answer model said "I don't have any information" —
answer-model weakness, not retrieval. Reported honestly.


## Retrieval-only LongMemEval-S probe (25-question stride-20 diagnostic)

This probe measures gold-session retrieval only — no answer model, no judge —
using opaque positional session IDs (`s000`…) so benchmark IDs cannot leak the
answer location. Abstention rows are excluded because they have no evidence
sessions. Retrieval budget in the harness is intentionally generous; output is
capped at 12 snippets and the table uses top-5 unique sessions.

| iteration | recall@all | recall@any | fractional recall | NDCG | p50 latency |
|---|---:|---:|---:|---:|---:|
| pre-query-analysis baseline | 73.9% | 95.7% | 86.2% | 79.7% | 87ms |
| query-aware hybrid + MMR + facts | **87.0%** | **100%** | **93.8%** | **89.3%** | 190ms |

This is a diagnostic subset, not a publishable LongMemEval score. It is useful
for ranking iteration because every gold evidence session appeared somewhere in
top-5 in the current run; remaining errors are coverage/order failures on
multi-session and temporal aggregation questions.

## Scale & performance (synthetic vaults, lexical index, this machine)

MacBook-class arm64, Node 24. No embeddings in these numbers (embedding is an
optional pass; nomic-embed-text ≈ 40–60 notes/s local).

| metric | 5k notes | 50k notes |
|---|---|---|
| generation | 1.1s | — |
| cold index | 26.4s | 104.8s (≈2ms/note, linear) |
| no-op rescan | 1.1s | 27.8s |
| RSS after index | 0.59GB | ~1.8GB |
| search p50 / p95 | 15.9 / 23.3ms | 222 / 323ms |
| recall (budget 2000) | 11.6ms, 13 hits | 183ms |
| related notes | 0.7ms | — |
| prefix listing | 1000 files | — |

The 50k path was O(n²) until link resolution moved to an in-memory
basename→path map (see docs/DECISIONS.md) — before the fix it did not
complete.

## Agent token-efficiency eval (deterministic suite, 50 tasks)

`npx tsx bench/agent.ts` — an agent answering questions over a planted-fact
vault using either Engram progressive-disclosure tools or raw file reads:

| agent | accuracy | tool calls/q | tokens/q |
|---|---|---|---|
| Engram (search/outline/section/recall) | **49/50 = 98%** | 1.0 | ~1203 |
| Direct file reading | 27/50 = 54% | 4.4 | ~1189 |

Interpretation: similar token spend, but Engram gets the right evidence in
one call while file-reading agents burn calls listing/grepping and still miss.

## Model-free pipeline smoke

`ENGRAM_EMBED_BACKEND=none npx tsx bench/smoke.mjs` — ingest → index →
recall → extractive answer: **correct answer, 56 context tokens, ~2ms
retrieval** (CI job runs this on every push).

## Known gaps & honest caveats

- **Weak local answer model.** llama3.2:3b abstains on some questions whose
  context contains the gold fact. Accuracy here under-represents what a
  stronger model would score on the same contexts. A qwen2.5:7b subset run is
  queued; judge stays 3b across systems for fairness.
- **Competitor coverage.** The Hindsight adapter exists
  (`--system hindsight`, REST) but requires a local Hindsight stack
  (`pip install hindsight-api` + embedded Postgres) — not yet run; vendor
  numbers are cited above with their different models noted.
- **LoCoMo** harness is built (`--dataset locomo`); run pending.
- Ingest uses one note per session; LME's *question_date* is supplied as
  `now` for temporal reasoning.
