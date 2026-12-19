# Connect LonoUp Capture to ChatGPT

For PC-independent capture, follow the [Cloudflare Worker OAuth guide](CLOUD_MCP.md). The remaining instructions cover the separate local gateway.

LonoUp Capture keeps the Windows desktop workflow at `http://127.0.0.1:3000`. Codex still starts `src/agent/mcp.ts` over STDIO. The optional Remote MCP process listens separately on `127.0.0.1:3100` and connects to the same loopback REST API. It uses the existing capture engine, image renderer and SQLite History.

The Remote MCP gateway offers one tool and one preview resource. The tool returns actual MCP image content. The MCP Apps preview shows the image in hosts that support MCP Apps, with its source, dimensions, format and a download button for the original export. Each result covers one screenshot.

## Start on Windows

1. Run `bun install --frozen-lockfile` and `bun x puppeteer browsers install chrome`. Start the local app with `bun run start`.
2. Copy the remote settings from [the environment example](../.env.example) into your local `.env`. Keep that file and TLS keys outside Git. Set `CAPTURE_MCP_PORT` if the local Capture app uses a different port.
3. Configure an OAuth authorization server with authorization code and PKCE S256, issuer discovery metadata, JWKS, and the registration method selected for the ChatGPT app. Use the exact callback URI shown by ChatGPT when configuring the client. Configure JWT **access tokens** with the exact public MCP URL as the audience, a permitted subject, and the granted scopes in a space-separated `scope` claim. Use RS256 or ES256 and issue tokens for at most 15 minutes. Use `capture:write image:read` for unbranded captures and additionally grant `brand:use` to accounts that may use the local brand library. [OpenAI Apps SDK authentication](https://developers.openai.com/apps-sdk/build/auth/)
4. Run `bun run start:remote-mcp` in another terminal.

Use `bun test test/remote-mcp.test.ts` to verify the local HTTPS protocol. The test uses OpenSSL to generate a disposable certificate and starts a separate Capture data directory. If OpenSSL is outside PATH, set `OPENSSL_BIN` to its executable.

## Route the gateway securely

Use a dedicated origin and set `CAPTURE_REMOTE_PUBLIC_URL` to its HTTPS URL ending in `/mcp`. Route only the following gateway paths to port 3100. Use a trusted TLS certificate and preserve the public Host, or use the gateway's loopback Host explicitly.

- `/mcp` for Streamable HTTP.
- `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` for OAuth discovery.
- `/mcp/image/*` for expiring preview and download links.

TLS may terminate at a reverse proxy, or at the gateway when both `CAPTURE_REMOTE_TLS_CERT` and `CAPTURE_REMOTE_TLS_KEY` are set. Keep both processes on loopback. Restrict access logs so they omit Authorization, tool bodies and image capability URLs. Use proxy connection and request limits alongside the gateway limits. [Remote MCP security](REMOTE_MCP_SECURITY.md)

### Secure MCP Tunnel

If available to your ChatGPT workspace, create a tunnel in OpenAI Platform and configure the official tunnel client to forward to `http://127.0.0.1:3100/mcp`. Validate the profile with `tunnel-client doctor --profile <profile> --explain`. In the ChatGPT app setup choose **Tunnel** and select it or enter its ID. Configure OAuth for the tunnel's MCP resource. The authorization server must still be reachable by the browser. Confirm discovery and an actual capture before relying on this route. If the tunnel keeps the image URLs private, the widget can use the inline preview, while full-resolution downloads need the browser-reachable HTTPS deployment described above. [Secure MCP Tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [ChatGPT app setup](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)

### Docker

Run `docker compose up --build -d` to run Capture in Docker. Its published API port remains on host loopback. Run the Remote MCP gateway with Bun on the same host and point `CAPTURE_MCP_PORT` at the Compose-published port. The gateway therefore uses the container's sandboxed Chromium and persistent Capture volume. TLS and OAuth configuration stay with the gateway process on the host.

## Add the app in ChatGPT

Enable developer mode in the ChatGPT apps settings if your workspace allows it. Create an app, select OAuth, and enter the HTTPS `/mcp` URL or choose the Secure MCP Tunnel. Complete sign-in using an approved subject. Add the app to a conversation and ask it to capture a public URL and show the resulting image. Confirm both display and download using the [ChatGPT acceptance checklist](CHATGPT_ACCEPTANCE.md). Connection and rendering in ChatGPT web remain unverified. [Connect an MCP app in ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)

## Tool input and output

| Argument | Values |
| --- | --- |
| `url` | Required public HTTP(S) URL. |
| `mode` | `auto`, `readme`, `overview`, `viewport` or `full`. Defaults to `auto`. |
| `theme` | `light` or `dark`. Defaults to `light`. |
| `brandId`, `presetId` | Saved UUIDs or null. Existing defaults apply when absent and `brand:use` is granted. Null clears that selection. |
| `format` | `png`, `jpeg` or `webp`. Defaults to the resolved edit. |
| `ratio` | `original`, `1:1`, `4:3`, `4:5`, `16:9` or `9:16`. |
| `readme` | Optional height from 64 to 10,000 px, top and bottom offsets from −512 to 512 px, and booleans `section` and `header`. |
| `overlay` | Optional `position`, `size` (0.05–0.60), `opacity` (0–1), `padding` (0–0.2), and `x`/`y` (0–1) for custom positioning. |

Example tool arguments

```json
{"url":"https://github.com/octocat/Spoon-Knife","mode":"readme","theme":"dark","format":"png","ratio":"1:1","readme":{"header":true,"height":600}}
```

The response includes a capture ID, source URL, dimensions, MIME type, format and file size. Images above the inline limit, and WebP exports, use a reduced JPEG preview when it fits and an expiring resource link for the exact exported bytes. Stored local IDs can be copied from your local API or retrieved in Codex with `list_brands` and `list_presets`. Remote clients have no discovery tool for those datasets.

If connection fails, check the public certificate, the discovery URL, OAuth audience and issuer, and callback URI. A missing scope returns an OAuth challenge. `api_unavailable` means the loopback Capture process or port is unavailable. `readme_missing` can be resolved by requesting `overview`. Retry expired links by making a fresh capture. To revoke access, disconnect the app, revoke its OAuth grant or remove the approved subject, then restart the gateway to invalidate outstanding links.
