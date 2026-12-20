# ChatGPT on the existing Free Worker

The production MCP URL is `https://screenshot-worker.pnnn240299.workers.dev/mcp`. This is a rollout target. Local tests do not establish production availability. After setup, the PC, Bun server and tunnel can stay off.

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
3. The cloud tool sends PNG or JPEG in the widget metadata (_meta.previewImage, 3 MiB maximum before encoding). The model receives dimensions and capture details. Refresh the plugin tools after upgrading the preview template and start a new capture. Use JPEG or a shorter page for large results. The Worker stores no captures in KV and cannot read browser History, logos, presets or local files. Only submit public URLs without secrets. ChatGPT can retain conversation content.

## Check configuration after deployment

Send an unauthenticated POST with an empty JSON object and Content-Type application/json to /mcp. This does not start a browser. Expect HTTP 401 with a Bearer challenge. A 503 with mcp_not_configured means the Worker stopped before token validation. Check production runtime secrets MCP_OWNER_EMAIL, ACCESS_AUD and ACCESS_ISSUER, plus OAUTH_KV, MCP_LIMIT and CAPTURE_LIMIT. Restore missing secrets in the production dashboard. The keep_vars setting preserves existing dashboard variables across Git deployments, including unrelated variables. It cannot recover deleted values. A 401 alone does not verify the values or a successful capture.

## Disable or troubleshoot

Remove the path exceptions first, remove MCP_OWNER_EMAIL and disconnect the app. Clear grants from the dedicated OAuth namespace before re-enabling if credentials were compromised. KV changes can take time to propagate. Access tokens last 15 minutes and refresh tokens rotate with a 30-day lifetime. Changing only the Access login policy may leave existing grants active.

Run **bun run test:worker:mcp** with Node 24 and Bun. It exercises a local workerd bundle with fixture keys, ChatGPT metadata and a test image. Real edge CPU, KV propagation, Access routing and ChatGPT rendering require production checks.
