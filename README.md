<img src="public/lonoup-capture-light.png" alt="LonoUp Capture" width="360">

# LonoUp Capture

LonoUp Capture turns a public GitHub README or webpage into a branded image. Choose native Bun, Docker Compose, or a private Cloudflare Worker. All three use the same editor. Local installations keep originals and settings on disk. The Worker uses Browser Run for public pages and keeps the library in the current browser.

## Cloudflare Workers Free

**Tiếng Việt** · [Kết nối ChatGPT và làm mới plugin](docs/chatgpt/README.md) · [Mẫu lệnh chụp và gắn logo](docs/chatgpt/MAU_LENH.md) · [Xử lý lỗi](docs/chatgpt/VAN_HANH.md)

[Connect ChatGPT to the Worker](docs/CLOUD_MCP.md) for public page captures while your computer is off. The optional OAuth setup shares the web editor’s Browser Run allowance.

Read the [deployment checklist, parity matrix and evidence](docs/CLOUD.md) before merging. Configure owner-only Access and the two runtime bindings first. The existing Git integration builds Static Assets automatically. The cloud UI needs no local service. Editing, reopening and downloading existing images use no Browser Run time.

Use `bun run test:worker` and `bun run test:worker:browser` for offline checks. The public-page and remote-binding checks have separate requirements in the checklist.

## Run locally

Install Bun 1.3 or newer and a sandbox-capable Chromium browser. From this repository:

```sh
bun install --frozen-lockfile
bun x puppeteer browsers install chrome
bun run start
```

