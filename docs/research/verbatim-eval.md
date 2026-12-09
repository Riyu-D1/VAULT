# verbatim evaluation

Source reviewed: `https://gitlab.com/mosesman831/verbatim` at `64364c5` (`docs: correct license to MIT`), cloned to `~/verbatim` on 2026-12-08. Review covered the public README/benchmark docs, v5/v7 contract documents, the `Memory` facade, storage schema, source/unit projection jobs, enrichment packages, v7/v8 retrieval pipeline lanes/fusion/rerank/pack/verdict code, consolidation/profile code, and the AMB provider used for the published benchmark rows.

## Licence

verbatim is **MIT licensed** (`LICENSE`, copyright 2026 Verbatim contributors). MIT permits copying, modification, merger, publication, distribution, sublicensing, and sale, subject to preserving the copyright and permission notice in copies or substantial portions. Any copied or adapted code in VAULT must therefore keep attribution in `THIRD_PARTY_NOTICES.md`. No copyleft or patent restriction was found in the reviewed repository.

## Published benchmark claims

`README.md` and `BENCHMARKS.md` claim the following measured results on the Agent Memory Benchmark (AMB) harness, using answer model `mimo-v2.6-flash` and judge `nemotron-3.5-lightning`, temperature 0:

| benchmark | claimed verbatim | claimed comparison |
|---|---:|---|
| LoCoMo-10 | 94.94% deterministic | MemMachine 91.7% |
| PrecisionMemBench | 100% | open-knowledge-format 46.75% |
| SDEBench | 100% | no published baseline |
| LifeBench | 83.2% | MemOS 55.22% |
| LongMemEval-S | 87.8% deterministic | Mastra 92.8%, Chronos 95.6% |
| MSC-MemFuse-MC10 | 98.6% | no published baseline |
| MemBench reflective | 74.7% | no published baseline |
| PersonaMem-32k / 128k | 73.0% / 67.9% | Ever-EOS about 45% on 128k |
| BEAM | 67.5% | baseline pending |

The repository itself warns these are not strict apples-to-apples comparisons because reader/judge pairs differ. It also records that LongMemEval-M partial coverage was much lower (54.88% on a partial union), so the published S score should not be generalized uncritically.

The recommended LongMemEval recipe in `eval/amb/RECOMMENDED_ENV.md` is not the bare engine. It uses the AMB provider with a 16k token budget, deterministic/unbounded search deadline, LLM query expansion (QX), relevance feedback, entity slicing/splicing, turn-level rescoring, date arithmetic injection, enumeration breadth coverage, temporal rendering, chronological ordering for temporal questions, timeline generation, turn clipping, user-turn context expansion, and full small-session delivery. This distinction matters: a large part of the benchmark performance is in retrieval/context packaging, not only in the storage engine.

## Architecture

### Storage model

- Single local SQLite database in WAL mode; SQLite is authoritative and projections are rebuildable derived state.
- Sources are stored as immutable byte payloads in `sources`/`source_revisions`; every fact/unit is expected to carry byte-pinned provenance back to source bytes.
- Schema layers are additive: v1/v2 claim/evidence tables, v3 governance/security/evidence envelopes, v5 source projections, v7 unit/fact/retrieval tables. The reviewed checkout has 61 base tables and 22 v7 tables.
- Important v7 tables include `units`, `unit_fts_rows`, `unit_fts_content`, `unit_vectors_block`, `entity_canon`, `entity_mentions`, `entity_aliases_v7`, `graph_edges`, `events_v7`, `state_facts`, `preferences`, `standing_rules`, `observations_v7`, `profiles_v7`, `standing_queries`, `t2_facts`, `unit_time_mentions`, and corpus statistics tables.
- A durable job queue drives asynchronous indexing/derivation. Readiness receipts track whether lexical, semantic, source, and derived branches are settled. `Memory.add` is durable immediately, but retrieval can honestly report pending/partial until jobs finish.
- Governance is unusually thorough: scope partitions, grants, purposes, quarantine, purge/erasure closure, revision fencing, and generation snapshots. These are important for safety but are mostly orthogonal to benchmark recall.

### Write path and indexing

