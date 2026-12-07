# VAULT Desktop design research

Date: 2026-12-07. Scope: a premium local-first Mac memory app, not a web notes clone.
The research inputs were GitHub/NPM packages, open-source knowledge apps, and the
product UX patterns of Obsidian, Reflect, Tana, Capacities, and Heptabase.

## Executive picks

| Layer | Pick | Why |
| --- | --- | --- |
| Component architecture | **shadcn/ui pattern, locally owned components** | Components are copied into the repo, accessible, composable, and can be restyled instead of looking like a stock UI kit. We use the architecture and Radix primitives, not unmodified default visuals. |
| Visual/motion language | **Magic UI + Aceternity ideas, restrained** | Borrow ambient gradients, glass panels, subtle border glows, card elevation, and micro-interactions. Avoid landing-page theatrics inside a productivity tool. |
| Motion | **Motion (`motion`, MIT, ~36k stars)** | Modern spring-based animation library, works outside React when needed, small enough for a desktop app. Used for panel transitions, command palette, focus states, and view switching. |
| Command palette | **cmdk (MIT, ~13k stars)** | Fast, composable command-menu primitive with excellent keyboard behavior. VAULT adds its own ranking, memory results, actions, and visual skin. |
| Graph | **`@cosmos.gl/graph` (MIT) with a custom React adapter** | GPU layout + rendering in WebGL/WebGPU-style architecture; designed for hundreds of thousands of nodes. The higher-level Cosmograph React wrapper is CC-BY-NC, so it is rejected. Sigma.js is excellent for static WebGL rendering but lacks built-in large-scale force layout/clustering; react-force-graph is convenient but not as strong for very large layouts. |
| Editor | **CodeMirror 6, heavily styled, with rendered reading/preview surface** | Canonical storage is Markdown. Tiptap is headless and powerful but rich-text/schema-first; BlockNote is polished but introduces a block document model and MPL licensing/abstraction cost. Neither round-trips Obsidian Markdown as safely as a source editor. VAULT borrows their polish (floating formatting, slash/menu affordances, focus typography) without losing file fidelity. |
| Icons | **lucide-react** | Consistent, lightweight, open-source icon set. |
| Primitives | **Radix primitives** | Accessibility for dialogs, tooltips, sliders, popovers, switches, and menus while keeping visual design custom. |

## Package evidence

Approximate GitHub signals found during research:

- `shadcn-ui/ui`: ~130k stars, MIT; composable component ownership model.
- `magicuidesign/magicui`: ~24k stars, MIT; animated copy/paste components built with React/Tailwind/Motion.
- `dip/cmdk`: ~13k stars, MIT; fast unstyled command menu.
- `motiondivision/motion`: ~36k stars, MIT.
- `cosmosgl/graph`: ~1.3k stars, MIT; GPU force layout/rendering.
- `jacomyal/sigma.js`: ~12k stars, MIT; WebGL graph renderer.
- `graphology/graphology`: ~1.8k stars, MIT; robust graph data model.
- `ueberdosis/tiptap`: ~39k stars, MIT; headless ProseMirror editor framework.
- `TypeCellOS/BlockNote`: ~10k stars; polished Notion-style editor, core mostly MPL-2.0.
- `logseq/logseq`: ~45k stars, AGPL; strong outliner workflows but a different document model.
- `toeverything/AFFiNE`: ~82k stars; excellent modern product surface, but a much larger team/codebase and not directly reusable as a desktop shell.
- `AppFlowy-IO/AppFlowy`: ~80k stars, AGPL; strong visual/product polish, document/database oriented.
- `laurent22/joplin`: ~57k stars; proven local-first sync/import lessons, visually utilitarian.
- `siyuan-note/siyuan`: ~47k stars, AGPL; powerful block/reference model.
- `usememos/memos`: ~65k stars, MIT; timeline-first capture is a useful memory precedent.

License consequences: Cosmos.gl, cmdk, Motion, shadcn/ui-pattern code, Radix, and
CodeMirror are compatible with a zero-cost MIT desktop app. Cosmograph React is
non-commercial-licensed, so it is deliberately not used. AFFiNE/Logseq/AppFlowy are
used as UX references only, not copied.

