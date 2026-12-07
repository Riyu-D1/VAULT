# Redesign review loop

Each screen was reviewed against the same checklist: native alignment, 4/8pt spacing, quiet type hierarchy, hairlines instead of boxes, monochrome restraint, no glow/gradient/neon decoration, readable contrast, and whether the motion explains state.

## Pass 1 — token replacement

Applied the design tokens, SF-style type scale, hairline separators, native radii, and the sidebar/content/inspector structure. Critique found: blue selection was still too loud, settings/import were full-width rows rather than grouped macOS surfaces, graph colors were still too close to the old neon palette, editor syntax decoration was too busy, and several screens did not reliably follow the requested theme in screenshot review.

## Pass 2 — monochrome correction

Corrected forced/system theming, neutralized source-list and file selection, quieted badges/status colors, replaced the editor highlight palette, added collision-aware graph labels, muted the 2D local graph, grouped settings into inset macOS-style sections, and rechecked dark/light pairs. Critique found: the live graph pulse was too large, low-degree graph nodes could still overlap, the graph inspector occupied space even when empty, and primary buttons were not consistently using the accent because of an invalid CSS custom-property fallback.

## Pass 3 — final polish

Fixed accent resolution, reduced and thinned live read/write pulses, added collision force to the neural layout, made the inspector slide away until a node is selected, wrapped editor lines, added real-window vibrancy gating without compromising browser screenshots, and verified the neural/local graph modes. Final review found the screens calm, aligned, monochrome, and close to Apple Notes/Finder/Freeform structure rather than an AI dashboard.

Before/after composites are in `pairs/`; complete per-pass captures are in `before/`, `pass1/`, `pass2/`, and `pass3/`.
