# Benchmark ablation log

Fixed dev splits are defined in `bench/devsets/` (`longmemeval-dev100`, `locomo-dev50`). Retrieval rows below exclude the six LongMemEval abstention questions from recall denominators, matching the probe. QA accuracy requires an answer+judge model run; no number is recorded here unless actually measured.

| date | run | model/config | metric | result | notes |
|---|---|---|---|---|---|
| 2026-12-07 | `dev100_base_bm25` | pre-engine-change, lexical-only, `--dev`, k=5 | recall-all / any / frac / nDCG | **0.7447 / 0.9574 / 0.8645 / 0.8268** | multi-session recall-all 0.500; temporal 0.654 |
| 2026-12-07 | `dev100_temporal_digest_mmr_bm25` | temporal facts + event extraction + aggregation-aware MMR, lexical-only, `--dev`, k=5 | recall-all / any / frac / nDCG | **0.7766 / 0.9574 / 0.8762 / 0.8189** | multi-session recall-all **0.583**; temporal **0.692**; digest affects QA context, not this retrieval probe |
| 2026-12-07 | local Intel Mac embedder microbench | Snowflake Arctic Embed S, ONNX int8/q8, 8×~2.7KB passages | latency | first batch 4212 ms including model initialization; warm batch **489 ms** (~61 ms/passage) | Requires onnxruntime-node 1.17.3 because current upstream packages omit darwin/x64 binaries |
| 2026-12-07 | local Intel Mac reranker microbench | Xenova ms-marco MiniLM-L-6-v2, ONNX int8/q8, 16 pairs | latency | first batch 2892 ms including model initialization; warm batch **234 ms** (~15 ms/pair) | Optional via `ENGRAM_RERANKER=1` |

## Pending measurements (do not infer)

- dev100 retrieval with vector embeddings enabled;
- dev100 retrieval with the cross-encoder enabled;
- dev100 QA accuracy before/after under the same answer+judge model;
- Hindsight dev100 QA accuracy through the repaired embedded adapter;
- oracle comparison of Qwen2.5-32B-Instruct-AWQ vs the 7B baseline;
- full 500-question Kaggle run.

Kaggle authentication/kernel access was unresolved in this session, so no GPU-hours were spent and no unmeasured QA improvement is claimed.