Open [the local workspace](http://127.0.0.1:3000). A system Chromium installation is also supported through `PUPPETEER_EXECUTABLE_PATH`. For example, set it in PowerShell before starting the app:

```powershell
$env:PUPPETEER_EXECUTABLE_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
bun run start
```

1. Add a still transparent PNG or WebP in **Brands**. The first brand becomes the default. A brand can keep a primary logo and up to four named alternatives.
2. Paste a repository URL in **Capture**, or use **Paste URL**. Auto detect captures the visible GitHub README in your chosen light or dark theme. Use **Capture & download** to capture and download in one step. When you repeat that action with the same source and capture settings, it carries over the open capture's edits.
3. Use **Copy image** for a PNG on the clipboard. If image writes are unavailable, Capture downloads the selected export format. **Capture again** repeats the last successful URL and options in this tab. Capture remembers the last mode, theme, and README framing across reloads.
4. Select the pencil icon beside **Preview** to open the editor. **Crop & Size** sets the screenshot crop and the finished canvas ratio. Open **Zoom and position** to fine-tune the crop or drag it in the preview. **Background** offers quick styles and backdrop settings, **Frame** styles and positions the image card, and **Logo** places a watermark. Use the color swatches to choose a brand color or enter a HEX value. [Background Composer and API](docs/BACKGROUND_COMPOSER.md)
5. Choose PNG, JPEG, or WebP in **Export**. Use **Save image preset** there to reuse the full composition in Capture or Batch. To keep a different watermark for a ratio, switch to that ratio, adjust the watermark, and update the preset. Choose a default preset in **Settings**.
6. **History** keeps originals and saved edits. Exporting or clicking **Save edits** saves the current edit. **Reset crop** clears only the screenshot ratio, zoom, and position. **Restore capture defaults** reapplies the full saved defaults to the editor.

**README framing** adds the GitHub README header, limits capture to the first visible section, and sets a maximum image height. Positive top offsets trim the start and positive bottom offsets extend the end. Long READMEs are clipped to the height and pixel limits. For repositories without a visible README, choose **Capture overview**. Viewport and full-page modes are also available for public webpages.

For a README framed in a browser window on a green gradient, choose **Background → Browser Showcase**, then click **Download image**. Enable **Include README header** before capture to include the GitHub tabs.

Open **Batch**, paste up to 10 public URLs on separate lines, and choose one brand, preset, and capture theme. The queue validates URLs, collapses duplicate repository links, and captures one item at a time. Cancel pending items while the current item finishes, or retry a failed item. Open individual previews, download individual images, or download a ZIP of completed outputs up to 48 MiB. Batch progress is held for the current app process. Completed images remain in History subject to its retention limits.

## Storage and local deployment

The process listens on `127.0.0.1:3000` by default. Configure `PORT` and `CAPTURE_DATA_DIR` through environment variables or a local `.env` file. The default data directory is `.capture-data`. Close the app before copying the full directory as a backup. Keep its SQLite database and `assets` directory together.

Docker Compose publishes the app to host loopback and stores data in a named volume.

```sh
docker compose up --build -d
docker compose logs capture
docker compose down
```

Set `CAPTURE_PORT` before starting Compose to use a different loopback port.

Chromium must be allowed to start its sandbox on the Docker host. If the container’s kernel or namespace policy prevents that, use native Bun and Chromium. The app targets local use. Public access requires authentication and independently enforced browser/network isolation.

## API and development

- `GET /health` checks that the HTTP app is live.
- `/api/v1/captures` lists and creates captures with optional brand, preset, and README framing. Use `/:id` to read, save edits with PATCH, or delete a capture, `/:id/original` to read the original, and `/:id/preview` or `/:id/export` to render an edit.
- `/api/v1/brands` lists and creates brands. Creation uses multipart fields `name` and `logo`. Patch `/:id` to update the name or overlay preset, and post PNG or WebP bytes to `/:id/logos` to replace its logo.
- `/api/v1/brands/:id/logo-library` accepts multipart fields `name` and `logo` for an additional logo. Read or delete it at `/api/v1/brands/:id/logos/:logoId`.
- `/api/v1/presets` lists and creates named edits. Individual presets support GET, PATCH, and DELETE. Presets have `name`, `edit`, and optional `overlays` keyed by aspect ratio.
- `/api/v1/batches` retrieves or starts the current queue. Use `/:id` for progress, POST to `/:id/cancel` or `/:id/retry`, and GET `/:id/zip` after processing.
- `/api/v1/settings` supports GET and PATCH. `/api/v1/defaults` returns the resolved image edit.
- Local `POST /screenshot` supports basic typed screenshot options and JSON or image output. The server rejects user-supplied scripts, browser flags, authentication headers, and cookies. The TypeScript library and Worker remain separate entry points.
- Originals are capped at 16 megapixels, 10,000 pixels high and 24 MiB per capture. The app retains up to 60 captures and 256 MiB of original images. One browser capture runs at a time. Remote JavaScript and embedded documents are disabled, so pages that require them may render partially.

```sh
bun run lint
bun run typecheck
bun test
bun run test:mvp:browser
bun run test:mvp:docker
bun run build
bun run build:lib
bun run build:demo
bun run worker:dry-run
bun test/mvp-perf.ts
```

The browser and Docker acceptance commands use public GitHub repositories and require network access. The Docker command creates a temporary Compose project and removes its test data afterward. If the host explicitly rejects Chromium's sandbox, the command reports the real capture skip and verifies the sandbox error response, export, and storage using a synthetic image. Set `CAPTURE_TEST_REQUIRE_SANDBOX=1` to require real Chromium captures in Docker. See the [MVP spec](docs/CAPTURE_MVP.md) and [verification notes](docs/MVP_ACCEPTANCE.md).

To run the Bun app bundle, keep the checkout’s production dependencies installed, change into `dist/app`, and run `bun index.js`. Set `CAPTURE_DATA_DIR` to the absolute path of your existing data directory if you want that instance to use your saved state.

## Codex and MCP agents

Start Capture with `bun run start` and open this repository in Codex. In a trusted workspace, the project’s `.codex/config.toml` registers `lonoup_capture`. Start a new Codex session after adding the configuration.

| Tool | Example arguments |
| --- | --- |
| `capture_image` | `{"url":"https://github.com/octocat/Spoon-Knife","theme":"dark","readme":{"header":true,"height":900}}` |
| `export_capture` | `{"captureId":"<capture-id>","format":"webp","ratio":"1:1","presetId":"<preset-id>"}` |
| `list_captures` | `{"limit":10}` |
| `list_brands` | `{}` |
| `list_presets` | `{}` |
| `get_capture_settings` | `{}` |

Pass saved brand and preset UUIDs to `capture_image` or `export_capture`. In an export, an explicit ratio selects the preset watermark for that ratio. Exports are written to `out/capture/` with repository-based filenames, and the tool returns the full path. API errors include an error code and HTTP status in the MCP result.

To export a framed capture, pass `canvas`, `background` and `card` to `export_capture`, or select a preset that contains them. [Background Composer MCP examples](docs/MCP_BACKGROUND_COMPOSER.md)

Other MCP clients can launch the same STDIO server from the repository root with `bun ./src/agent/mcp.ts`. Set `CAPTURE_MCP_PORT` in the MCP server’s environment if Capture uses a port other than 3000. The MCP server connects to the loopback API and uses the same URL checks as the app.

## Remote MCP for ChatGPT

Run the optional gateway with `bun run start:remote-mcp` after configuring an OAuth issuer, an approved subject, and an HTTPS endpoint. It exposes `capture_and_send_image`, which sends actual MCP image bytes and a preview widget. Local HTTPS capture and ChatGPT web rendering have separate acceptance criteria. [Connection guide](docs/CHATGPT_INTEGRATION.md) · [Security](docs/REMOTE_MCP_SECURITY.md) · [Acceptance](docs/CHATGPT_ACCEPTANCE.md)

## Upstream attribution

LonoUp Capture is based on [jinzhongjia/screenshot](https://github.com/jinzhongjia/screenshot), release 0.0.5. The package name, upstream library exports, examples, and [Chinese documentation](README.zh-CN.md) retain that attribution. Upstream package metadata declares MIT. The full upstream copyright and permission notice remains unverified. See the dated source and archive checks before redistributing. [License history evidence](docs/MVP_ACCEPTANCE.md#upstream-license-evidence)

## Davish staging checks

On an authorized staging host, open the configured loopback endpoint through SSH and check GET /health. Capture a known public page and export the image. If health succeeds but export fails, inspect Chromium logs, free disk space and data volume permissions. If local export succeeds, check the protected ingress or remote MCP gateway for the failing client. Keep the Chromium sandbox enabled.

[Shared LonoUp operator guide and review history](https://github.com/pnnnhan99/lonoup-infrastructure/pull/3/files)
