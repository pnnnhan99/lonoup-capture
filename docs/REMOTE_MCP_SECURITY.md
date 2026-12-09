# Remote MCP security boundary

The optional gate binds to loopback. The browser UI and local REST API stay on their existing port. The gateway exposes one tool, a static MCP Apps resource, public OAuth discovery metadata and an expiring image route. OAuth registration, consent and token issuance are delegated to the authorization server. The gateway verifies signatures using the configured HTTPS JWKS, with redirects rejected. It checks issuer, the exact MCP URL audience, issued and expiry times, scopes and the configured subject allowlist.

| Operation | Permission |
| --- | --- |
| Discover the tool and static preview template | Public metadata only. |
| Capture and receive a new image | Approved OAuth subject with both `capture:write` and `image:read`. |
| Apply stored branding | Also requires `brand:use`. Without it the gateway passes an empty edit and skips stored branding, including defaults. |
| Download the result | A 256-bit capability authorizes one export for five minutes. It does not grant access to any other capture. |
| Read History, settings, brand records, assets, or filesystem | No remote route or tool. |

The gateway validates the request Host and any Origin. It deliberately uses stateless Streamable HTTP and rejects client-supplied session IDs. Each tool invocation independently checks authorization. Rate and concurrency limits apply per gateway and per approved subject. Forwarded IPs and hosts are ignored. For public HTTPS, enforce connection and body limits at the reverse proxy as well. Anyone holding a download URL can read that one image until it expires. Avoid logging or sharing capabilities. Restarting the gateway clears them immediately. Revoking an OAuth grant prevents issuance of new tokens, while previously issued JWTs may remain valid until expiry. Remove the subject from the allowlist and restart the gateway when immediate revocation is required.

The gateway invokes only fixed loopback API paths. Chromium uses the existing sandbox, fresh browser contexts and network interceptor. URL validation blocks private, reserved, loopback and link-local destinations. A capture pins validated DNS answers and uses them directly for outbound connections while preserving HTTP and TLS host identity. Redirects and subresources go through the same checks. Remote JavaScript and subframes remain disabled. The gateway accepts no custom browser or filesystem inputs.

The limits are 24 KiB per MCP POST, 240 gateway requests per minute, 12 active MCP requests, one concurrent remote capture, six capture attempts per minute per subject, 512 KiB of decoded inline image bytes, 32 MiB per export, and 64 MiB or 16 active download capabilities. Four downloads may stream concurrently. The transfer timeout is 80 seconds per loopback request. The app's existing capture, render, storage and image dimension limits still apply. Gateway logs omit user input, OAuth credentials, network headers and capabilities.

The local instance is intended for one owner and explicitly approved subjects. Shared History remains on the local owner machine. A public or multi-tenant service requires separate per-user storage and isolation. Review proxy logging and network controls before publishing a gateway. This change deploys no public endpoint.
