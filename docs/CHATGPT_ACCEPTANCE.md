# ChatGPT integration acceptance

## Status

`CHATGPT_E2E_NOT_VERIFIED`. The environment has a local HTTPS test gateway. It has no configured ChatGPT-facing HTTPS gateway or Secure MCP Tunnel and no registered ChatGPT OAuth client for this app. No connector was created or published. Real ChatGPT OAuth consent, in-conversation rendering and download remain unverified.

## Repository and protocol audit

Reviewed upstream main `544c813`, the README and MVP docs, the STDIO tool schemas, loopback routes, capture service and network guard, Sharp renderer, Docker and test entry points. The pre-existing repository could capture public pages, apply branding and export local image files. Its STDIO export returned a path and metadata. It lacked HTTP transport, remote authorization, transferable MCP images and a conversation preview resource.

The implementation reuses the loopback capture and export API. The remote gateway uses SDK `1.32.2` with stateless Streamable HTTP, the MCP Apps extension `1.7.5`, and issuer JWT verification through `jose`. The browser engine and original render pipeline are shared with the local app. [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) · [OpenAI Apps SDK reference](https://developers.openai.com/apps-sdk/reference/) · [OpenAI authentication requirements](https://developers.openai.com/apps-sdk/build/auth/)

## Local verification on Windows

| Command or test | Result |
| --- | --- |
| `bun install --frozen-lockfile` | Passed. |
| `bun run lint` and `bun run typecheck` | Passed. |
| `bun run build`, `bun run build:lib`, `bun run build:demo`, `bun run worker:dry-run` | Passed. |
| `bun test --timeout 30000` | 102 passed, one pre-existing skip, zero failures. An earlier `bun test` run had one legacy Chromium hook miss its default timeout while other browser checks were running. The isolated rerun completed all test cases. |
| `bun test test/remote-mcp.test.ts` | Five passed. Validated TLS and real JWT signatures with a disposable HTTPS issuer, discovery, permissions, gateway limits, a real GitHub README with preset and logo pixels, a real public website with unbranded PNG, and full-resolution download. |
| MCP Apps browser harness | The local widget rendered the returned GitHub image in a sandboxed iframe and provided its download link. The harness implements the host protocol and runs independently of ChatGPT. |
| `bun run test:mvp:browser` | Passed. Covers REST and Codex STDIO regression, capture and export formats, local UI, Batch, presets, History and the request guard. |
| `bun run test:mvp:docker` with `CAPTURE_TEST_REQUIRE_SANDBOX=1` | Passed on Docker Desktop with real GitHub captures, three export formats and persistence across container recreation. |
| `bun test/mvp-perf.ts` | Passed with three real GitHub captures. The two warm acquisitions were approximately 0.1 ms each. |

The generic Ubuntu CI job runs the HTTPS protocol checks. The Windows acceptance job also runs the sandboxed real-site and widget tests. No CI rerun was requested.

## ChatGPT web acceptance checklist

1. Configure OAuth and the protected HTTPS gateway using [the connection guide](CHATGPT_INTEGRATION.md). From ChatGPT developer mode, create and connect the app.
2. Ask ChatGPT to capture `https://github.com/octocat/Spoon-Knife` in dark README mode as a square PNG and display the result in the conversation.
3. Confirm the app shows an actual image, then open the widget download and inspect the image file. Confirm that an expired download link returns HTTP 404.
4. Repeat with an approved `brand:use` grant and locally selected brand and preset IDs. Verify that the image actually contains the logo and has the requested crop.
5. Disconnect or revoke the grant and confirm a new capture requires OAuth authentication.

Record the ChatGPT client, date, connection method, actual render result and download result. Keep `CHATGPT_E2E_NOT_VERIFIED` until the real client is tested.
