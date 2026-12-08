# LonoUp Capture — MVP specification

## Goal
Standalone local-first content tool forked from jinzhongjia/screenshot. Paste a public GitHub repository URL, capture its README in dark or light mode, apply a previously uploaded brand logo, optionally crop, then download. General public website capture is secondary. No LonoUp ecosystem integration yet.

## Original upstream baseline
- package.json: @jinzhongjia/screenshot 0.0.5, Bun, TypeScript, Puppeteer ^24.43.1, declared MIT.
- src/core/screenshot-enhanced.ts: element selector capture, clipping, cache, page actions; src/core/browser-pool.ts: existing pool.
- src/types/index.ts: selector, darkMode and screenshot options.
- src/server/index.ts: Bun routes, POST /screenshot, existing enhanced service, public/demo.html.
- Existing test/ suites, Dockerfile, docker-compose.yml, Cloudflare worker entrypoint. Keep worker compatibility separate from local storage features.
- Current browser defaults include --no-sandbox and --disable-web-security; existing API forwards user options. Treat this as a security gap, not production-ready.
- Source inspection only; runtime baseline not yet tested. Preserve upstream attribution and verify full license notice before redistribution.

## Product requirements
P0: URL input, automatic GitHub README mode, repository overview/viewport/full page, theme, saved brand selection, PNG/WebP logo upload with transparency, default placement (bottom-right), adjustable position/size/opacity/padding, preview, crop, export PNG/JPEG/WebP, persistent history and settings. Support original, 1:1, 4:3, 4:5, 16:9, 9:16. Default brand can be Dev Lang Thang once user uploads its actual logo. Never fabricate logo.
P1: multiple logos per brand, batch capture, keyboard shortcuts, reusable presets and API automation.
Non-goals: AI, billing, social publishing, monorepo migration, public multi-tenant service.

## Architecture
Keep Bun, TypeScript and Puppeteer. Extend existing enhanced capture engine rather than introduce another browser engine. Use existing public/demo.html as starting point for professional responsive editor; split assets if needed. Add isolated modules under src for GitHub adapter, image processing, brand/storage, and capture orchestration; final paths may follow actual code conventions. Use Sharp after verifying Bun and Docker compatibility; Bun SQLite and local filesystem are proposed defaults. No Prisma or Next.js migration required. Preserve existing library exports and tests; separate storage-dependent server routes from worker builds.
GitHub adapter: normalize public owner/repo URL, validate target, detect visible README container with tested selector fallbacks, handle absent README explicitly, wait for bounded fonts/images, use GitHub-specific theme strategy verified against actual rendered colors. Do not silently export entire page when README is missing; offer overview instead.
Capture once, retain original, crop/resize then composite logo on final output; normalized crop and overlay coordinates must produce matching preview/export. Use lossless intermediate, preserve logo aspect ratio/alpha, flatten JPEG background explicitly. Store assets with generated IDs outside public root, SQLite metadata and migrations, atomic writes, cleanup and retention.

## API design (proposed)
Keep GET /health and trusted legacy POST /screenshot compatibility where safe. Add /api/v1/captures (POST/GET), /api/v1/captures/:id (GET/DELETE), /api/v1/captures/:id/export (POST), /api/v1/brands (GET/POST), /api/v1/brands/:id (PATCH/DELETE), /api/v1/brands/:id/logos (POST), settings endpoints. Validate strict schemas; return structured errors, IDs and authorized asset URLs. Avoid arbitrary scripts/browser arguments in untrusted requests.

## UI/UX
Capture editor first, Brands, History, Settings. Desktop controls/preview/export panels; mobile stacked layout. Icons with accessible labels, consistent typography and spacing, dark/light UI independent of capture theme, loading feedback and useful errors. Vietnamese and English. Brand colors #043c29 and #02ac3e. Default workflow paste → capture → select saved brand → export; optional crop and adjustments, not mandatory steps.

## Security and resource limits
Default localhost, no public deployment until authentication and hardened network isolation verified. Disable unsafe browser flags where feasible; run non-root isolated Chromium with sandbox and network egress restrictions. Block private, loopback, link-local, metadata and reserved addresses (IPv4/IPv6), DNS rebinding, redirects, subresources and non-HTTP schemes. Never rely on URL regex alone. Restrict legacy arbitrary scripting/auth/headers/browser settings to trusted local usage or disable. Restrict uploads by decoded content, bytes/pixels, prevent traversal, reject untrusted SVG, sanitize filenames, no secrets in logs. Bound queue, timeouts, concurrency, dimensions, cache and storage; close contexts on failure. Protect mutation routes against cross-origin requests. Do not expose via tunnel until security acceptance passes.

## Implementation phases
1. Baseline: install with bun, run tests/lint/build, demo and Docker; document actual failures.
2. GitHub adapter and safe screenshot boundary; tests for missing README and selector/theme behavior.
3. Brand CRUD, persistence, logo processing, history and exports.
4. Responsive editor, preview parity, i18n and UX.
5. Acceptance, resource/security testing and documentation; defer public deployment if blockers remain.

## MVP acceptance

- [x] Existing capture tests and library build pass, with regressions and the pre-existing skipped test documented.
- [x] Real public GitHub README is isolated in both themes, with an explicit overview fallback.
- [x] A transparent logo uploaded once can be reused after restarting the app.
- [x] Logo adjustments and crop match the downloaded PNG preview. PNG, JPEG, and WebP exports are valid.
- [x] History survives restart and deletion removes owned assets.
- [x] Tests cover invalid URLs, private redirects and subresources, oversized uploads, timeouts, and cleanup.
- [x] Windows Chromium and sandboxed Docker Compose runs passed. See [verification notes](MVP_ACCEPTANCE.md) for commands, results, and CI host limitations.
- [x] The owner merged changes to `main` after review.

## Release candidate scope

Quick Capture is the default destination with saved branding, optional README framing, one-click capture and download, clipboard PNG copy, and repeat capture. Batch uses the same capture service with one active queue, a 10-URL limit, and ZIP export capped at 48 MiB. SQLite stores named image presets with per-ratio watermark rules and a brand logo library. [Current verification and limitations](MVP_ACCEPTANCE.md)

## Git workflow
Start from the latest main. Merge dedicated feature branches into release/capture-mvp and open a pull request into main for owner review. Do not force push or merge main automatically. Keep changes minimal, preserve upstream license/attribution, document deviations. Run commands autonomously within permitted workspace; no routine confirmation requests.
