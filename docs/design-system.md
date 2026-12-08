# VAULT Desktop design system

VAULT Desktop is designed as a first-party macOS utility, not an AI dashboard. The references are Apple Notes, Finder, Freeform, Xcode's inspector, Things 3, Craft, Raycast, and Linear's restraint. The interface should feel calm, precise, spacious, and almost invisible.

## Principles

1. **Content first.** Memory text and evidence own the window. Chrome is thin, neutral, and structurally aligned.
2. **No decorative technology aesthetics.** No neon, purple branding, glows, gradients, oversized hero panels, dashboard cards, or animated ornamentation.
3. **Native hierarchy.** A source-list sidebar, a unified toolbar, content, and a right inspector. Controls are compact and spatially consistent.
4. **System integration.** SF system font stack, system accent color, light/dark following macOS, hidden titlebar with inset traffic lights, vibrancy, Mac shortcuts, and context-menu behavior.
5. **Quiet motion.** Short spring-like transitions (150–250ms) only where they explain state. Respect Reduce Motion. Never animate decorative ambience.
6. **Performance.** Large canvases use GPU rendering, level-of-detail, and batched updates. The target is 60fps on a 2018 Intel MacBook Pro.

## Typography

Use the system font stack: `-apple-system`, `SF Pro Text`, `SF Pro Display`. Code and paths use `SF Mono` through `ui-monospace`.

| Role | Size | Weight | Usage |
|---|---:|---:|---|
| Large title | 26 | 700 | First-run only |
| Title 1 | 22 | 700 | Note title |
| Title 2 | 17 | 600 | Major content heading |
| Title 3 | 15 | 600 | Inspector/group title |
| Headline | 13 | 600 | Emphasized row text |
| Body | 13 | 400 | Standard UI text |
| Callout | 12 | 400 | Secondary row/detail text |
| Footnote | 11 | 400 | Metadata |
| Caption | 10 | 500 | Dense auxiliary labels |

No uppercase eyebrow labels. Metadata is sentence case and uses secondary label color.

## Spacing and shape

The layout uses a 4pt base grid: 4, 8, 12, 16, 20, 24, 32, 40. Toolbars are 52px. Status rows are 24px. Corner radii are 6px for controls, 10px for small groups, and 14px only for sheets/floating panels.

Separators are hairlines (`0.5px` visual weight) using translucent system separator colors. Borders are not decorative boxes; they define structural split views.

## Color and material

One restrained accent is used for selection, primary actions, focus rings, and live state. The token resolves to the user's macOS `AccentColor` where available, falling back to system blue.

Neutral labels:

- primary label: content and titles;
- secondary label: metadata, inactive icons, descriptions;
- tertiary label: placeholders and disabled content;
- quaternary label: separators and dormant controls.

Backgrounds use window/content/sidebar materials rather than opaque cards. Floating surfaces (menus, command palette, inspector popovers) may use a subtle shadow. Static panels do not glow and do not use heavy borders.

Graph colors are muted semantic type colors. Selection is blue; the rest of the graph recedes in neutral grey.

## Controls

- Buttons are macOS-like recessed or bordered controls, not gradient pills.
- Primary buttons use a flat accent fill and white label.
- Segmented controls are used for mode toggles.
- Checkboxes, sliders, and inputs use native accent color and compact control heights.
- Icons are thin, consistent line icons at 1.5px stroke, visually close to SF Symbols. Icons support meaning; they are not decoration.

## Layout idioms

### Main window

`sidebar → content → optional inspector`

- Sidebar is translucent/vibrant and uses source-list rows.
- A unified toolbar sits above content and contains the current title, primary action, search, and view controls.
- Inspector is a narrow right split pane like Xcode/Notes, not a floating dashboard card.
- Status feedback is small and peripheral.

### Graph

The neural graph borrows Freeform's calm spatial canvas:

- auto-centred on load;
- small neutral dots with readable labels;
- muted type colors only;
- links are thin curved synapses;
- selected nodes and neighbors stay legible while everything else fades;
- inspector slides in from the right;
- 3D uses restrained depth fog and orbit/zoom only — no cinematic camera motion;
- live read/write pulses are subtle and local.

## Accessibility

- Respect `prefers-reduced-motion` and `prefers-reduced-transparency`.
- Keyboard focus uses a restrained accent ring.
- Text contrast targets WCAG AA.
- Graph labels must remain readable at practical zoom levels; use LOD rather than shrinking indefinitely.
- All primary actions have keyboard shortcuts and visible labels in menus/palette.

## Component sources and styling policy

The implementation uses accessible primitives (Radix/react-aria-style behavior, `cmdk`) but owns all CSS. Library default themes are never shipped. Research references reviewed for this pass included `kyleledbetter/macbetter`, `tauri-apps/window-vibrancy`, `bewindow`, `tucu-ui`, `macos-ui`, Raycast/Linear visual patterns, and Apple's HIG. The implementation borrows structural and accessibility ideas, not visual skins.