## Product UX lessons

### Obsidian

What to keep:

- Local Markdown files are the object of trust.
- Backlinks are the organizing primitive that needs no setup.
- Command palette and quick switcher are essential.
- Local graph is useful; global graph becomes decorative past a few hundred notes.

What to improve:

- The stock information architecture is plugin-like: panes, settings, and visual
  chrome expose implementation details rather than user intent.
- Graph exploration lacks first-class time, evidence, and memory explanations.
- Theme/plugin variability makes the product feel inconsistent.

VAULT response: one curated shell with editor, graph, timeline, memory inspector,
and import in a single navigational model. Graph defaults to meaningful local/focused
views; the global graph is a landscape with filtering rather than a hairball.

### Reflect

What to keep:

- Low-friction capture, daily notes, fast startup, and a calm visual hierarchy.
- Search should feel instantaneous and intimate, not like a database query screen.

VAULT response: capture bar + daily memory entry are always one keystroke away;
motion is quick (120–220ms) and never blocks typing.

### Tana

What to keep:

- Structured memory matters: typed entities, fields, and live queries are powerful.
- Context should be inspectable, not magic.

VAULT response: facts and entities are first-class in the Memory Inspector. Every
recall exposes why it was retrieved (lexical/vector/graph/fact/temporal channels)
and what evidence backs it.

### Capacities

What to keep:

- Object types match human memory better than folders.
- Daily capture plus typed objects gives a soft structure without upfront taxonomy.

VAULT response: notes are Markdown, but entity/fact extraction is surfaced as
People/Projects/Places/Topics style filters and timeline grouping.

### Heptabase

What to keep:

- Spatial reasoning helps synthesis. Cards side by side are better than a single
  linear document when investigating.

VAULT response: focus mode turns graph selection into a contextual workspace with
the note, backlinks, and evidence visible together. A full whiteboard is out of
scope for v1.

## Visual direction

Principles:

1. **Quietly cinematic** — deep neutral surfaces, controlled violet/cyan memory
   accents, high text contrast, no neon overload.
2. **Desktop-native density** — compact sidebar and inspector, generous editor
   measure (about 70–76 characters), real keyboard shortcuts.
3. **Soft depth** — 1px translucent borders, subtle noise/gradient backdrop,
   layered panels, and shadow only where elevation is meaningful.
4. **Motion as orientation** — panels slide/fade because the user changed context;
   selected graph nodes pulse gently; no gratuitous parallax.
5. **Theme parity** — dark and light are both designed, not inverted afterthoughts.

Tokens:

- Dark background: `#080A10` / panel `#0E111A` / elevated `#151926`.
- Light background: `#F7F5F0` / panel `#FFFFFF` / elevated `#FDFCF9`.
- Accent: electric violet `#8B5CF6` + memory cyan `#22D3EE`; success `#34D399`;
  warning `#FBBF24`; danger `#FB7185`.
- Typography: system UI for controls (`-apple-system`, Inter-compatible metrics),
  monospace for paths/evidence (`SF Mono`, `ui-monospace`). Display/editor font can
  later be user-selectable; v1 remains zero-download/offline.
- Radius: 10–16px; graph overlay controls use pill radii.

## Interaction architecture

- `⌘K`: hybrid memory search and commands in one palette. Results show path,
  heading, date, matched channels, and a short evidence snippet.
- `⌘P` / palette command: quick note switcher.
- `⌘1..5`: Notes, Graph, Timeline, Import, Inspector.
- Search-to-zoom: selecting a graph search result focuses and zooms the camera.
- Focus mode: `F` or selection action collapses the graph to N-hop neighborhood and
  opens contextual evidence.
- Time slider: filters nodes/edges by note/fact dates and replays memory growth.
- Memory inspector: every recall/search hit can be opened to inspect channel votes,
  citations, entities, fact status, and source lines.

## Non-goals for v1

- No cloud accounts, telemetry, paid sync, or remote AI requirement.
- No plugin API in the desktop shell yet.
- No full Heptabase-style whiteboard.
- No iOS target yet, though the React/Tauri architecture keeps that path open.
