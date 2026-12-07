import type { GraphData, MemoryFact, MemoryStats, RecallResult, SearchHit, Stats, TimelineItem } from "./types";

export const demoNotes = [
  "Projects/Apollo.md",
  "Projects/Zephyr.md",
  "Projects/Retrofit Notes.md",
  "People/Alice Chen.md",
  "People/Bob Ortiz.md",
  "Daily/2026-04-11.md",
  "Daily/2026-11-15.md",
  "Memory/Preferences.md",
];

export const demoContents: Record<string, string> = {
  "Projects/Apollo.md": `---
tags: [project, space]
date: 2026-04-10
owner: Alice Chen
---

# Apollo

Launch vehicle program for the [[Zephyr]] crewed capsule.

## Thermal protection

The thermal protection system uses phenolic-impregnated carbon ablator tiles rated to 1650°C. Re-entry heating analysis is owned by [[Alice Chen]].

## Budget

See [[Retrofit Notes]] for cost overruns on the heat shield retrofit.
`,
  "Projects/Zephyr.md": `---
tags: [project, space]
date: 2026-04-11
---

# Zephyr

Crewed capsule riding on [[Apollo]]. Docking ring redesigned after the March vibration tests; [[Bob Ortiz]] signed off on the new latch geometry.
`,
  "Projects/Retrofit Notes.md": `# Retrofit Notes

Heat shield retrofit for [[Apollo]] ran 18% over budget. Root cause: late swap of tile adhesive vendor. Mitigation tracked with [[Zephyr]].
`,
  "People/Alice Chen.md": `---
tags: [person]
---

# Alice Chen

Thermal engineer. Owns [[Apollo]] heat shield and [[Zephyr]] radiators. Prefers async design reviews; office hours Thursday.

## Preferences

Alice prefers concise written updates and uses Linear for launch work.
`,
  "People/Bob Ortiz.md": `---
tags: [person]
---

# Bob Ortiz

Structures lead. Reviewed [[Zephyr]] docking ring redesign; mentor to [[Alice Chen]] since the 2024 intern cohort.
`,
  "Daily/2026-04-11.md": `---
date: 2026-04-11
---

# 2026-04-11

- Sync with [[Alice Chen]]: [[Apollo]] thermal margin looks tight at MECO+20s.
- [[Bob Ortiz]] to re-run the [[Zephyr]] latch FEA tonight.
`,
  "Daily/2026-11-15.md": `---
date: 2026-11-15
---

# 2026-11-15

- [[Retrofit Notes]] closed out: adhesive vendor change documented.
- Remember: Alice prefers async design reviews.
`,
  "Memory/Preferences.md": `---
tags: [memory, preferences]
date: 2026-05-02
---

# Preferences

- Alice prefers async design reviews.
- Bob uses Linux workstations for FEA work.
`,
};

export const demoGraph: GraphData = {
  nodes: demoNotes.map((id) => ({
    id,
    title: id.split("/").pop()!.replace(/\.md$/, ""),
    tags: id.includes("People") ? ["person"] : id.includes("Daily") ? ["daily"] : ["project"],
    dates: id.includes("2026-11") ? ["2026-11-15"] : id.includes("2026-04-11") ? ["2026-04-11"] : ["2026-04-10"],
    created: "2026-04-10",
    modified: "2026-11-15",
  })),
  edges: [
    { from: "Projects/Apollo.md", to: "Projects/Zephyr.md", kind: "wiki" },
    { from: "Projects/Apollo.md", to: "People/Alice Chen.md", kind: "wiki" },
    { from: "Projects/Apollo.md", to: "Projects/Retrofit Notes.md", kind: "wiki" },
    { from: "Projects/Zephyr.md", to: "Projects/Apollo.md", kind: "wiki" },
    { from: "Projects/Zephyr.md", to: "People/Bob Ortiz.md", kind: "wiki" },
    { from: "Projects/Retrofit Notes.md", to: "Projects/Apollo.md", kind: "wiki" },
    { from: "Projects/Retrofit Notes.md", to: "Projects/Zephyr.md", kind: "wiki" },
    { from: "People/Alice Chen.md", to: "Projects/Apollo.md", kind: "wiki" },
    { from: "People/Alice Chen.md", to: "Projects/Zephyr.md", kind: "wiki" },
    { from: "People/Bob Ortiz.md", to: "Projects/Zephyr.md", kind: "wiki" },
    { from: "People/Bob Ortiz.md", to: "People/Alice Chen.md", kind: "wiki" },
    { from: "Daily/2026-04-11.md", to: "People/Alice Chen.md", kind: "wiki" },
    { from: "Daily/2026-04-11.md", to: "Projects/Apollo.md", kind: "wiki" },
    { from: "Daily/2026-04-11.md", to: "People/Bob Ortiz.md", kind: "wiki" },
    { from: "Daily/2026-11-15.md", to: "Projects/Retrofit Notes.md", kind: "wiki" },
    { from: "Memory/Preferences.md", to: "People/Alice Chen.md", kind: "wiki" },
  ],
};

