# Memory-system idea backlog

Scoring is expected DEV gain versus implementation cost. Ideas are tuned only on the fixed LongMemEval DEV60 split (`index % 5 != 0`, fixed seed); HOLDOUT (`index % 5 == 0`) is validation only. Local proxy uses Qwen2.5-1.5B through Ollama and a 1,500-token evidence budget because the host is a CPU-only Intel Mac.

| status | idea | source | expected gain | cost | notes |
|---|---|---|---:|---:|---|
| kept (iter1) | Enable local cross-encoder reranking by default for top retrieval candidates | Hindsight/Graphiti/Cognee all use cross-encoders; `docs/research/competitors.md` | +2-5 | low | Already implemented behind `ENGRAM_RERANKER=1`; needs honest before/after measurement. Especially useful for lexical/semantic ambiguity in multi-session evidence. |
| kept (iter3) | Speaker-attribution-aware ranking: boost user-turn evidence for user-action questions | LongMemEval user-centric questions; Mem0 user scoping | +2-4 | low | Improved recall-all 81.82→85.45, especially multi-session/temporal. |

| kept (iter5) | Calibrate cross-encoder scores with per-query min-max normalization and query-type-aware weighting | direct failure analysis of iter4; Hindsight rank normalization | +2-4 | low | Current sigmoid(raw negative logits) is near zero for almost every candidate, so initial rank dominates and CE cannot reorder. |
| kept (iter7) | Hyphenated-compound query token expansion | lexical mismatch failure analysis | +1-2 | low | recall-all 89.09→90.91; fixed gardening-related temporal miss with no per-type regression. |
| kept (iter9) | Remove count/temporal scaffold terms from lexical evidence | IR precision failure analysis | +1-3 | low | recall-all 90.91→92.73; fixed baking multi-session aggregation. Ablation showed broad event/activity removal hurts cultural-event preference retrieval, so only true scaffolds are filtered. |
| kept (iter12) | First-person action-performance evidence | speaker attribution + predicate-aware retrieval failure analysis | +1-3 | low | recall-all 92.73→94.55; fixed property-count multi-session miss by rejecting incidental “offer/view” matches. |
| kept (iter16) | Speaker-aware fact ranking | Mem0 user scoping; VAULT assistant-noise failure analysis | +1-3 | low | recall-all 94.55→96.36 and recall-any reached 100%; fixed publication preference miss by suppressing assistant-authored generic facts. |
| kept (iter21) | Typed episodic frame evidence (sports instances) | Frame semantics / entity linking; DEV sports ordering failure | +1-2 | medium | recall-all 96.36→98.18. Earlier weak version failed, but after speaker-aware facts and counting one concrete participation line as sufficient, s020/s022 entered top 5 with no regressions. |
| kept (iter25) | Context-gated episodic frames + page-level evidence propagation | Frame semantics; cooking/cross-chunk failure analysis | +1-2 | medium | recall-all 98.18→100. Concrete first-person cooking completion evidence must be context-gated (friend) and evaluated across candidate chunks; broad user-turn boosting for general questions regressed badly and was scoped out. |

| queued | Session-level evidence expansion: after selecting a high-ranking chunk, include adjacent turns/session tail when answer spans multiple turns | LongMemEval paper/error analysis; chat evidence is conversational | +1-3 | low | Current snippets are 260-token windows and can cut off the answer turn. Must not blow token budget. |
| rejected (iter4) | Semantic fallback: cross-encoder reranks every page for recommendation/preference questions | two-stage IR / Hindsight cross-encoder | +1-3 | med | No gain because uncalibrated negative logits were compressed near zero; revisit only after calibration fix. |
| rejected (iter6) | Richer typed user-action fact extraction verbs | Hindsight typed memories/event extraction | +1-2 | low | Extraction worked, but facts did not influence ranking enough because exact-token scoring missed inflections; no recall gain. |
| rejected (iter8) | Discounted category-instance concept expansion | semantic category mismatch analysis; embeddings substitute | +1-3 | med | Improved recallFrac/nDCG and moved baking gold s039 up, but no recall-all gain because unrelated in-range pages also benefited. Revisited as iter10 after scaffold filtering: still no recall-all gain, so ruled out in this deterministic form. |
| queued | Question-type-aware snippet sizing/count: count/multi-session gets more small citations; lookup gets fewer longer citations | Hindsight token-budget packing + LongMemEval per-type failures | +1-3 | low | Current MMR has aggregation behavior but fixed snippet size. |
| queued | Query expansion for acronyms, aliases, and inflected forms using deterministic local rules + entity index | classical IR / Graphiti entity resolution | +1-2 | low-med | Avoid LLM cost. Target exact lexical misses. |
| queued | Consolidated preference/profile digest promoted for preference questions | Mem0/Hindsight typed memory | +1-2 | med | Facts exist but user preferences may not be separated strongly enough. |
| queued | Temporal event timeline compression with exact date arithmetic hints | Hindsight event intervals; Zep bi-temporal facts | +2-4 | med | Event extraction exists; presentation may not make durations/ordering explicit enough for a small answer model. |
| queued | Knowledge-update conflict display: group superseded/active facts chronologically and explicitly label final state | Zep invalidation, Mem0 update ops | +1-3 | med | Facts have status but answers may still see stale raw snippets first. |
| queued | Multi-hop entity graph spreading activation from question entities to co-occurring entities before fusion | Hindsight graph arm; Graphiti retrieval | +1-3 | med | Current graph channel is shallow/direct. |
| queued | Answer-aware evidence ordering: put digest/facts and highest-confidence exact answer span first; raw corroboration after | Hindsight evidence ordering; small-model prompting | +1-2 | low | Small local models often copy the first plausible span. |
| rejected (iter2/iter11) | Colloquial relative-date quantities (“couple/few/several days ago”) | LongMemEval temporal failure analysis | +1 | low | Rejected twice: recall-any/ranks can move, but recall-all does not because related context sessions often fall outside the narrow inferred window. Not worth further retries without soft temporal/graph evidence expansion. |

| ruled out (local loop) | LLM extraction at write time | Hindsight/Mem0 | high potential | very high | Too slow on CPU-only DEV loop and changes ingestion cost profile; may reconsider as a Kaggle-only final experiment. |
| ruled out (constraint) | Paid hosted embeddings/LLMs/rerankers | many systems | unknown | prohibited | User forbids paid APIs/costs. |

## Failure targets

The previous retrieval ablation (`docs/research/ablations.md`) showed weakest recall in multi-session (0.500 recall-all) and temporal reasoning (0.654). These types get priority. Single-session assistant lookups must not regress because they depend on exact raw evidence.
