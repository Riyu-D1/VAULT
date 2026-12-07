# Feature parity matrix: VAULT vs Obsidian, Hindsight, mem0, Zep/Graphiti, Letta

Research date: 2025-12-07. This matrix is based on public documentation, public repository documentation, and observed file-format behavior. Obsidian is closed source; no Obsidian code or assets were copied. Hindsight is MIT, mem0/Graphiti are Apache-2.0, and current Letta concepts were researched from current docs rather than the retired V1 implementation.

Legend: **have** = core behavior implemented; **partial** = useful subset implemented; **missing** = not implemented. VAULT improvements over the reimplemented/copied concept are called out explicitly.

| # | Feature | Obsidian | Hindsight | mem0 | Zep/Graphiti | Letta | VAULT | VAULT improvement |
|---:|---|---|---|---|---|---|---|---|
| 1 | Plain Markdown files as source of truth | have | missing | missing | missing | partial | **have** | same files serve humans and agents |
| 2 | YAML frontmatter/properties | have | missing | partial | missing | partial | **have** | indexed for both search and structured queries |
| 3 | Index/graph is rebuildable cache, not authoritative data | partial | missing | missing | missing | missing | **have** | deleting `.engram` loses no memory source data |
| 4 | Wikilinks and aliases | have | missing | missing | missing | missing | **have** | links additionally feed hybrid retrieval and graph ranking |
| 5 | Backlinks | have | missing | missing | missing | missing | **have** | backlinks are exposed through MCP/REST, not only UI |
| 6 | Unlinked mentions | have | missing | missing | missing | missing | **have** | each mention can become an auto-link suggestion with confidence/reason |
| 7 | Inline and frontmatter tags | have | missing | partial | partial | missing | **have** | tags participate in agent-facing structured retrieval |
| 8 | Typed properties | have | missing | partial | partial | partial | **have** | properties are queryable through a local API without a plugin |
| 9 | Bases-style database/query views | have | missing | missing | missing | missing | **partial** | query engine is local and agent-callable; visual view editor still missing |
| 10 | Daily notes | have | missing | missing | missing | missing | **have** | daily notes double as provenance-rich agent memory episodes |
| 11 | Templates with date/time variables | have | missing | missing | missing | missing | **have** | templates support Obsidian-style formatted `{{date:...}}`/`{{time:...}}` plus legacy fallback |
| 12 | Attachment files alongside notes | have | missing | partial | missing | partial | **partial** | assets are content-hashed and indexed without lock-in; rich media preview/editing remains incomplete |
| 13 | Canvas file compatibility/indexing | have | missing | missing | missing | missing | **have** | `.canvas` content is indexed into search/graph rather than treated as opaque JSON |
| 14 | Visual canvas editor | have | missing | missing | missing | missing | **have** | editor writes the same interoperable `.canvas` JSON and indexed files open directly from nodes |
| 15 | Full-text search | have | have | have | have | have | **have** | BM25 evidence is fused with graph/temporal/provenance evidence |
| 16 | Semantic/vector search | partial | have | have | have | have | **have** | local/free embeddings; no hosted vector service required |
| 17 | Note outline/navigation | have | missing | missing | missing | missing | **have** | outline is machine-readable through MCP/REST |
| 18 | Offline/local-first operation | have | partial | partial | partial | partial | **have** | zero paid APIs; ONNX embedding/reranking can run locally |
| 19 | Interactive graph view | have | missing | missing | partial | missing | **have** | graph edges come from both note links and memory co-occurrence |
| 20 | Auto-link suggestions | partial | missing | missing | missing | missing | **have** | deterministic explanations and confidence accompany every suggestion |
| 21 | One-click export/no lock-in | partial | partial | partial | partial | partial | **have** | export preserves original Markdown/YAML/assets, not a proprietary projection |
| 22 | Humans and agents share one memory store | missing | partial | partial | partial | have | **have** | same provenance model covers person-authored notes and agent-authored facts |
| 23 | Per-fact provenance: writer, time, source | missing | partial | partial | have | partial | **have** | provenance is visible in UI and encoded in plain Markdown comments |
| 24 | `retain` memory write API | missing | have | have | have | have | **have** | writes remain inspectable Markdown episodes rather than opaque rows |
| 25 | `recall` memory retrieval API | missing | have | have | have | have | **have** | returns citations plus explicit why-recalled explanations |
| 26 | `reflect` / consolidation reasoning API | missing | have | partial | partial | have | **have** | deterministic reflection is reproducible and records conflicts instead of hiding them |
| 27 | Per-user/per-agent memory banks | missing | have | have | partial | have | **have** | banks are plain folders in the vault and can be inspected in Obsidian |
| 28 | Always-visible labeled memory blocks | missing | missing | missing | missing | have | **have** | blocks are Markdown files with read-only metadata and auditability |
| 29 | Entity + temporal fact graph | missing | have | partial | have | partial | **have** | graph is derived from editable Markdown and can be rebuilt |
| 30 | Conflict detection and supersession history | missing | partial | partial | have | partial | **have** | contradictions stay open/visible rather than being silently overwritten |
| 31 | Automatic memory consolidation | missing | have | have | have | have | **have** | deterministic consolidation is testable and produces fact-history rows |
| 32 | Per-agent read/write permissions | missing | partial | partial | partial | partial | **have** | policies live in vault config and are enforced in API/SDK/MCP paths |
| 33 | Git-backed version history and undo | partial | missing | missing | missing | partial | **have** | undo writes a new reversible commit rather than rewriting history |
| 34 | Why-recalled explanations | missing | partial | partial | partial | partial | **have** | explanations expose retrieval channels, matching terms, and dates |
| 35 | MCP server | missing | have | have | have | partial | **have** | one MCP server exposes both human-note tools and agent-memory tools |
| 36 | REST API | missing | have | have | have | have | **have** | local REST shares the same contract as MCP and SDKs |
| 37 | TypeScript SDK | missing | partial | have | partial | have | **have** | zero-dependency client wraps the stable local HTTP contract |
| 38 | Python SDK | missing | have | have | have | have | **have** | zero-dependency stdlib client for benchmark/agent harnesses |
| 39 | Custom ontology/entity types | missing | partial | partial | have | partial | **partial** | frontmatter types are indexed; schema-validated custom edge types remain missing |
| 40 | Multimodal memory ingestion | missing | missing | have | partial | partial | **missing** | attachments are indexed, but image/audio/pdf content extraction is not yet implemented |
| 41 | Plugin ecosystem | have | missing | partial | partial | partial | **missing** | — |
| 42 | Managed cloud collaboration/sync | have | partial | have | have | have | **missing** | deliberate local-first gap; git/shared folders can approximate sync |

## Count

VAULT fully implements **36/42** tracked parity features. It has 3 partial implementations (visual database views, rich attachment handling, custom ontology) and 3 explicit gaps (multimodal content extraction, plugin ecosystem, managed cloud collaboration).

## Clean-room and improvement notes

- Obsidian behavior was reimplemented from public documentation and interoperable plain-text formats only. No proprietary Obsidian code, CSS, icons, or assets were copied.
- Hindsight/mem0/Zep/Letta concepts were independently implemented in TypeScript against VAULT's existing SQLite/Markdown architecture. No competitor implementation code was copied.
- The main deliberate differentiator is the shared human/agent memory substrate: provenance, permissions, conflicts, temporal facts, versioned Markdown, and retrieval explanations are integrated rather than bolted onto separate systems.
