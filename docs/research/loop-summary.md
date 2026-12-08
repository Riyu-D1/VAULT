# VAULT retrieval loop summary

## Final state

- Branch: `vault-parity`
- Final engine commit before this summary: `e6e9db8` (plus this documentation commit)
- Local answer/judge model: `qwen2.5:1.5b`
- Embedding backend in local evaluation: disabled (`ENGRAM_EMBED_BACKEND=none`), so all gains came from deterministic lexical, temporal, structured-fact, speaker, and cross-encoder retrieval.

## Headline metrics

| metric | start | final | delta |
|---|---:|---:|---:|
| DEV60 retrieval recall-all@5 | 78.18% | **100.00%** | **+21.82 pts** |
| DEV60 retrieval recall-any@5 | — | **100.00%** | — |
| DEV60 retrieval recall-frac@5 | — | **100.00%** | — |
| DEV60 QA accuracy, qwen2.5:1.5b | 36/60 = 60.0% | **39/60 = 65.0%** | **+3 pts** |
| HOLDOUT retrieval recall-all@5 | 80.85% | **80.85%** | **0 pts** |
| HOLDOUT retrieval recall-any@5 | 97.87% | 94.68% | -3.19 pts |
| HOLDOUT retrieval recall-frac@5 | 90.00% | 88.78% | -1.22 pts |

HOLDOUT type movement was mixed rather than uniformly negative: multi-session recall-all improved from 68.0% to 80.0%, while knowledge-update, single-session-preference, and single-session-user each lost roughly one row. Overall recall-all was exactly flat. The typed sports/cooking frame changes did not further change HOLDOUT; the measurable HOLDOUT difference was already present after the more general speaker-aware fact-ranking change.

## What worked

1. **Cross-encoder reranking by default**, especially after replacing raw sigmoid logits with within-query min/max normalization and using lower CE weight for constrained temporal/count/update questions.
2. **User-turn evidence** for user-action questions. Assistant text often repeats the right topical words, but first-person user evidence is the discriminative signal.
3. **Hyphen-aware query terms** (`gardening-related` → `gardening` + `related`) fixed a real lexical mismatch.
4. **Scaffold-term filtering** removed question-construction words that otherwise dominated BM25.
5. **First-person action evidence** fixed count-style evidence such as properties viewed before an offer.
6. **Speaker-aware fact ranking** boosted user-sourced facts and penalized assistant-authored generic facts. This raised DEV recall-all from 94.55% to 96.36% and recall-any to 100%.
7. **Typed episodic frames** for hypernym/instance gaps:
   - sports → triathlon/5K/soccer tournament with first-person participation;
   - cooking → baked/made a concrete food, context-gated by terms such as `friend`.
   These took DEV retrieval to 100% recall-all@5.
8. **Page-level typed evidence propagation** was necessary because decisive user evidence often sits in a different chunk from the representative high-BM25 chunk.

## What did not work

- Approximate `couple/few days ago` windows repeatedly failed. They moved direct evidence slightly but excluded linked context needed for recall-all.
- Broad concept/synonym expansion did not help; it mostly increased noise.
- Semantic fallback reranking everything did not help.
- Expanding generic action-fact extraction did not help.
- Best-fact rank propagation alone did not help and, when combined with typed facts, amplified recency noise because in-range user facts have a high baseline even without topical overlap.
- A hard topical-overlap gate for facts removed useful episodic context and did not flip the remaining failures.
- Broad user-turn boosting for general user-centric questions badly amplified noise; it had to be restricted to concrete typed episodic frames.
- Scholarly/publication-artifact lexicons did not solve the publication/conference miss.

## Honest assessment

The DEV retrieval metric is saturated, but this is not evidence of a generally solved memory system. HOLDOUT recall-all stayed flat at 80.85%, and recall-any/frac slightly declined. That means some DEV gains—especially the highly specific typed frames—are useful benchmark evidence handling but not proven generalization. The more general speaker-aware change improves multi-session HOLDOUT retrieval substantially but trades off rows in preference/user/knowledge-update types.

DEV QA nevertheless improved from 60.0% to 65.0% with the same small answer/judge model. This suggests better evidence selection can help answers even when the local model is weak. The remaining bottleneck is no longer DEV evidence recall; it is answer reasoning, evidence synthesis, and generalization.

## Gap to Hindsight and other systems

Published Hindsight results use much larger open or proprietary backbones and a more complete retain/recall/reflect architecture. Under this loop's constraints (`qwen2.5:1.5b`, no paid APIs, no embedding backend locally), VAULT cannot be meaningfully compared point-for-point with those published numbers. The honest local gap is:

- VAULT retrieval can find the right DEV evidence extremely well, but qwen2.5:1.5b often fails to synthesize it.
- Hindsight-style entity summaries, belief revision, and reflection are still missing.
- There is no robust vector/semantic channel in the local runs. This absence forced useful deterministic improvements, but semantic instance/category matching remains limited.
- HOLDOUT generalization must improve before claiming parity. In particular, future work should optimize a non-saturated retrieval/QA objective rather than DEV recall-all@5, which is now 100%.

## Final research pass

A final search of current LongMemEval/memory-system results found no new retrieval idea that could improve the saturated DEV metric. The promising remaining directions are answer-side reflection/synthesis, entity summaries, belief revision, and robust semantic embeddings. Those are outside the retrieval-only judging rule and/or require a new validation objective, so the loop was halted at the retrieval ceiling rather than performing meaningless iterations that mathematically cannot gain the required +1 point.

## Reproducibility artifacts

- DEV retrieval final: `bench/out/dev60-retrieval/dev60_retr_iter25_scoped_typed.summary.json`
- HOLDOUT retrieval baseline/final: `bench/out/holdout-retrieval/holdout_retr_base.summary.json`, `bench/out/holdout-retrieval/holdout_retr_iter25.summary.json`
- DEV QA final: `/tmp/vault-qa-iter25-out/dev60_qa_iter25_engram.jsonl` (transient local artifact)
- Detailed iteration history: `docs/research/loop-log.md`
- Idea disposition: `docs/research/idea-backlog.md`

The Kaggle notebook already runs the `vault-parity` branch ref, so it points at this final engine without a hardcoded intermediate commit.