export const demoHits: SearchHit[] = [
  {
    path: "Projects/Apollo.md",
    heading: "Thermal protection",
    lines: [10, 14],
    dates: ["2026-04-10"],
    score: 0.94,
    channels: ["bm25", "vec", "graph", "facts"],
    snippet: "The thermal protection system uses phenolic-impregnated carbon ablator tiles rated to 1650°C. Re-entry heating analysis is owned by Alice Chen.",
    confidence: "strong",
  },
  {
    path: "Daily/2026-04-11.md",
    heading: "2026-04-11",
    lines: [6, 8],
    dates: ["2026-04-11"],
    score: 0.82,
    channels: ["bm25", "temporal", "graph"],
    snippet: "Sync with Alice Chen: Apollo thermal margin looks tight at MECO+20s.",
    confidence: "moderate",
  },
  {
    path: "People/Alice Chen.md",
    heading: "Preferences",
    lines: [8, 11],
    dates: ["2026-05-02"],
    score: 0.77,
    channels: ["facts", "vec"],
    snippet: "Alice prefers concise written updates and uses Linear for launch work.",
    confidence: "moderate",
  },
];

export const demoRecall: RecallResult = {
  context: `[1] Projects/Apollo.md#Thermal protection (2026-04-10)\nThe thermal protection system uses phenolic-impregnated carbon ablator tiles rated to 1650°C. Re-entry heating analysis is owned by Alice Chen.\n\n[2] Daily/2026-04-11.md#2026-04-11 (2026-04-11)\nSync with Alice Chen: Apollo thermal margin looks tight at MECO+20s.`,
  tokens: 286,
  n: 2,
  hits: demoHits,
};

export const demoFacts: MemoryFact[] = [
  {
    id: 1,
    path: "Daily/2026-11-15.md",
    text: "Alice prefers async design reviews.",
    date: "2026-11-15",
    subject: "Alice Chen",
    predicate: "prefers",
    object: "async design reviews",
    status: "active",
    confidence: 0.92,
    importance: 0.82,
    source: "note",
  },
  {
    id: 2,
    path: "Projects/Apollo.md",
    text: "Alice Chen owns Apollo heat shield analysis.",
    date: "2026-04-10",
    subject: "Alice Chen",
    predicate: "owns",
    object: "Apollo heat shield",
    status: "active",
    confidence: 0.88,
    importance: 0.9,
    source: "note",
  },
  {
    id: 3,
    path: "Projects/Retrofit Notes.md",
    text: "Apollo heat shield retrofit ran 18% over budget.",
    date: "2026-04-11",
    subject: "Apollo",
    predicate: "budget overrun",
    object: "18%",
    status: "superseded",
    confidence: 0.74,
    importance: 0.58,
    source: "note",
  },
  {
    id: 4,
    path: "People/Bob Ortiz.md",
    text: "Bob Ortiz uses Linux workstations for FEA work.",
    date: "2026-05-02",
    subject: "Bob Ortiz",
    predicate: "uses",
    object: "Linux workstations",
    status: "active",
    confidence: 0.71,
    importance: 0.49,
    source: "note",
  },
];

export const demoMemoryStats: MemoryStats = {
  facts: 4,
  activeFacts: 3,
  supersededFacts: 1,
  observations: 9,
  entities: 7,
};

export const demoStats: Stats = {
  files: demoNotes.length,
  chunks: 42,
  embedded: 38,
  links: demoGraph.edges.length,
  tags: 7,
  entities: 7,
  facts: 4,
  lastIndex: new Date().toISOString(),
};

export const demoTimeline: TimelineItem[] = [
  { date: "2026-04-10", path: "Projects/Apollo.md", text: "Alice Chen owns Apollo heat shield analysis.", status: "active" },
  { date: "2026-04-11", path: "Daily/2026-04-11.md", text: "Apollo thermal margin looks tight at MECO+20s.", status: "active" },
  { date: "2026-05-02", path: "Memory/Preferences.md", text: "Alice prefers concise written updates.", status: "active" },
  { date: "2026-11-15", path: "Daily/2026-11-15.md", text: "Alice prefers async design reviews.", status: "active" },
];
