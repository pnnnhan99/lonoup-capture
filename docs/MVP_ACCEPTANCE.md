# MVP verification

## Release candidate verification

The release starts from fork main at `7293864`. The existing browser acceptance suite passed before implementation. The release keeps the existing Puppeteer pool, guarded browser requests, Sharp renderer, SQLite store, and local API.

Browser acceptance covers Quick Capture, real GitHub light and dark screenshot pixels, README framing, the missing-README overview fallback, one-click download, clipboard PNG copy, download fallback, URL paste, and repeat capture. It also checks presets, alternate logos, PNG preview/export parity, mobile layout, SQLite restart, lazy History thumbnails, batch retries and ZIP contents, and MCP over STDIO. Unit coverage includes pending-item cancellation, limits, preset and logo persistence, the public URL policy, guarded browser requests, upload decoding, crop geometry, and image formats.

### Local results on December 8, 2026

| Command | Result |
| --- | --- |
| `bun run lint` and `bun run typecheck` | Passed on Windows with Bun 1.4.5. |
| `bun test` | 96 passed, one pre-existing skip, zero failures. |
| `bun run test:mvp:browser` | Passed with real GitHub captures, PNG clipboard readback, browser downloads, and decoded ZIP entries. |
| `CAPTURE_TEST_REQUIRE_SANDBOX=1 bun run test:mvp:docker` | Passed on Docker Desktop with Engine 26.0.0. The real Chromium captures used the sandbox and persisted across container recreation. |
| `bun run build`, `bun run build:lib`, `bun run build:demo` | Passed. The built app served health, the Quick Capture page, JavaScript, and CSS. |
| `bun run worker:dry-run` | Passed. |

The owner will review the visual design manually. The release candidates were tested locally. No GitHub Actions reruns were requested.

### Performance measurements

The Windows fixture captures `octocat/Spoon-Knife` three times using a disposable data directory. Use `bun test/mvp-perf.ts` to repeat it. Timings are single runs against live GitHub and include local HTTP overhead where applicable.

| Measurement | Baseline | Release candidate |
| --- | ---: | ---: |
| Standalone Chromium launch | 542 ms | 410 ms |
| Cold capture | 2,100 ms | 2,722 ms |
| Warm captures | 1,460 and 1,549 ms | 1,579 and 1,593 ms |
| History JSON, three captures | 1 ms / 1,621 B | 1 ms / 1,621 B |
| Cropped PNG preview | 9 ms / 3,865 B | 4 ms / 3,865 B |
| Matching PNG export | 7 ms | 3 ms |
| JPEG export | 10 ms | 10 ms |
| Bun process working set / peak | 114.1 / 117.7 MB | 109.5 / 115.5 MB |

The release API reported 440 ms for the cold Chromium acquisition and about 0.1 ms for warm acquisitions. Browser fetch and decode of the unedited preview took 8 ms. The 3,352 B History thumbnail took 17 ms on first render and under 1 ms on the cached request. The original was 27,324 B. Capture latency varies with the live page and network. Warm acquisitions confirm pool reuse. The measured savings are in repeated rendering and History image transfer. The memory sample covers the Bun process and excludes Chromium child processes.

### Local security and resource audit

| Boundary | Evidence |
| --- | --- |
| Host and origin | The app binds loopback by default. Compose publishes to host loopback. The API checks Host, Origin, and Fetch Metadata. |
| URLs and redirects | HTTP(S) requests, redirects, and subresources pass the same public-address policy. DNS results are pinned for the capture. The transport connects to validated numeric addresses with the original TLS server identity. |
| Browser isolation | Every capture uses a fresh browser context with remote scripts and child documents blocked. Chromium is sandboxed in the app and Compose. |
| Uploads and files | Logos are decoded, limited to single-frame PNG or WebP with alpha, and rewritten at bounded dimensions. Assets use generated IDs. MCP validates UUIDs, verifies export directories, and creates files exclusively. |
| Queue and ZIP | One queue with up to 10 input lines runs one capture at a time. Pending items can be cancelled. ZIPs have a 48 MiB image payload cap and are assembled in memory. History retention applies. |
| Rendering | Two image jobs can run at once. A shared 64-entry, 8 MiB cache holds previews and lazy thumbnails. The main API transports binary images. The legacy JSON screenshot response retains Base64. |

### Upstream license evidence

