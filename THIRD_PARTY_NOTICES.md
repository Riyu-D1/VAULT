# Third-party notices

VAULT is MIT-licensed. The parity implementation in this branch is independent implementation; no competitor source code or proprietary assets are copied into this repository.

## Licenses reviewed

- **Hindsight** (`vectorize-io/hindsight`): MIT License, copyright Vectorize AI, 2025. Concepts researched: memory banks, retain/recall/reflect framing, provenance-oriented memory operations. No source copied.
- **verbatim** (`mosesman831/verbatim`): MIT License, copyright 2026 Verbatim contributors. Concepts researched and independently adapted: turn-level conversational memory units with speaker/session provenance, deterministic temporal/query analysis, fielded hybrid retrieval lanes, reciprocal-rank fusion, evidence-bearing consolidation, and benchmark context-packaging ideas. No verbatim source code is copied into VAULT unless explicitly noted beside the relevant implementation.
- **mem0**: Apache License 2.0. Concepts researched: add/search/history-style memory APIs, user/agent/run scoping, temporal memory behavior. No source copied.
- **Zep / Graphiti**: Apache License 2.0. Concepts researched: temporal knowledge graph, episodes as provenance, entity/relation validity windows, hybrid retrieval. No source copied.
- **Cognee**: Apache License 2.0. Concepts reviewed for memory/knowledge pipeline research. No source copied.
- **supermemory**: MIT License. Concepts reviewed for memory ingestion/search product design. No source copied.
- **MemoryOS**: Apache License 2.0. Concepts reviewed for memory organization research. No source copied.
- **Letta**: current behavior was researched from current public documentation/concepts. The retired V1 server implementation was not inspected as a basis for implementation and no archived code was copied.
- **Obsidian**: proprietary/closed source. Behavior was reimplemented clean-room from public documentation and interoperable plain-text formats (Markdown, YAML, `.canvas` JSON as user data). No Obsidian code, images, CSS, icons, or proprietary assets were copied.

## Runtime/build dependencies

Dependencies are governed by their own licenses as recorded in `package.json` and `package-lock.json`. This file is not a substitute for generated dependency-license reports in downstream distributions.
