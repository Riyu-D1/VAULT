# Iterative memory-engine loop log

| iteration | commit | idea | DEV before | DEV after | latency/tokens | verdict |
|---|---|---|---|---|---|---|
| setup | 61c1c0b | STEP0 clean Kaggle bench + fixed DEV60/HOLDOUT split + local CPU harness | pending | pending | local proxy: Qwen2.5-1.5B, budget 1500 | infrastructure only; not an engine iteration |
| retrieval-baseline | pre-loop | BM25/structured retrieval, k=5, DEV60 | recall-all 78.18% (43/55), multi-session 66.67%, temporal 73.33%, preference 57.14% | — | p50 95ms | baseline; no LLM calls |
| iter1 | a69d69f | enable cross-encoder reranking by default | recall-all 78.18% | recall-all 81.82% (+3.64 pts); multi-session +8.3, knowledge-update +20, no type drops | p50 95ms -> 1620ms | KEEP: exceeds +1 pt with no per-type regression >2 |
| iter2 | uncommitted/reverted | colloquial relative dates (“couple/few days ago”) | recall-all 81.82% | recall-all 81.82% (+0.00 pts); recall-any +1.82 but no type recall-all gain | p50 1620ms -> 1567ms | REJECT: no recall-all improvement >=1 pt; reverted |
| iter3 | a5df996 | boost user-turn evidence for count/temporal/update retrieval | recall-all 81.82% | recall-all 85.45% (+3.64 pts); multi-session +8.3, temporal +6.7, no type drops | p50 1620ms -> 1530ms | KEEP: exceeds +1 pt with no per-type regression >2 |
| iter4 | uncommitted/reverted | semantic fallback: include every page for recommendation/preference cross-encoding | recall-all 85.45% | recall-all 85.45% (+0.00 pts), latency worsened | p50 1530ms -> 2084ms | REJECT: no recall-all gain; raw cross-encoder logits were badly calibrated, so fallback could not reorder enough; reverted |
| iter5 | ae661b2 | calibrate cross-encoder scores and use query-type-aware fusion weight | recall-all 85.45% | recall-all 89.09% (+3.64 pts); preference +28.6, temporal flat, no type drops | p50 1530ms -> 1505ms | KEEP: third kept change; exceeds +1 pt with no per-type regression >2; DEV60 QA batch check required |
| iter6 | uncommitted/reverted | richer typed user-action fact extraction (baked/viewed/participated/etc.) | recall-all 89.09% | recall-all 89.09% (+0.00 pts); nDCG +0.001 only, no type movement | latency not comparable because DEV60 QA was saturating CPU during probe | REJECT: extracted action facts did not affect ranking enough; reverted |
