import type { GraphData, MemoryFact, MemoryStats, RecallResult, SearchHit, Stats, TimelineItem } from "./types";

function seeded(seed: number) {
  let x = seed || 1;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

const rnd = seeded(4217);

function slug(text: string) {
  return text.replace(/[^A-Za-z0-9 -]/g, "").replace(/\s+/g, " ").trim();
}

function iso(monthOffset: number, day = 10) {
  const d = new Date(Date.UTC(2024, 8 + monthOffset, day));
  return d.toISOString().slice(0, 10);
}

const people = [
  "Alice Chen", "Bob Ortiz", "Maya Kapoor", "Jonas Meyer", "Priya Nair", "Elena Brooks", "Sam Whitaker", "Nora Haddad",
  "Theo Lindgren", "Iris Raman", "Miles Okafor", "June Park", "Owen Silva", "Leah Morgan", "Victor Hale", "Amara Iqbal",
  "Noor Haddad", "Felix Grant", "Sofia Marino", "Kai Tanaka", "Ruth Ellis", "Omar Haddad", "Mina Sato", "Ada Winter",
  "Lucas Meyer", "Tara Singh", "Ellis Young", "Zoe Hart", "Ravi Menon", "Clara Vogel",
];

const projectTopics = [
  "Apollo", "Zephyr", "Retrofit Notes", "Heat Shield Margin", "Docking Ring", "Guidance Kernel", "Abort Motor", "Radiator Loop",
  "Flight Software", "Ground Segment", "Crew Interface", "Cryo Valve", "Launch Window", "Ascent Profile", "Recovery Ops", "Vibration Tests",
  "Propellant Feed", "Avionics Redundancy", "Tile Adhesive", "Telemetry Pipeline", "Crew Procedures", "Ballistic Coefficient", "Landing Site",
  "Mission Clock", "Power Budget", "Thermal Vac", "Wiring Harness", "Fault Trees", "Range Safety", "Mission Rules", "Pressure Vessel",
  "Parachute Rigging", "Structural Loads", "Orbit Insertion", "Reentry Corridor", "Life Support", "Data Recorder", "Flight Readiness",
  "Integration Bay", "Static Fire", "Booster Separation", "Capsule Mockup", "Mission Debrief", "Change Control", "Test Readiness",
  "Thermal Model", "Navigation Filter", "Supplier Review", "Harness Rework", "Mission Timeline", "Launch Checklist", "Crew Training",
];

const researchTopics = [
  "Memory Consolidation", "Episodic Compression", "Vector Drift", "Temporal Forgetting", "Entity Resolution", "Retrieval Explainability",
  "Associative Recall", "Context Windows", "Salience Scoring", "Fact Supersession", "Obsidian Link Graphs", "Hybrid Retrieval",
  "Sparse Retrieval", "Dense Retrieval", "Cross Encoder Reranking", "Memory Provenance", "Semantic Drift", "Confidence Calibration",
  "Memory Decay", "Agent Reflection", "Working Memory", "Longitudinal Facts", "Event Segmentation", "Narrative Memory",
  "Schema Extraction", "Contradiction Detection", "Graph Communities", "Embedding Freshness", "Temporal Knowledge Graphs", "Evidence Chains",
  "Attention Residue", "Pattern Completion", "Forgetting Curves", "Preference Modeling", "Tool Use Memory", "Dialogue State",
  "Autobiographical Memory", "Counterfactual Recall", "Memory Auditing", "Source Grounding", "Retrieval Feedback", "Latency Budgets",
  "Local Embeddings", "Incremental Indexing", "Entity Aliases", "Recall Contamination", "Fact Merging", "Memory Write Policies",
  "Cognitive Load", "Spaced Retrieval", "Hierarchical Memory", "Epistemic Confidence", "Trace Strength", "Neural Clustering",
];

const agentTopics = [
  "Hermes Session Notes", "Memory Write Policy", "Retrieval Postmortem", "Preference Sync", "Agent Checkpoint", "Recall Audit",
  "Tool Trace Summary", "Reflection Cycle", "Contradiction Review", "Context Budget", "Memory Promotion", "Fact Confidence Review",
  "Timeline Stitching", "Entity Merge Proposal", "Daily Compression", "User Model Draft", "Knowledge Decay Scan", "Recall Failure",
  "Memory Curation", "Evidence Weighting", "Write Gate Decision", "Agent Provenance", "Session Boundary", "Temporal Link Repair",
  "Embedding Refresh", "Salience Rebalance", "Memory Diff", "Recall Explanation", "Import Triage", "Graph Orphan Review",
  "Preference Conflict", "Open Loops", "Memory Snapshot", "Index Health", "Fact Ledger Review", "Agent Journal", "Recall Warmup",
  "Episodic Cluster", "Retrieval Channel Vote", "Memory Hygiene", "Grounding Check", "Long Horizon Plan", "User Preference Delta",
  "Hermes Memory Bridge", "Agent Read Trace", "Agent Write Trace", "Memory Reconsolidation", "Trusted Facts",
];

const factPredicates = ["prefers", "owns", "uses", "blocked on", "reviewed", "approved", "tracks", "requires", "delegated", "remembered"];
const factObjects = [
  "async design reviews", "thermal margin analysis", "Linux FEA workstations", "weekly launch notes", "the docking-ring redesign",
  "offline embeddings", "explicit memory provenance", "small context windows", "supplier risk", "the reentry corridor",
  "deterministic imports", "quiet review notes", "typed evidence extraction", "the January launch window", "flight-readiness evidence",
];

const allPaths: string[] = [];
const contents: Record<string, string> = {};
const edges: { from: string; to: string; kind: string }[] = [];
const edgeKeys = new Set<string>();
function addNote(path: string, content: string) {
  if (!allPaths.includes(path)) allPaths.push(path);
  contents[path] = content;
}
function stem(path: string) { return path.replace(/\.md$/, ""); }
function addEdge(from: string, to: string, kind = "wiki") {
  if (from === to) return;
  const key = `${from}->${to}`;
  if (edgeKeys.has(key)) return;
  edgeKeys.add(key);
  edges.push({ from, to, kind });
}
function titleOf(path: string) { return path.split("/").pop()!.replace(/\.md$/, ""); }

function noteContent(path: string, tags: string[], date: string, links: string[], lines: string[]) {
  const title = titleOf(path);
  const linked = links.map((p) => `[[${stem(p)}]]`).join(" and ");
  return `---
tags: [${tags.join(", ")}]
date: ${date}
---

# ${title}

${lines[0]}

## Notes

${lines.slice(1).map((line, i) => `- ${line}${i === 0 && linked ? ` — see ${linked}` : ""}`).join("\n")}

## Open question

What decision or evidence should be captured next?
`;
}

// Canonical narrative notes used by tests, demos, and screenshots.
addNote("Projects/Apollo.md", `---
tags: [project, space]
date: 2026-04-10
owner: Alice Chen
---

# Apollo

Launch vehicle program for the [[Projects/Zephyr]] crewed capsule.

## Thermal protection

The thermal protection system uses phenolic-impregnated carbon ablator tiles rated to 1650°C. Re-entry heating analysis is owned by [[People/Alice Chen]].

## Budget

See [[Projects/Retrofit Notes]] for cost overruns on the heat shield retrofit.

## Open question

Can the tile adhesive supplier qualify the low-temperature variant before the March static fire?
`);
addNote("Projects/Zephyr.md", `---
tags: [project, space]
date: 2026-04-11
---

# Zephyr

Crewed capsule riding on [[Projects/Apollo]]. Docking ring redesigned after the March vibration tests; [[People/Bob Ortiz]] signed off on the new latch geometry.

## Interface

The radiator loop shares a pump controller with [[Projects/Thermal Model]] and depends on [[Research/Temporal Knowledge Graphs]] for anomaly reconstruction.
`);
addNote("Projects/Retrofit Notes.md", `# Retrofit Notes

Heat shield retrofit for [[Projects/Apollo]] ran 18% over budget. Root cause: late swap of tile adhesive vendor. Mitigation tracked with [[Projects/Zephyr]].
`);
addNote("People/Alice Chen.md", `---
tags: [person]
---

# Alice Chen

Thermal engineer. Owns [[Projects/Apollo]] heat shield and [[Projects/Zephyr]] radiators. Prefers async design reviews; office hours Thursday.

## Preferences

Alice prefers concise written updates and uses Linear for launch work.
`);
addNote("People/Bob Ortiz.md", `---
tags: [person]
---

# Bob Ortiz

Structures lead. Reviewed [[Projects/Zephyr]] docking ring redesign; mentor to [[People/Alice Chen]] since the 2024 intern cohort.
`);

const projectPaths = ["Projects/Apollo.md", "Projects/Zephyr.md", "Projects/Retrofit Notes.md"];
for (const topic of projectTopics.slice(3)) {
  const path = `Projects/${slug(topic)}.md`;
  const links = [projectPaths[Math.floor(rnd() * projectPaths.length)] ?? "Projects/Apollo.md"];
  const date = iso(Math.floor(rnd() * 24), 4 + Math.floor(rnd() * 22));
  const reviewer = rnd() < 0.4 ? "Alice Chen" : people[Math.floor(rnd() * people.length)];
  addNote(path, noteContent(path, ["project", "spaceflight"], date, links, [
    `Working note for the ${topic.toLowerCase()} workstream.`,
    `Decision quality depends on evidence staying attached to [[Projects/Apollo]] rather than chat history.`,
    `${reviewer} should review the next change before it becomes a durable fact.`,
    "Keep implementation details reversible until the test record is complete.",
  ]));
  projectPaths.push(path);
}

const researchPaths: string[] = [];
for (const topic of researchTopics) {
  const path = `Research/${slug(topic)}.md`;
  const links = projectPaths.filter(() => rnd() < 0.18).slice(0, 2);
  const date = iso(Math.floor(rnd() * 24), 3 + Math.floor(rnd() * 22));
  addNote(path, noteContent(path, ["research", "memory"], date, links, [
    `Research note on ${topic.toLowerCase()} for long-lived personal knowledge systems.`,
    "The useful unit is not a bare embedding hit but an evidence-bearing memory trace.",
    "Preserve source excerpts, dates, and contradiction state so later recall can explain itself.",
    "Evaluate whether the idea improves recall precision without hiding uncertainty.",
  ]));
  researchPaths.push(path);
}

const peoplePaths = ["People/Alice Chen.md", "People/Bob Ortiz.md"];
for (const person of people.slice(2)) {
  const path = `People/${slug(person)}.md`;
  const proj = projectPaths[Math.floor(rnd() * projectPaths.length)];
  const date = iso(Math.floor(rnd() * 20), 5 + Math.floor(rnd() * 20));
  addNote(path, noteContent(path, ["person"], date, [proj], [
    `${person} collaborates across flight systems, design review, and mission operations.`,
    `Most interactions concern ${titleOf(proj).toLowerCase()} and adjacent technical review work.`,
    "Communication preferences, ownership, and open loops are recorded so follow-ups do not depend on chat history.",
    "Treat inferred preferences as provisional until confirmed by a dated source.",
  ]));
  peoplePaths.push(path);
}

// Dense community structure: ring and short-range links within each lobe.
function connectCluster(paths: string[], degree = 3) {
  for (let i = 0; i < paths.length; i++) {
    for (let d = 1; d <= degree; d++) addEdge(paths[i], paths[(i + d) % paths.length]);
    if (rnd() < 0.35 && i + 7 < paths.length) addEdge(paths[i], paths[i + 7]);
  }
}
connectCluster(projectPaths, 3);
connectCluster(researchPaths, 3);
connectCluster(peoplePaths, 2);
for (const [a, b] of [
  ["Projects/Apollo.md", "Projects/Zephyr.md"],
  ["Projects/Apollo.md", "People/Alice Chen.md"],
  ["Projects/Apollo.md", "Projects/Retrofit Notes.md"],
  ["Projects/Zephyr.md", "People/Bob Ortiz.md"],
  ["People/Alice Chen.md", "Projects/Zephyr.md"],
]) addEdge(a, b);
for (const p of researchPaths) {
  if (rnd() < 0.28) addEdge(p, projectPaths[Math.floor(rnd() * projectPaths.length)], "semantic");
}

addNote("Daily/2026-04-11.md", `---
date: 2026-04-11
---

# 2026-04-11

- Sync with [[People/Alice Chen]]: [[Projects/Apollo]] thermal margin looks tight at MECO+20s.
- [[People/Bob Ortiz]] to re-run the [[Projects/Zephyr]] latch FEA tonight.
`);
addNote("Daily/2026-11-15.md", `---
date: 2026-11-15
---

# 2026-11-15

- [[Projects/Retrofit Notes]] closed out: adhesive vendor change documented.
- Remember: Alice prefers async design reviews.
`);
addEdge("Daily/2026-04-11.md", "People/Alice Chen.md");
addEdge("Daily/2026-04-11.md", "Projects/Apollo.md");
addEdge("Daily/2026-04-11.md", "People/Bob Ortiz.md");
addEdge("Daily/2026-11-15.md", "Projects/Retrofit Notes.md");
addEdge("Daily/2026-11-15.md", "People/Alice Chen.md");

const dailyPaths: string[] = ["Daily/2026-04-11.md", "Daily/2026-11-15.md"];
for (let i = 0; i < 70; i++) {
  const date = new Date(Date.UTC(2024, 8, 3 + i * 4)).toISOString().slice(0, 10);
  const path = `Daily/${date}.md`;
  const p = projectPaths[Math.floor(rnd() * projectPaths.length)];
  const r = researchPaths[Math.floor(rnd() * researchPaths.length)];
  const person = peoplePaths[Math.floor(rnd() * peoplePaths.length)];
  addNote(path, `---
date: ${date}
tags: [daily]
---

# ${date}

- Reviewed ${`[[${stem(p)}]]`} with attention on risk, ownership, and the next written update.
- Agent reflection connected ${`[[${stem(r)}]]`} to ${`[[${stem(person)}]]`}.
- Remember only evidence-backed preferences; leave speculation in the journal layer.

## Evening compression

The durable memory candidate is a small factual update, not a summary of the whole day.
`);
  dailyPaths.push(path);
  addEdge(path, p);
  addEdge(path, r);
  addEdge(path, person);
}
connectCluster(dailyPaths, 2);

const agentPaths: string[] = [];
for (const [i, topic] of agentTopics.entries()) {
  const path = `Memory/Agent/${slug(topic)}.md`;
  const person = peoplePaths[Math.floor(rnd() * peoplePaths.length)];
  const project = projectPaths[Math.floor(rnd() * projectPaths.length)];
  const research = researchPaths[Math.floor(rnd() * researchPaths.length)];
  const date = iso(Math.floor(rnd() * 22), 4 + Math.floor(rnd() * 22));
  addNote(path, `---
tags: [agent-memory, trace]
date: ${date}
source: hermes-agent
---

# ${topic}

Agent-generated memory trace ${i + 1}. Hermes read ${`[[${stem(project)}]]`}, compared it with ${`[[${stem(research)}]]`}, and wrote a conservative evidence-linked note.

## Retrieval trace

- read: ${stem(project)}
- read: ${stem(research)}
- wrote: candidate preference for ${`[[${stem(person)}]]`}
- confidence: ${(0.56 + rnd() * 0.36).toFixed(2)}

## Memory decision

Promote only the smallest reproducible fact. Keep broader interpretation in this trace until another independent source confirms it.
`);
  agentPaths.push(path);
  addEdge(path, project, "semantic");
  addEdge(path, research, "semantic");
  addEdge(path, person);
}
connectCluster(agentPaths, 2);

const factNotePaths: string[] = [];
for (let i = 0; i < 30; i++) {
  const person = peoplePaths[i % peoplePaths.length];
  const project = projectPaths[(i * 3) % projectPaths.length];
  const predicate = factPredicates[i % factPredicates.length];
  const object = factObjects[i % factObjects.length];
  const kinds: Record<string, string> = { prefers: "Preference", owns: "Ownership", uses: "Workflow", "blocked on": "Blocker", reviewed: "Review", approved: "Decision", tracks: "Tracking", requires: "Requirement", delegated: "Delegation", remembered: "Memory" };
  const path = `Memory/Facts/${kinds[predicate] ?? "Fact"} - ${slug(titleOf(person))} ${String(i + 1).padStart(2, "0")}.md`;
  const date = iso(Math.floor(rnd() * 22), 4 + Math.floor(rnd() * 22));
  addNote(path, `---
tags: [fact, memory]
date: ${date}
---

# ${kinds[predicate] ?? "Fact"} — ${titleOf(person)}

${titleOf(person)} ${predicate.replace(/_/g, " ")} ${object}.

Evidence: ${`[[${stem(project)}]]`} and the corresponding daily compression. Confidence is provisional until the next human review.
`);
  factNotePaths.push(path);
  addEdge(path, person);
  addEdge(path, project);
}
connectCluster(factNotePaths, 1);

for (let i = 0; i < 14; i++) {
  const path = `Inbox/Open Loop ${i + 1}.md`;
  const p = projectPaths[(i * 11) % projectPaths.length];
  addNote(path, noteContent(path, ["inbox"], iso(20 + (i % 5), 8 + i), [p], [
    "Unprocessed capture held outside durable memory.",
    "Decide whether this becomes a project note, a preference fact, or disposable context.",
    "No agent promotion until a human resolves the open loop.",
    "Keep the capture small and link the evidence.",
  ]));
  addEdge(path, p);
}

export const demoNotes = allPaths.slice().sort();
export const demoContents = contents;

export const demoGraph: GraphData = {
  nodes: demoNotes.map((id, i) => {
    const folder = id.split("/")[0];
    const tag = folder === "People" ? "person" : folder === "Daily" ? "daily" : id.includes("Agent") ? "agent" : folder === "Memory" ? "memory" : folder.toLowerCase();
    return {
      id,
      title: titleOf(id),
      tags: [tag],
      dates: [iso(Math.floor(i / 13) % 24, 3 + (i % 24))],
      created: iso(Math.floor(i / 17) % 24, 3 + (i % 22)),
      modified: iso(Math.floor(i / 11) % 24, 4 + (i % 22)),
    };
  }),
  edges,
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

const baseFacts: MemoryFact[] = [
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

const generatedFacts: MemoryFact[] = factNotePaths.map((path, i) => {
  const person = titleOf(peoplePaths[i % peoplePaths.length]);
  const predicate = factPredicates[i % factPredicates.length];
  const object = factObjects[i % factObjects.length];
  const date = iso(1 + (i % 24), 2 + (i % 24));
  return {
    id: 10 + i,
    path,
    text: `${person} ${predicate.replace(/_/g, " ")} ${object}.`,
    date,
    subject: person,
    predicate,
    object,
    status: i % 9 === 4 ? "superseded" : "active",
    confidence: 0.58 + ((i * 17) % 35) / 100,
    importance: 0.42 + ((i * 13) % 47) / 100,
    source: i % 3 === 0 ? "agent" : "note",
  };
});

export const demoFacts: MemoryFact[] = [...baseFacts, ...generatedFacts];

export const demoMemoryStats: MemoryStats = {
  facts: demoFacts.length,
  activeFacts: demoFacts.filter((f) => f.status === "active").length,
  supersededFacts: demoFacts.filter((f) => f.status !== "active").length,
  observations: agentPaths.length * 3,
  entities: people.length + projectTopics.length + researchTopics.length,
};

export const demoStats: Stats = {
  files: demoNotes.length,
  chunks: demoNotes.length * 9,
  embedded: Math.floor(demoNotes.length * 8.7),
  links: demoGraph.edges.length,
  tags: 18,
  entities: demoMemoryStats.entities,
  facts: demoFacts.length,
  lastIndex: new Date().toISOString(),
};

export const demoTimeline: TimelineItem[] = demoFacts.map((f) => ({
  date: f.date,
  path: f.path,
  text: f.text,
  status: f.status,
}));
