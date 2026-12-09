# Export a composition through MCP

Start the local app with `bun run start`. In Codex, use `capture_image` to capture a public URL, then pass its ID to `export_capture`. The tool saves the image to `out/capture/`. The existing saved edit or selected preset supplies fields you omit.

Example arguments for `export_capture`

```json
{
  "captureId": "<capture UUID>",
  "format": "png",
  "presetId": "<saved preset UUID>",
  "canvas": { "ratio": "9:16", "padding": 0.08 },
  "background": { "type": "gradient", "gradient": { "from": "#043c29", "to": "#02ac3e", "angle": 135 } },
  "card": { "enabled": true, "style": "browser", "radius": 0.04, "shadow": 0.45 }
}
```

You can omit `presetId` to use the capture's saved edit. The top-level `ratio` changes the screenshot crop, while `canvas.ratio` changes the composition. To remove a saved composition, pass `null` for `canvas`, `background` and `card`. For uploaded backgrounds, use an ID returned by the local background-library endpoint. [REST schema and asset API](BACKGROUND_COMPOSER.md)

ChatGPT Remote MCP is tracked independently in [PR #12](https://github.com/pnnnhan99/lonoup-capture/pull/12). The [companion integration branch](https://github.com/pnnnhan99/lonoup-capture/tree/feat/background-composer-remote) allows `capture_and_send_image` to accept the same composition objects or an approved preset. Using an uploaded background requires the existing `brand:use` permission. Remote clients retain the existing image-preview and download limits.
