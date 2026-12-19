import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import sharp from 'sharp';
import { normalize } from '../src/worker';
import { capturePage } from '../src/worker-session';
import { controlNetwork } from '../src/capture/network';

// Exercise the same navigation and clipping code with sandboxed local Chromium.
// The native transport pins DNS. This is deliberately independent of Browser Run.
const browser = await puppeteer.launch({
  args: [
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--disable-quic',
    '--disable-background-networking',
  ],
});
try {
  const means: number[] = [];
  for (const mode of ['readme', 'overview', 'viewport', 'full']) {
    for (const theme of mode === 'readme' ? ['light', 'dark'] : ['light']) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        const url = ['readme', 'overview'].includes(mode)
          ? 'https://github.com/octocat/Spoon-Knife'
          : 'https://example.com/';
        const options = normalize({ url, mode, theme }, true);
        await page.setViewport(options.viewport);
        await page.setJavaScriptEnabled(false);
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
        const network = await controlNetwork(page, AbortSignal.timeout(35000));
        const result = await capturePage(
          page as unknown as Parameters<typeof capturePage>[0],
          options,
          () => !!network.error()
        );
        const image = sharp(result.bytes);
        const info = await image.metadata();
        assert.equal(info.width, result.width);
        assert.equal(info.height, result.height);
        if (mode === 'readme') {
          assert.ok(result.width < 1280);
          means.push((await image.stats()).channels[0]!.mean);
        }
        await Bun.write('out/evidence/public-' + mode + '-' + theme + '.png', result.bytes);
        console.log(mode, theme, info.width, info.height);
      } finally {
        await context.close();
      }
    }
  }
  assert.ok(Math.abs(means[0]! - means[1]!) > 30);
} finally {
  await browser.close();
}