1. `Memory.add` validates and writes a `SourceEnvelopeV3` atomically. It supports legacy blob content and, critically for chat memory, `messages=[{speaker,text,at,...}]` plus `session_id`/`occurred_at`.
2. Turn-aware adds synthesize a transcript payload while retaining message metadata. This makes one source per conversational session but projects one addressable unit per turn.
3. `source_project` strictly decodes bytes, normalizes text, writes source lexical projections/FTS, entity postings, enrichment rows, dedup links, update candidates, and then v7 unit projections in a generation-fenced transaction.
4. `projections/units_v7.py` deterministically derives turn, sentence-window, session, episode, and related units with byte offsets. It is a pure function of source row + revision metadata + add arguments.
5. `jobs/units_jobs.py` writes:
   - five-field unit FTS rows (`text`, `entities`, `when`, `speaker`, `session`) with exact/stem/trigram shadow indexes;
   - entity mentions and canonical entity vocabulary;
   - conservative entity alias proposals;
   - deterministic event tuples;
   - preference/state facts;
   - standing rules;
   - temporal mentions;
   - document lengths and corpus statistics.
6. `source_embed` writes deterministic local vectors. The default local encoder is a pure-stdlib hashing subword encoder (384 dimensions, blake2b feature hashing over word unigrams and character n-grams); no neural model or network is required. Document-side vectors can include contextual headers such as date/speaker/session.
7. `infer=True` additionally harvests/admits claim structures. In one local prototype this produced more than a thousand claim-admission jobs for a 449-turn LongMemEval haystack and dominated ingest cost. `infer=False` keeps source visibility but cancels harvest; the unit/source retrieval path still exists. This is an important cost/performance knob for local evaluation.
8. Deterministic supersession/update machinery detects replacement/correction candidates and keeps active/historical lifecycle state rather than overwriting evidence.

### Query analysis

`querying/query_view.py` builds an immutable query view before retrieval:

- `norm/v2` performs strict UTF-8, identifier-channel extraction, NFKC/casefold/diacritic folding, clitic handling, token offsets, and Porter stemming. Stopwords remain indexed; downstream IDF decides their value.
- Entity extraction matches query terms against the scope's canonical entity vocabulary, not just capitalization.
- `intent/v2` deterministically classifies identifier, temporal point/order/range, duration, count aggregate, current value, history, preference, comparison, causal, open-domain, abstain-likely, multi-hop, and lookup intents.
- `temporal/v2` resolves many English expressions into half-open UTC intervals: ISO/named/slash dates, relative day/week/month/year forms, last/this/next periods, seasons, holidays, “a few/couple … ago”, “recently”, ordinal weeks, before/after/since/until, and vague-but-kept unknowns.
- Facet decomposition can split multi-part questions into subqueries that run through the same lanes and receive facet-coverage credit.

### Retrieval lanes

The current default v8.5 ship-set is four peer lanes: lexical, fuzzy, dense, and temporal. Entity, graph, typed, and observation lanes remain registered but are off by default because measurements did not justify their cost. The pipeline is explicit and honest about degraded lanes.

Key lanes:

- **Lexical (`lexical.py`)**: fielded BM25F over unit FTS. Fields and weights are text 1.0, entities 0.8, when 0.6, speaker 0.3, session 0.2; exact and stem channels have different weights. Corpus statistics are computed over the eligible set, with rare-term-first nomination capped by policy. Phrase/proximity probes feed later reranking.
- **Fuzzy (`fuzzy.py`)**: only runs for out-of-vocabulary terms. Uses bounded edit-distance respelling from the FTS vocabulary plus trigram substring matching. Identifiers are never fuzzed.
- **Dense (`dense.py`)**: cosine search over packed contiguous vector blocks. No encoder means honest unavailable, never fabricated scores. Query encoding uses the raw query; contextual headers are a document-side indexing decision.
- **Temporal (`temporal.py`)**: retrieves units overlapping the resolved query window, uses event-backed units first for temporal intents, spreads results across time buckets, and uses temporal mentions inside a unit rather than only session time. No-window fallback is restricted to units with query/entity evidence rather than a broad recency sweep.
- **Entity (`entity.py`)**: exact canonical-entity postings with alias expansion only through active aliases; rare entities are IDF-weighted and dominant entities capped.
- **Typed (`typed.py`)**: retrieval through structured `state_facts`, `preferences`, `events_v7`, and quote-verified facts for fact-shaped intents.
- **Observations (`obs.py`)**: surfaces consolidated beliefs/profiles/standing-query artifacts only through their supporting units, never as unsupported generated memory.
- **Graph (`graph.py`)**: bounded personalized PageRank over typed unit graph edges, seeded by lexical/entity candidates and constrained to the eligible set.
- **Source (`source.py`)**: governed raw-source coverage floor so a store can retrieve before or without unit projection.

