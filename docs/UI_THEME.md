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

## Image editor

Open the pencil beside **Preview** to access **Crop & Size**, **Background**, **Frame**, **Logo**, and **Export**. Each tab shows one group and keeps edits made in the other groups. On desktop the preview stays beside the scrolling inspector. On narrow screens the controls appear below the preview with larger touch targets. The active panel keeps **Save edits** within reach and enables it when the composition changes.

Use the arrow keys, Home, or End to change tabs. The color swatches open a shared picker with brand colors, a HEX field, and the native color control. Escape closes the picker and returns focus to the swatch. The preview shows render progress and errors in place.

## Manual visual acceptance

1. Open the app and review Capture, Brands, History and Settings in Light, Dark and System modes.
2. Inspect the editor preview, crop sliders, uploaded logos, image export, empty states, form validation, loading and error states.
3. Check navigation highlights, buttons/hover/focus, contrast and modal dialogs.
4. Check the editor at 320px, 390px, 768px, and desktop widths. Open a color swatch and check that the picker stays inside the viewport and the selected color updates the preview.
5. Confirm appearance changes do not alter screenshot content or saved capture defaults.

Do not claim browser screenshots or end-to-end testing passed unless they were actually run.
