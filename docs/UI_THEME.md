# LonoUp Capture UI theme

Capture uses the same green-and-charcoal design language as LonoUp Social, Studio, and Device Farm without adding a UI framework or changing screenshot/export behavior.

## Canonical brand colors

| Token | Color | Usage |
| --- | --- | --- |
| Brand dark | `#043C29` | Brand and primary-hover |
| Primary | `#007E42` | Main actions |
| Highlight | `#02AC3E` | Accents and highlights |
| Dark background | `#121212` | Application backdrop |
| Dark header | `#242424` | Top bar |
| Dark card | `#262626` | Cards, settings and dialogs |
| Dark inset | `#3A3A3A` | Canvas and secondary surfaces |
| Dark border | `#525252` | Separators |
| Dark primary text | `#F4F4F5` | Important content |

Light mode uses `#F4F4F5` for the page and white for surfaces, with neutral text/borders. Error states retain their warning colors. The canonical CSS tokens live in `public/capture.css`; add component styles using these variables rather than separate hard-coded palettes.

## Scope and behavior

All four views (Capture, Brands, History, Settings), editor, overlays, action buttons, form controls and dialogs share the same semantic colors. The existing appearance selector keeps its light/dark/system behavior through `data-appearance` on the document root. **Capture theme** is a different setting: it affects the generated screenshot and must not be coupled to the app appearance.

## Manual visual acceptance

1. Open the app and review Capture, Brands, History and Settings in Light, Dark and System modes.
2. Inspect the editor preview, crop sliders, uploaded logos, image export, empty states, form validation, loading and error states.
3. Check navigation highlights, buttons/hover/focus, contrast and modal dialogs.
4. Check responsive widths around 390px, 650px, 820px and desktop. Confirm no horizontal clipping.
5. Confirm appearance changes do not alter screenshot content or saved capture defaults.

Do not claim browser screenshots or end-to-end testing passed unless they were actually run.