### Fusion, ranking, verdicts, and packing

- S2 lanes run as peers under explicit deadline slices; degradation is recorded as skipped/partial/unavailable/deadline.
- S3 uses weighted reciprocal-rank fusion (`1/(60+rank)`), not raw score summation, avoiding cross-lane score-scale collapse. Only `ok`/`partial` lanes contribute. Weak-lane gates can suppress noisy lanes.
- S4 deterministic feature reranking uses features such as RRF normalization, IDF-weighted coverage, phrase/proximity, speaker match, temporal proximity, facet coverage, and lane-provided signals.
- S5 is an optional cross-encoder hook; the public local benchmark recipe does not depend on a neural cross-encoder.
- S6 applies bounded multiplicative recency/proximity/proof boosts, deliberately capped so recency cannot become the whole ranking.
- S7 computes structural support verdicts. Literal term coverage can label support but must not delete evidence outright; contradictions/insufficient evidence are represented honestly.
- S8 packing greedily emits the fewest tokens needed, keeps session grouping, collapses duplicates only when signatures prove duplication, attaches neighbor context, and truncates rather than returning an empty pack.
- The AMB provider then performs a second, benchmark-critical packaging layer: resolve hit units back to `(session, turn ordinal)`, expand turns around hits, optionally deliver full small sessions, reorder/diversify sessions, render dates/relative-date markers/timelines, clip long turns around query terms, and trim to a token budget.

### Consolidation and reflection

- `consolidate_v7.py` scans unconsolidated units and re-derives slot assertions from state facts, preferences, events, and entity mentions.
- An observation is emitted only when at least two distinct units from at least two evidence families agree on a `(subject, slot, value)`. Observations carry grounded support references.
- Profiles are materialized per subject/slot. Contradictions are preserved as rival slots rather than flattened.
- Reflection emits labeled hypotheses for open conflicts; it does not use a host model or mutate authority.
- Standing queries can be rebuilt in the background, but dirty artifacts are labeled rather than hidden.

## AMB provider techniques likely responsible for benchmark strength

The published rows use `eval/amb/provider.py`, whose retrieval post-processing is much richer than the core `Memory.search` surface:

1. Per-session `Memory.add(messages=...)` ingest, preserving speaker, turn order, timestamps, and a provider-owned session index.
2. Deterministic hit-to-turn resolution through `vobj1.unit` byte pins and quote containment.
3. Neighbor expansion around hit turns; optional wider user-turn context because user evidence is often adjacent to assistant boilerplate.
4. Full delivery of small sessions when cheap, with byte caps and clipping to avoid one long session starving the pack.
5. Relevance feedback: rare terms from initially hit sessions are appended to a second search.
6. LLM query expansion (QX): candidate/instance and context terms are generated once per query, cached, searched, and spliced into the middle of the hit list. LongMemEval is one of the datasets where verbatim reports QX as load-bearing.
7. Entity-anchored splicing: canonical entity mentions are scored using IDF-weighted query/QX/domain-term overlap, geography relations, proper-noun/junk filters, and then their evidence turns are inserted into the pack.
8. Turn-level rescoring: after a session is nominated, every turn is rescored against query/QX terms so the right turn—not merely the hit unit's neighborhood—is delivered.
9. Session-diversity ordering for enumerative questions.
10. Enumeration breadth coverage: hit sessions spend only part of the budget, then un-nominated sessions contribute a few clipped turns chronologically so count/all-style questions can see zero-overlap instances.
11. Date arithmetic probes: expressions such as “44 days after March 20” or “226 days before New Year” are resolved and the matching session is injected.
12. Temporal presentation: relative date tags, earliest/most-recent pole labels, chronological/recent ordering for temporal questions, and a timeline document mapping dates to memory positions.
13. Long-turn clipping around query terms rather than positional truncation.

## Local feasibility observations

