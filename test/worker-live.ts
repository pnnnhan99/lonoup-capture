import assert from 'node:assert/strict';
import type { BrowserRun } from '@cloudflare/workers-types';
import sharp from 'sharp';
import { normalize } from '../src/worker';
import { renderSession } from '../src/worker-session';

// No HTTP listener or production traffic. Require an operator-confirmed free budget.
if (
  process.env.CAPTURE_LIVE_FREE !== 'two-sessions' ||
  !process.env.CLOUDFLARE_API_TOKEN ||
  !process.env.CLOUDFLARE_ACCOUNT_ID
) {
  console.log(
    'BLOCKED_ENV: requires a scoped Cloudflare token, account ID and CAPTURE_LIVE_FREE=two-sessions after quota review.'
  );
  process.exitCode = 2;
} else {
  const { getPlatformProxy } = await import('wrangler');
  const proxy = await getPlatformProxy<{ BROWSER: BrowserRun }>({
    remoteBindings: true,
    persist: false,
  });
  try {
    for (const [mode, url] of [
      ['readme', 'https://github.com/octocat/Spoon-Knife'],
      ['viewport', 'https://example.com/'],
    ] as const) {
      if (mode === 'viewport') await Bun.sleep(21000);
      const result = await renderSession(
        proxy.env.BROWSER,
        normalize({ url, mode }, true),
        AbortSignal.timeout(40000)
      );
      const metadata = await sharp(result.bytes).metadata();
      assert.equal(metadata.width, result.width);
      assert.equal(metadata.height, result.height);
      assert.equal(metadata.format, 'png');
      if (mode === 'readme') assert.ok(result.width < 1280);
      await Bun.write('out/evidence/live-' + mode + '.png', result.bytes);
      console.log(mode, result.width, result.height);
    }
  } finally {
    await proxy.dispose();
  }
}
