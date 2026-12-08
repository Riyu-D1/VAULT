# Redesign review loop

Each screen was reviewed against the same checklist: native alignment, 4/8pt spacing, quiet type hierarchy, hairlines instead of boxes, monochrome restraint, no glow/gradient/neon decoration, readable contrast, and whether the motion explains state.

## Pass 1 — token replacement

Applied the design tokens, SF-style type scale, hairline separators, native radii, and the sidebar/content/inspector structure. Critique found: blue selection was still too loud, settings/import were full-width rows rather than grouped macOS surfaces, graph colors were still too close to the old neon palette, editor syntax decoration was too busy, and several screens did not reliably follow the requested theme in screenshot review.

## Pass 2 — monochrome correction

Corrected forced/system theming, neutralized source-list and file selection, quieted badges/status colors, replaced the editor highlight palette, added collision-aware graph labels, muted the 2D local graph, grouped settings into inset macOS-style sections, and rechecked dark/light pairs. Critique found: the live graph pulse was too large, low-degree graph nodes could still overlap, the graph inspector occupied space even when empty, and primary buttons were not consistently using the accent because of an invalid CSS custom-property fallback.

## Pass 3 — final polish

Fixed accent resolution, reduced and thinned live read/write pulses, added collision force to the neural layout, made the inspector slide away until a node is selected, wrapped editor lines, added real-window vibrancy gating without compromising browser screenshots, and verified the neural/local graph modes. Final review found the screens calm, aligned, monochrome, and close to Apple Notes/Finder/Freeform structure rather than an AI dashboard.

Before/after composites are in `pairs/`; complete per-pass captures are in `before/`, `pass1/`, `pass2/`, and `pass3/`.

## Pass 4 — live editor and brain review

Replaced the split source/preview editor with a single CodeMirror 6 live-preview surface: headings, links, emphasis, bullets, and code render typographically while inactive, while clicking into a line reveals the underlying Markdown. Frontmatter renders as a compact properties table. The notes screen was compared directly with Apple Notes for line length, title scale, plain background, quiet separators, and the absence of editor chrome.

Seeded a deterministic 300-note fictional research/spaceflight vault with projects, people, dated daily notes, agent traces, and typed memory facts (`npm run seed:sample -- /path/to/vault`). The neural graph was judged against Freeform rather than a network dashboard: no labels at resting zoom, muted community colours, bilateral organic lobes, thin curved links, soft depth fog, slow idle drift, and enough empty space around the object. Labels appear only for hover/selection or close zoom. The 2D local graph remains the focused neighborhood view.

Removed explanatory feature copy, WebGL/developer terminology, marketing-style welcome cards, browser-preview notices, dashboard badges, and dashboard-like timeline cards. The timeline is now a quiet chronological list; filters use native-style segmented controls; the memory-time control is a thin scrubber. Import, settings, inspector, command palette, and first run were recaptured in light and dark. Final critique: the remaining dense surfaces are functional evidence/table surfaces rather than decorative dashboard cards; spacing, alignment, contrast, type hierarchy, and monochrome restraint hold up in both themes.

Pass 4 captures are in `pass4/`; intermediate critique passes are in `pass4a/` and `pass4b/`; `pass4-contact.jpg` is the light/dark contact sheet used for the final review.