On December 8, 2026, the review checked GitHub tag `0.0.5` at `f2f94bab7785faf0a3246630935732a2292b022b`. Its package metadata declares MIT and lists `LICENSE` among expected published files. The tag tree has no license notice. GitHub’s license API returned HTTP 404 and default-branch commit queries for `LICENSE`, `LICENSE.md`, `COPYING`, `LICENCE`, and `NOTICE` returned no entries. [Upstream 0.0.5 tree](https://github.com/jinzhongjia/screenshot/tree/0.0.5) · [Tagged package metadata](https://github.com/jinzhongjia/screenshot/blob/0.0.5/package.json)

The 0.0.3 and 0.0.4 GitHub tags also declare MIT and contain no notice file. The npm registry lists 0.0.1 through 0.0.4, with MIT declared for 0.0.4. The file inventories of all four npm tarballs contain no license, copying, or notice file. Attribution is retained. The original copyright and permission notice remains unverified. [npm release history](https://www.npmjs.com/package/@jinzhongjia/screenshot?activeTab=versions) · [npm 0.0.4 metadata](https://registry.npmjs.org/@jinzhongjia%2fscreenshot/0.0.4)

## Upstream baseline

Started from `origin/main` at `e631ae2`. The library bundle, declaration generation, Windows demo executable build, local demo health check, and Docker image build succeeded before implementation. Type checking found five errors in the examples and device tests. Windows lint reported 4,803 line-ending errors with the existing Git checkout configuration. The initial browser suite logged 51 passes and 18 failures before the run was interrupted. Browser cleanup timeouts left later cases waiting. The pool now releases queued acquisitions outside its lock, tracks a lease per capture, and bounds Chromium shutdown.

The audit covered package metadata and CI, the base and enhanced screenshot engines, browser pooling, device presets, library exports, worker, demo/server, tests, examples, and Docker. The app reuses Puppeteer and the existing capture hooks. The Worker remains a separate storage-free entry point.

## Acceptance evidence

- `bun test test/mvp.test.ts` covers URL and IP policy, request interception of private redirects and subresources, decoded logo validation and upload size, every aspect ratio, all three encoders, compositing pixels, SQLite restart, and file cleanup.
- `bun run test:mvp:browser` drives Chromium through one transparent logo upload, automatic detection on a real public GitHub repository, the default watermark, crop and overlay edits, byte-for-byte PNG preview/download parity, settings, a narrow mobile viewport, process restart, history, and reuse of the saved logo in GitHub dark mode. The test compares actual screenshot pixel statistics across themes. It also checks the missing-README prompt and the explicit overview action on a second public repository.
- On Windows Docker Desktop 4.29, `$env:CAPTURE_TEST_REQUIRE_SANDBOX='1'; bun run test:mvp:docker` passed on `89423a4`. The suite built the image, captured a real GitHub README in light mode, exported PNG, JPEG, and WebP, then recreated the container and captured the dark theme using the same saved logo. It verified both history entries and removed the temporary project and volume. The Compose service binds host loopback and runs the app as UID 1000.
- The [post-merge CI run](https://github.com/pnnnhan99/lonoup-capture/actions/runs/47751012243) passed all three jobs on `89423a4`. Windows Chromium passed real browser acceptance. The Ubuntu test job reported 92 passed, one pre-existing skip, and zero failures. Lint, type checking, and both builds passed. The Docker CI runner denied Chromium's sandbox namespace, so that job verified the expected error response, exports from a synthetic image, and persistence after container recreation.
- The built app served its health endpoint, stylesheet, and script on Windows when started from its output directory. The Cloudflare Worker dry-run bundled the independent worker entry point.

## Local security and limits

The app validates Host and browser Origin metadata on its API. Chromium uses a clean context for each job and remote JavaScript is disabled. It cannot use the ordinary network path for capture requests. The request handler validates every destination, holds DNS results for the capture, opens connections only to verified public addresses, and preserves the original TLS hostname. It validates redirects and subresources and caps request count, response bytes, image dimensions, concurrency, storage, and capture duration. Brand uploads are decoded and rewritten to bounded PNG images. Assets use generated IDs outside the served files and startup collects unreferenced assets.

Localhost is the supported deployment boundary. Public deployment still needs authentication, independently enforced browser/network isolation, and review. The general webpage mode can omit content that depends on scripts, embedded frames, or blocked resources. Very long READMEs can exceed the capture budget.

The forked upstream revision declares MIT in package metadata. The full upstream copyright/permission notice could not be verified and is required before redistribution.