A one-haystack prototype on a DEV60 LongMemEval item used the real provider with `infer=True`, deterministic hashing vectors, and the recommended LongMemEval retrieval environment. Ingesting 45 sessions/449 turns took about 140 seconds unloaded and processed 1,345 jobs (1,334 succeeded, 11 quarantine failures later partly released/admitted by the provider's eval operator pass). Retrieval then took about 1.5 seconds and produced a 16k-token session pack. A controlled `infer=False` repeat processed only 121 jobs yet produced the identical first 26 retrieved session ids; claim harvesting is therefore not needed for the v7 unit-lane retrieval path being measured here. Full DEV+HOLDOUT measurement still requires parallel pre-ingestion because `source_project` itself is CPU/SQLite heavy.

## Local measurement snapshot (2026-12-08)

Using the real verbatim engine through `bench/lib/verbatim_adapter.py`, the recommended LongMemEval retrieval recipe, `infer=False`, QX disabled, weak quarantines released by the eval operator, and strong quarantines left held, DEV60 retrieval recall-all@5 is **61.82%** (34/55 scored; recall-any 87.27%, recall-fraction 75.55%). By type: knowledge-update 100%, multi-session 41.67%, single-session-assistant 100%, single-session-preference 42.86%, single-session-user 100%, temporal-reasoning 33.33%. Provider retrieval p50 is 5.59s. This is not comparable to verbatim's published LLM QA accuracy: it is a local retrieval-recall measurement under the same harness used for VAULT. HOLDOUT retrieval recall-all@5 in the same local configuration is **72.34%** (68/94 scored; recall-any 92.55%, recall-fraction 83.39%). By type: knowledge-update 78.57%, multi-session 60.00%, single-session-assistant 100%, single-session-preference 50.00%, single-session-user 92.31%, temporal-reasoning 64.00%. Provider retrieval p50 is 3.81s. Artifact: `bench/out/retrieval_lme_s_verbatim_holdout_noqx_inferfalse.summary.json`.

VAULT's fresh transformer-backed baseline at the same checkpoint is DEV60 recall-all **98.18%** and HOLDOUT **80.85%**; the final kept verbatim-inspired port stack reaches DEV **100%** and HOLDOUT **91.49%**.

The clean same-harness verbatim DEV60 QA run completed at **37/60 correct** with no infrastructure-error rows (`qwen2.5:1.5b` answer+judge, 1500-token budget, QX disabled, `infer=False`). By type, including abstention rows: knowledge-update 3/5, multi-session 3/13, single-session-assistant 7/10, single-session-preference 7/7, single-session-user 6/7, temporal-reasoning 11/18. Artifact: `bench/out/lme_s_verbatim_dev_noqx_inferfalse_b1500_qwen15.jsonl`. This QA number is a local small-model measurement, not a reproduction of verbatim's published cloud-model benchmark score; it is also noisy because the answer model sometimes ignores or misuses retrieved evidence.

## Porting candidates for VAULT

Ranked by likely generalization value rather than benchmark-specific gaming:

1. Turn-level memory units with speaker, ordinal, session, timestamp, and byte/line provenance.
2. Hit-to-turn resolution plus neighbor/user-context expansion in answer packing.
3. Deterministic temporal resolver and explicit temporal lane/window matching.
4. Turn-level rescoring inside nominated sessions.
5. Fielded lexical scoring (text/entity/time/speaker/session) rather than one flat chunk string.
6. Intent classification and intent-aware lane weights/packing.
7. Rare-term-first lexical nomination and explicit phrase/proximity evidence.
8. Entity canonicalization + exact mention postings + conservative aliases.
9. Structured preference/state/event extraction and typed retrieval.
10. Session-diversity and enumeration-aware packing for count/all questions.
11. Query expansion/relevance feedback as an optional LLM-assisted lane, carefully bounded for latency.
12. Timeline/relative-date rendering for answer context (QA-side, not retrieval recall-side).
13. Consolidated observations/profiles backed by multiple evidence families.
14. Fuzzy OOV respelling/trigram lane.
15. Hashing subword dense vectors as a deterministic no-network fallback semantic channel.
16. Date arithmetic session probes.
17. Graph PPR over typed unit relationships.
18. Standing rules/procedures (important for agents but less relevant to LongMemEval retrieval).
19. Supersession-aware lifecycle filters and explicit conflict preservation.
20. Structural support verdicts/abstention labels.

## Initial integration risk notes

- DEV retrieval recall-all is already 100%, so the original +1-point DEV gate has no headroom. A literal application makes every possible integration a reject before measurement. The only sensible operational interpretation is to require DEV to remain at 100% and use HOLDOUT improvement as the generalization signal, while preserving the other gates. This should be recorded transparently in the loop log.
- verbatim's LongMemEval recipe includes benchmark-facing packaging and optional LLM QX. These must be isolated and measured one at a time in VAULT rather than imported as one opaque stack.
- `infer=True` claim harvesting is very expensive locally. It should not be assumed necessary; measure whether unit-level retrieval carries the benefit first.
- Some AMB-provider behavior depends on external session-index sidecars rather than the core engine. Porting the idea into VAULT should use VAULT's own database/schema, not spawn or depend on verbatim at runtime.

## Porting disposition coverage (2026-12-09)

The verbatim merge loop dispositioned the techniques above as follows. “Already present” means VAULT had a direct architectural equivalent before the verbatim merge, so there was no missing technique to port; those equivalents are listed explicitly rather than silently counted as new work.

| verbatim technique | disposition |
|---|---|
| Turn-level memory units with speaker/session provenance | Tried in `vb6`; rejected because finer units weakened session anchoring and broke DEV before a full run. |
| Hit-to-turn resolution plus neighbor/user expansion | Tried broadly in `vb1` and page-propagated in `vb10`; both rejected. VAULT retains its pre-existing query-term-centered best-window extraction. |
| Deterministic temporal resolver and temporal lane | Kept in scoped form as `vb7` mention-time/event-time separation; additive/hard-window variants `vb2`/`vb3` were rejected. |
| Turn-level rescoring inside nominated sessions | Broad form `vb1` rejected; high-precision scoped user-turn/state adaptations were kept in `vb9`, `vb11`, `vb17`, and `vb19`. |
| Fielded lexical/BM25F scoring | Tried in `vb24`; rejected with zero target-row flips. |
| Intent classification and intent-aware weighting | Already present in VAULT `analyzeQuery` query types/cues and channel weights. |
| Rare-term-first weighting and proximity evidence | Already present through rare-term weighting, strict/AND lexical nomination, and proximity scoring. |
| Entity canonicalization, postings, aliases | Entity/link graph already present; strengthened exact-entity weighting tried in `vb15` and rejected because missing counterpart sessions often lack the entity. |
| Structured preference/state/event extraction | Typed facts already present; scoped achievement/acquisition lifecycle evidence kept in `vb17`/`vb19`; broader event nomination `vb20` rejected. |
| Session diversity and enumeration-aware packing | Page-first/MMR diversity already present; stronger facet-aware variant `vb13` rejected. |
| Query expansion and relevance feedback | Pseudo-relevance feedback `vb14` and bounded local-LLM QX `vb23` both rejected; neither completed a missing evidence set. |
| Timeline/relative-date answer rendering | Already present in chronological evidence digests and date-carrying citations; improved indirectly by `vb7`. |
| Consolidated observations/profiles with evidence | Already present through typed facts, consolidation, memory digests, conflicts, profiles, and reflection reports. |
| Fuzzy OOV/trigram lane | Tried in `vb16`; rejected with zero target-row flips. |
| Hashing subword dense fallback | Tried in `vb25`; rejected with zero target-row flips and no average recall-fraction movement. |
| Date-arithmetic probes | Core relative-date resolution plus a temporal nomination lane are already present. Explicit anchored arithmetic such as “44 days after March 20” does not occur in the local DEV/HOLDOUT questions, so a standalone probe could not produce a measurable recall gate; no untested benchmark-relevant instance remained. |
| Graph propagation/PPR-style evidence expansion | Adapted conservatively as semantic evidence-chain expansion `vb5` and kept; stronger propagation `vb18` rejected. |
| Standing rules/procedures | VAULT already has always-visible memory blocks plus reflection/consolidation machinery. LongMemEval DEV/HOLDOUT contains no procedural-rule evidence family for a retrieval-recall probe. |
| Supersession-aware lifecycle/conflict handling | Active/superseded fact state and conflicts already present; acquisition lifecycle state evidence kept in `vb19`. |
| Structural support verdicts/abstention labels | VAULT already emits strong/moderate/weak hit confidence and marks digest facts as evidence to verify. Full verbatim-style group verdicts are answer-packaging/governance machinery rather than a retrieval-recall technique and were not benchmark-applicable. |


### Core-pipeline accounting

The table above tracks the benchmark-facing porting candidates. The lower-level verbatim engine techniques reviewed in the architecture pass are accounted for here as well:

| verbatim core technique | disposition |
|---|---|
| Immutable source bytes, byte-pinned evidence, rebuildable projections | VAULT already stores source text/chunks in SQLite with file/line provenance and rebuildable lexical/vector/fact projections. Verbatim's stronger byte-pinning and generation fencing are integrity/governance machinery, not a retrieval-ranking technique, so they were outside the benchmark porting gate. |
| Durable asynchronous indexing jobs, readiness receipts, degraded-lane reporting | VAULT's local bench indexes before querying and its optional channels fail closed/empty rather than fabricating results. The full job/receipt control plane is operational machinery and was not benchmark-applicable. |
| Unicode normalization, token offsets, stopword/identifier handling, Porter stemming | VAULT already performs deterministic lowercase Unicode tokenization, stopword removal, hyphen-compound expansion, exact/AND FTS, and suffix tolerance. Broad stemming was tried in `vb21` and scoped stemming in `vb22`; both were rejected. Full diacritic/Porter normalization had no demonstrated benchmark-relevant failure family after those probes. |
| Facet decomposition and facet coverage | VAULT already models compound-question evidence through rare-term coverage and MMR novelty. A stronger verbatim-inspired facet-aware MMR variant was tried in `vb13` and rejected; the remaining failures were missing cross-session associations, not unweighted independent facets. |
| Weighted reciprocal-rank fusion | Already present in VAULT (`1/(60+rank)`) across BM25/strict/vector/graph/temporal/title/fact channels, with intent-dependent weights. |
| Lane deadlines/degradation states | VAULT's lanes are local deterministic/sqlite-vec lookups with fail-soft empty lanes; cross-encoder failure is non-fatal. There was no distributed deadline/degradation problem to port in the local harness. |
| Deterministic feature reranking (coverage, phrase/proximity, speaker, temporal) | Already present in VAULT's independent heuristic ranker and page fusion; several scoped speaker/user-turn features were strengthened in kept `vb9`/`vb11`/`vb17`/`vb19`. |
| Optional interaction/cross-encoder reranking | Already present in VAULT before the verbatim merge and retained. Verbatim's local recipe does not depend on a neural cross-encoder, so this is a VAULT strength rather than a missing port. |
| Bounded recency/proximity/proof boosts | Bounded recency, temporal overlap, proximity, active/superseded fact status, and confidence/importance boosts are already present. Verbatim's proof-artifact boost has no separate proof-artifact family in the LongMemEval harness. |
| Fewest-token packing, session grouping, duplicate collapse, clipping | Already present as budgeted page-first packing, snippet deduplication, MMR coverage, and query-term-centered best-window clipping. Verbatim-style neighbor/full-session packaging was tried through `vb1`/`vb10` and rejected. |
| Raw-source coverage floor | Directly present because VAULT retrieval is over source-derived chunks; there is no separate projected-unit-only mode that can lose access to the raw source. |
| Dense vectors with document-side contextual headers | VAULT already embeds the conversational chunks (including speaker turns) with a stronger transformer encoder. A separate low-resource contextual-header hashing lane was represented by the `vb25` probe and rejected. |
| Claim harvesting/inference (`infer=True`) | Measured locally: disabling it preserved retrieval order on the controlled haystack while reducing jobs 1345→121. VAULT already has deterministic typed facts; the expensive harvested-claim layer was therefore accounted for as unnecessary for this retrieval measurement rather than ported. |
| Observations/profiles as a retrieval lane | VAULT's memory digest, typed facts, consolidation/conflict state, and profile-like rollups already surface consolidated evidence. A separate observation nomination lane would duplicate those existing channels. |
| Standing-query rebuilds | Agent-operations machinery rather than a LongMemEval retrieval technique; no benchmark question family exercises it. |
| Governance/security scopes, grants, quarantine, purge closure | Important production machinery but orthogonal to recall in this single-user local benchmark. Verbatim quarantine behavior was measured and disclosed as a verbatim evaluation caveat, not ported as a ranking feature. |

Taken together, the two tables cover every retrieval-relevant stage identified in the review: lexical, fuzzy, dense, temporal, entity, typed, observation, graph, and source lanes; query normalization/intent/facet analysis; reciprocal-rank fusion; deterministic and interaction reranking; recency/proximity/status boosts; support labeling; budgeted packing/clipping; and the AMB provider's hit-to-turn expansion, relevance feedback, QX, entity splicing, diversity/enumeration handling, date probes, timeline rendering, and full/neighbor-session packaging. Lower-level storage, governance, security, and job-control machinery is explicitly accounted for as non-ranking machinery rather than silently omitted.

The termination evidence is therefore twofold: the benchmark-applicable porting candidates were tried or already had direct equivalents, and the six most recent novel probes (`vb20`–`vb25`) were consecutive rejects after `vb19`.
