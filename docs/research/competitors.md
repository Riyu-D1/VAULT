# Agent-memory competitor research

This document distills implementation-relevant techniques from the competitor repositories cloned in `/private/tmp/vault-research`; it is not a marketing comparison. Scores are meaningful only when measured in this repository's harness with the same answer and judge model.

## Hindsight (vectorize-io/hindsight)

High-impact techniques:

- **Typed memory model**: separates objective/world facts, assistant/user experiences, observations, directives, and consolidated mental models rather than treating all text as equivalent chunks.
- **LLM-assisted structured extraction on retain**: extracts what/when/where/who/why, event intervals (`occurred_start/end`), entities, fact type, and causal/backward relations.
- **Bi-temporal/event-time recall**: distinguishes when something was mentioned from when it happened and anchors relative dates at query time.
- **Four-way retrieval per fact type**: semantic, BM25, graph, and temporal retrieval executed in parallel and fused with reciprocal-rank fusion; copies of a memory found by multiple arms retain all arm scores.
- **Cross-encoder reranking plus evidence boosts**: reranker ordering is modified by recency, temporal proximity, and proof/evidence counts, with fallback rank normalization when no reranker exists.
- **Small specialized local models**: a tiny date parser and optional decision/reranker models reduce cost and latency compared with using a large LLM for every judgment.
- **Embedded deployment**: current `hindsight-all` supports embedded Postgres (`pg0`), so the benchmark must not use the obsolete `hindsight-api`/external-Postgres adapter.

VAULT gaps originally: shallow regex facts, mention-time rather than event-time semantics, no cross-session digest, aggregation-hostile diversification, no cross-encoder, and an obsolete competitor adapter.

## Zep/Graphiti

High-impact techniques:

- **Temporal knowledge graph**: entities and relationships are first-class graph objects; facts carry validity intervals and episode provenance.
- **Hybrid retrieval**: semantic embeddings + lexical retrieval + graph traversal, with cross-encoder reranking modules.
- **Entity evolution**: entity summaries and relationships update as episodes arrive instead of freezing a profile once.
- **Episode provenance**: every graph fact can be traced back to source episodes.

Relevant lesson for VAULT: relation rows must remain evidence-linked to chunks/notes; a graph without provenance is not trustworthy memory.

## mem0

High-impact techniques:

- **Memory update operations**: extraction is followed by add/update/delete decisions against existing memories rather than blindly appending duplicates.
- **User/session/agent scopes**: memories are explicitly scoped so personalization does not leak across agents or tasks.
- **Preference/profile orientation**: user facts and preferences are promoted over generic episodic text.

VAULT already has deterministic supersession/observations; the missing part is broader event coverage and better update-aware presentation.

## Cognee

High-impact techniques:

- **Graph construction from multiple modalities**, with extraction that can use small local NER models.
- **Session distillation**: accepted lessons are curated into permanent memory rather than retaining every interaction equally.
- **Retriever routing** depending on whether the query needs graph, vector, or code context.

## Supermemory

High-impact techniques:

- **Ontology-first memory**: facts, preferences, projects, and profile summaries share one structure instead of isolated embeddings.
- **Automatic profile construction** and project/container scoping.
- **Explicit memory CRUD + recall APIs**, a useful API-contract lesson.

## MemoryOS

High-impact techniques:

- **Hierarchical memory operating-system design**: storage, updating, retrieval, and generation are separate cooperating modules.
- **Long/short-term interaction**: recent working memory is summarized and migrated into longer-term stores.

The cloned repository provenance should be verified before citing quantitative claims; use it as architectural inspiration only until then.

## Letta

The cloned `letta-ai/letta` repository explicitly says it is only a landing page and prohibits benchmarking the archived V1 implementation as current Letta. It is therefore excluded as a current competitor implementation. Current development is in `letta-ai/letta-code`.

## LongMemEval/LoCoMo implications

The weak VAULT categories are exactly those that need more than chunk retrieval:

- **Multi-session/count** questions require repeated facet evidence across sessions. Diversity-first MMR is harmful because repeated mentions are the answer evidence.
- **Temporal-reasoning** questions require event dates resolved relative to the session date, not just note dates or lexical date matches.
- **Knowledge-update** questions require active/superseded state and chronological presentation.
- **Preference** questions require consolidated user preferences, not only raw snippets.
- **Single-session-assistant** questions are mostly raw-evidence lookup; structured memory must not displace exact assistant text.

## Implemented in `vault-engine-v2` so far

- deterministic conversational date resolution (`last Thursday`, `two weeks ago`, `in February`, `this year`) into exact dates or inclusive spans;
- event/start/end and mention-date metadata on facts;
- broader episodic extraction for acquisition, duration events, appointments, bedtime, travel, and first-person event mentions;
- subject-predicate-object relation rows and entity co-occurrence edges;
- a cited cross-session memory digest in `recall` while retaining raw evidence;
- aggregation-aware MMR behavior;
- optional local int8 ONNX cross-encoder reranking (`ENGRAM_RERANKER=1`);
- Intel-macOS-compatible ONNX Runtime pin for local int8 embedder/reranker execution;
- Kaggle serving path targeting Qwen2.5-32B-Instruct-AWQ with 14B AWQ fallback;
- rewritten Hindsight competitor adapter against current embedded `hindsight-all`/`hindsight-client`.

## Not yet established

No competitor technique should be claimed as a win until measured in `docs/research/ablations.md`. In particular, Hindsight still needs a successful small dev run on Kaggle infrastructure before its accuracy can be reported honestly.
