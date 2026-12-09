# Background Composer

Open a capture, use the pencil beside **Preview**, then open **Background**. Choose Social Dark, LonoUp Green, Clean White, Blurred README, or Story Vertical to start. Turn on **Use canvas and background** to configure a composition from scratch. The controls update the existing preview. **Save image preset** stores the composition together with the crop and watermark. Select that preset in **Batch** to apply it to every item and ZIP output.

The original image and capture process remain separate from the composition. The renderer draws the output canvas, background, optional card and its shadow, foreground screenshot, then the logo. The original crop ratio controls which screenshot pixels are retained. The canvas ratio controls the finished image dimensions. The default Contain fit preserves screenshot proportions and avoids foreground enlargement. Cover and Stretch fill the available card area.

## REST edit shape

The existing capture edit, preview, export and preset endpoints accept these optional objects. Without any of the three objects, the legacy renderer is used. An export with `fromSaved: true` or a `presetId` merges the supplied properties into the resolved editor. Set an object to `null` to clear it. Preview and PNG export have identical bytes for the same edit. Composed JPEG previews and exports use a white matte. PNG and WebP preserve transparent areas.

| Property | Values |
| --- | --- |
| `canvas.ratio` | `original`, `1:1`, `4:3`, `4:5`, `16:9`, `9:16` |
| `canvas.padding` | 0–0.35 of the shorter canvas edge |
| `background.type` | `transparent`, `solid`, `gradient`, `blurred_capture`, `image` |
| `background.color`, `background.gradient.from`, `background.gradient.to` | Six-digit hex colors |
| `background.gradient.angle` | 0–360 degrees, clockwise from upward |
| `background.imageAssetId` | UUID of a saved background, required in image mode |
| `background.fit` | `cover`, `contain`, `fill` for an uploaded image |
| `background.blur` | 0–80, where 0 disables blur |
| `background.opacity` | 0–1 |
| `background.brightness` | 0.25–2 |
| `background.scale`, `background.x`, `background.y` | Scale 0.5–2 and normalized position 0–1. Blurred Capture scales at least to cover the canvas. |
| `card.enabled`, `card.color` | Boolean and six-digit hex color |
| `card.radius`, `card.shadow` | Corner radius 0–0.35 of the shorter card edge and shadow strength 0–1 |
| `card.border` | `width` 0–32 px and a six-digit hex `color` |
| `card.padding` | 0–0.25 of the shorter canvas edge |
| `card.fit` | `contain`, `cover`, `fill` |
| `card.align` | `center`, `top`, `bottom`, `left`, `right` and the four corner positions |
| `card.offsetX`, `card.offsetY`, `card.scale` | Offsets −0.5 to 0.5 of the shorter canvas edge, and scale 0.2–1 |

Canvas padding sets the card's initial fit and alignment. Offsets can move the card into that padding, up to the canvas edge. The composition is capped at 1,920 px on its longest side. Long screenshots are sized without creating an oversized intermediate. When the background is translucent, the resulting transparency is retained behind the card.

## Local background library

- `GET /api/v1/backgrounds` lists saved image IDs, names, dimensions, and byte sizes.
- `POST /api/v1/backgrounds` accepts multipart fields `name` and `image` and returns the new asset record.
- `GET /api/v1/backgrounds/:id` returns the normalized WebP image.
- `DELETE /api/v1/backgrounds/:id` deletes an unused image. An image referenced by a capture, preset or saved default returns `409 background_in_use`.

Uploads accept still PNG, JPEG and WebP, with an 8 MiB request-image limit and a 16-megapixel decode limit. Uploaded images are re-encoded as WebP at a maximum edge of 1,920 px and stored separately from logos. The local library holds up to 24 assets and 48 MiB.

## MCP

Pass the same `canvas`, `background` and `card` objects to `export_capture`, or reference a named preset with `presetId`. Use `list_presets` to identify saved presets. See [the MCP examples](MCP_BACKGROUND_COMPOSER.md).

## Verification

- `bun test`, 102 passed, one pre-existing skip, no failures. Composer tests cover pixel output, gradient direction, card border and shadow, image opacity, JPEG matte, WebP alpha, upload limits, and persistence after reopening SQLite.
- `bun run test:mvp:browser` passed on Windows. It checks the Story Vertical preview, an uploaded background, invalid and oversized uploads, preset reuse in a real capture and Batch ZIP, byte-for-byte PNG preview/export parity, and a background override through Codex STDIO.
- Lint, typecheck, library and app builds, Worker dry run, and Docker acceptance with the Chromium sandbox enabled passed.
