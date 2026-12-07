# LonoUp Capture

LonoUp Capture turns a public GitHub README or webpage into a branded image. It runs on your computer and stores originals, logos, presets, and settings locally.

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

1. Open **Brands** and upload a still transparent PNG or WebP logo up to 4 MB. The first brand becomes the default. Use **Set as default** or **Settings** to change it.
2. Paste a public GitHub repository URL in **Capture**. Auto detect opens the repository and captures its visible README. Choose a light or dark capture theme independently of the app’s appearance.
3. Adjust the crop ratio, zoom, horizontal and vertical position, or logo placement, size, opacity, and padding. Download as PNG, JPEG, or WebP. Use **Save as default** to reuse the current capture mode, theme, brand, and editor options for new captures.
4. Use **Save edits** to keep the current edit in **History**. Downloading also saves the edit. Reopen a capture from History to edit or export it again.

Other capture modes include repository overview, visible area and full page. If a README is absent, use **Capture overview**. Vietnamese and English are available in **Settings**.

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
- `/api/v1/captures` lists and creates captures. Use `/:id` to read, save edits with PATCH, or delete a capture, `/:id/original` to read the original, and `/:id/preview` or `/:id/export` to render an edit.
- `/api/v1/brands` lists and creates brands. Creation uses multipart fields `name` and `logo`. Patch `/:id` to update the name or overlay preset, and post PNG or WebP bytes to `/:id/logos` to replace its logo.
- `/api/v1/settings` supports GET and PATCH.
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
```

The browser and Docker acceptance commands use public GitHub repositories and require network access. The Docker command creates a temporary Compose project and removes its test data afterward. If the host explicitly rejects Chromium's sandbox, the command reports the real capture skip and verifies the sandbox error response, export, and storage using a synthetic image. Set `CAPTURE_TEST_REQUIRE_SANDBOX=1` to require real Chromium captures in Docker. See the [MVP spec](docs/CAPTURE_MVP.md) and [verification notes](docs/MVP_ACCEPTANCE.md).

To run the Bun app bundle, keep the checkout’s production dependencies installed, change into `dist/app`, and run `bun index.js`. Set `CAPTURE_DATA_DIR` to the absolute path of your existing data directory if you want that instance to use your saved state.

## Codex and MCP agents

Start Capture with `bun run start` and open this repository in Codex. In a trusted workspace, the project’s `.codex/config.toml` registers `lonoup_capture`. Start a new Codex session after adding the configuration.

For example, ask Codex to capture the README for `https://github.com/octocat/Spoon-Knife` in dark mode and export a square WebP. Codex can call `capture_image` for a capture ID and pass it to `export_capture`. Exports are saved to `out/capture/` and the tool returns the full file path. The agent can also list captures and brands and read the capture defaults.

Other MCP clients can launch the same STDIO server from the repository root with `bun ./src/agent/mcp.ts`. Set `CAPTURE_MCP_PORT` in the MCP server’s environment if Capture uses a port other than 3000. The MCP server connects to the loopback API and uses the same URL checks as the app.

## Upstream attribution

LonoUp Capture is based on [jinzhongjia/screenshot](https://github.com/jinzhongjia/screenshot), release 0.0.5. The package name, upstream library exports, examples, and [Chinese documentation](README.zh-CN.md) retain that attribution. Upstream package metadata declares MIT. No full copyright and license notice was available in the upstream repository at the forked revision. Obtain that notice from upstream before redistribution.
