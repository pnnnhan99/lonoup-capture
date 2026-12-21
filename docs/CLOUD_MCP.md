# ChatGPT on the existing Free Worker

[Tiếng Việt · Kết nối, làm mới công cụ và xử lý lỗi](chatgpt/README.md)

The production MCP URL is `https://screenshot-worker.pnnn240299.workers.dev/mcp`. Verify the production revision after deployment. After setup, the PC, Bun server and tunnel can stay off.

## Before merging

1. Complete the [owner-only Access and Git setup](CLOUD.md). Keep the whole host protected by default. Set the runtime secret **MCP_OWNER_EMAIL** to the exact owner email in the signed Access assertion. The Worker also checks **ACCESS_AUD** and **ACCESS_ISSUER**. Missing configuration disables MCP.
2. Keep Workers Free. Check that the existing Git build credential has Workers KV Storage Edit in this account. Wrangler [provisions](https://developers.cloudflare.com/workers/wrangler/configuration/) the OAUTH_KV binding for OAuth state. Reserve rate limit namespace 4202 for MCP and 4201 for shared captures. Review [KV limits](https://developers.cloudflare.com/kv/platform/limits/) and [Browser Run limits](https://developers.cloudflare.com/browser-run/limits/). The Free account shares 10 browser minutes daily across UI and MCP captures. Time varies by page. The regional gate of three attempts per minute cannot guarantee remaining daily time. Stop on quota errors. Avoid automatic retries.
3. Review CI and merge through the existing Git workflow. Confirm the deployed SHA, bindings and secrets before opening paths. Do not change DNS or enable a paid plan.

## After the automatic deployment

In Zero Trust → Access → Applications add more specific [self-hosted path rules](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) on screenshot-worker.pnnn240299.workers.dev with **Bypass → Everyone** only for the following machine endpoints. Use separate entries where needed.

- /mcp
- /oauth/token
- /.well-known/oauth-authorization-server
- /.well-known/oauth-protected-resource
- /.well-known/oauth-protected-resource/mcp

Keep **/authorize**, the UI, /api/* and /screenshot under owner-only Access. Never bypass the hostname. If path precedence fails, remove the bypass rules and investigate. Check in a signed-out session that metadata returns JSON, POST /mcp with an empty JSON object returns 401 with WWW-Authenticate, and /authorize and the editor require login. A login page on a machine endpoint blocks ChatGPT.

## Connect and verify

1. In [ChatGPT web](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) use a workspace with permission to create a custom MCP app or plugin. Enable developer mode if required. Choose OAuth and the URL above. Use [ChatGPT client metadata](https://developers.openai.com/apps-sdk/build/auth/) (CIMD), without manual credentials. Dynamic registration is disabled. The allowed client is https://chatgpt.com/oauth/client.json and the callback is https://chatgpt.com/connector_platform_oauth_redirect. Authorization uses S256 PKCE.
2. Sign in via Access as the owner and approve only your own connection. Check that capture_and_send_image appears. With spare quota, ask in a new conversation “Capture https://example.com as PNG and show me the image.” Confirm the displayed image and downloaded file with the PC off. Check Browser Run usage and Worker CPU errors. Record CHATGPT_E2E_NOT_VERIFIED until this passes.
3. The cloud tool sends PNG or JPEG as an MCP image content block (3 MiB maximum before encoding). The model can receive the screenshot itself as well as dimensions and capture details. The widget reads the same block. For a watermark without a preset use `logo: "dev-lang-thang"` and optionally `overlay: { position: "bottom-left", opacity: 0.8 }`. Refresh the plugin tools after upgrading the preview template and start a new capture. Use JPEG or a shorter page for large results. The Worker stores no captures in KV and cannot read browser History, logos, presets or local files. Only submit public URLs without secrets. ChatGPT can retain conversation content.

## Format a social image

In ChatGPT web, open Settings → Plugins → LonoUp Capture → Manage app → Refresh tools. Wait for “Tools refreshed” and start a new chat. The cloud capture tool accepts these optional fields alongside url, mode, theme, format and readme.

| Field | Meaning |
| --- | --- |
| width, height | Final pixels from 64 to 4096 per explicit dimension. One dimension preserves source proportions. The output limit is 16 million pixels and 10000 per inferred edge. readme.height independently limits source content. |
| preset | dev-lang-thang (branded 1080 × 1350), facebook-portrait (1080 × 1350), facebook-square (1080 × 1080), facebook-landscape (1200 × 630). Explicit dimensions must agree with the preset. |
| background, padding | Hex color #RRGGBB and margin as a fraction of the shorter edge from 0 to 0.3. |
| fit | contain preserves all captured content. cover crops excess height from the bottom and excess width symmetrically. |
| logo, overlay | dev-lang-thang with bottom-left placement by default. Set position, size, opacity, padding or custom x and y fractions in overlay. |

For the branded Facebook layout, send only the URL and preset. GitHub repositories default to README mode. The defaults are light theme, PNG, white 1080 × 1350 canvas, top crop and bottom-left logo. Explicit styling overrides take precedence.

~~~json
{"url":"https://github.com/pnnnhan99/awesome-free-dev-tools","preset":"dev-lang-thang"}
~~~

Example request for the first portion of a long README

~~~json
{
  "url": "https://github.com/pnnnhan99/awesome-free-dev-tools",
  "mode": "readme",
  "theme": "light",
  "format": "png",
  "preset": "facebook-portrait",
  "background": "#ffffff",
  "fit": "cover",
  "logo": "dev-lang-thang",
  "overlay": { "position": "bottom-left" }
}
~~~

The Worker closes the captured page and runs the shared Canvas renderer on a fresh offline page in the same Browser Run session. Layout processing uses additional session time. Requests without layout fields keep the original screenshot. Layouts default to a white background, 5% inset with a preset or color, 9% for a branded preset and zero otherwise. A long page can become unreadable with contain.

The logo is opt-in. Save a small trusted transparent PNG as base64 without a data URL prefix in production secret DEV_LANG_THANG_LOGO. For a longer value split at 4800 characters and store the remaining characters in DEV_LANG_THANG_LOGO_2 (up to another 4800). Remove the second secret when switching to a single chunk. Never commit these values. The logo is visible in branded exports. Local brand and preset libraries remain private. Missing logo configuration fails before browser acquisition.

## Check configuration after deployment

Send an unauthenticated POST with an empty JSON object and Content-Type application/json to /mcp. This does not start a browser. Expect HTTP 401 with a Bearer challenge. A 503 with mcp_not_configured means the Worker stopped before token validation. Check production runtime secrets MCP_OWNER_EMAIL, ACCESS_AUD and ACCESS_ISSUER, plus OAUTH_KV, MCP_LIMIT and CAPTURE_LIMIT. Restore missing secrets in the production dashboard. The keep_vars setting preserves existing dashboard variables across Git deployments, including unrelated variables. It cannot recover deleted values. A 401 alone does not verify the values or a successful capture.

## Disable or troubleshoot

Remove the path exceptions first, remove MCP_OWNER_EMAIL and disconnect the app. Clear grants from the dedicated OAuth namespace before re-enabling if credentials were compromised. KV changes can take time to propagate. Access tokens last 15 minutes and refresh tokens rotate with a 30-day lifetime. Changing only the Access login policy may leave existing grants active.

Run **bun run test:worker:mcp** with Node 24 and Bun. It exercises a local workerd bundle with fixture keys, ChatGPT metadata and a test image. Real edge CPU, KV propagation, Access routing and ChatGPT rendering require production checks.
