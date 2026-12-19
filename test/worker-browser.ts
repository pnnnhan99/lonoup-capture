import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer, { type Browser } from 'puppeteer';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { framePage } from '../src/capture/framing';
import { readmeOptions, edit } from '../src/capture/schema';
import { renderImage } from '../src/capture/images';

const dir = mkdtempSync(join(tmpdir(), 'lonoup-edge-'));
mkdirSync('out/evidence', { recursive: true });
const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
const port = String(probe.port);
await probe.stop();
const base = 'http://127.0.0.1:' + port;
const config = Bun.JSONC.parse(await Bun.file('wrangler.jsonc').text()) as {
  browser?: unknown;
  build?: unknown;
  main: string;
  assets: { directory: string };
};
delete config.browser;
delete config.build;

const keys = await generateKeyPair('RS256');
const identity = await new SignJWT({})
  .setProtectedHeader({ alg: 'RS256' })
  .setSubject('fixture')
  .setIssuer('https://fixture.cloudflareaccess.com')
  .setAudience('offline')
  .setExpirationTime('10m')
  .sign(keys.privateKey);
Object.assign(config, { vars: { FIXTURE_KEY: await exportJWK(keys.publicKey) } });
config.main = resolve('test/worker-fixture.ts');
config.assets.directory = resolve(config.assets.directory);
const path = join(dir, 'wrangler.json');
await Bun.write(path, JSON.stringify(config));
const proc = Bun.spawn(
  [
    'node',
    'node_modules/wrangler/wrangler-dist/cli.js',
    'dev',
    '--local',
    '--config',
    path,
    '--port',
    port,
    '--ip',
    '127.0.0.1',
    '--persist-to',
    dir,
  ],
  { stdout: 'inherit', stderr: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } }
);
let browser: Browser | undefined;
try {
  for (let i = 0; i < 150; i++) {
    if (
      await fetch(base + '/health').then(
        (r) => r.ok,
        () => false
      )
    ) {
      break;
    }
    await Bun.sleep(150);
  }
  for (const [path, status] of [
    ['/health', 200],
    ['/devices', 200],
    ['/api/v1/captures', 404],
    ['/api/capture', 405],
    ['/screenshot', 405],
  ] as const) {
    const response = await fetch(base + path);
    assert.equal(response.status, status);
    await response.json();
  }
  assert.equal(
    (
      await fetch(base + '/screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).status,
    403
  );
  browser = await puppeteer.launch();
  const fixture = await browser.newPage();
  await fixture.setJavaScriptEnabled(false);
  await fixture.setViewport({ width: 1280, height: 900 });
  const images: Buffer[] = [];
  for (const theme of ['light', 'dark'] as const) {
    await fixture.setContent(
      '<style>body{margin:0}#readme{width:680px;margin:50px;padding:20px}article{height:380px;background:white;text-align:center;padding-top:72px;box-sizing:border-box;color:#043c29;font:17px sans-serif}h1{border-bottom:2px solid #02ac3e;padding-bottom:15px;width:290px;margin:auto}h2{font-size:15px;color:#028b43}html[data-color-mode=dark] article{background:#121212}</style><div id="readme"><header>README</header><article class="markdown-body"><h1>Capture Studio</h1><p>Example README</p><h2>Getting started</h2></article></div>'
    );
    const opts: Parameters<typeof framePage>[1] = {
      github: true,
      theme,
      mode: 'readme',
      readme: readmeOptions({}),
    };
    await framePage(fixture, opts);
    assert.equal(opts.clip?.width, 720);
    images.push(Buffer.from(await fixture.screenshot({ clip: opts.clip })));
  }
  assert.notDeepEqual(images[0], images[1]);
  await fixture.setContent('<p>Empty repository</p>');
  await assert.rejects(
    framePage(fixture, { github: true, mode: 'readme', theme: 'light' }),
    /readme_missing/
  );
  await fixture.setContent('<div style="height:11000px">Tall</div>');
  await assert.rejects(
    framePage(fixture, { github: false, mode: 'full', theme: 'light', fullPage: true }),
    /page_too_large/
  );
  await fixture.close();
  const logo = join(dir, 'mark.png');
  await sharp({ create: { width: 60, height: 60, channels: 4, background: '#ff00cc80' } })
    .png()
    .toFile(logo);
  // Set the quota before the first write, before Chromium can reserve disk space.
  {
    const page = await browser.newPage();
    const cdp = await page.createCDPSession();
    const click = (s: string) => page.locator(s).click();
    await cdp.send('Storage.overrideQuotaForOrigin', { origin: base, quotaSize: 1 });
    const estimate = await cdp.send('Storage.getUsageAndQuota', { origin: base });
    console.log('Forced storage limit', estimate.quota, estimate.usage);
    assert.equal(estimate.quota, 1);
    await page.goto(base);
    await page.waitForSelector('#logo-position option');
    await click('[data-view=brands]');
    await click('#new-brand');
    await page.type('#brand-name', 'Storage failure');
    // Force a real commit beyond Chromium's small deferred-write allowance.
    const bigLogo = join(dir, 'noise.png');
    const { randomBytes } = await import('node:crypto');
    await sharp(randomBytes(768 * 768 * 4), { raw: { width: 768, height: 768, channels: 4 } })
      .png()
      .toFile(bigLogo);
    await (await page.$('input#brand-file'))!.uploadFile(bigLogo);
    await click('#save-brand');
    await page.waitForSelector('#brand-error:not([hidden])');
    assert.equal(await page.$$eval('#brand-list article', (rows) => rows.length), 0);

    await browser.close();
    browser = await puppeteer.launch();
  }
  const alternate = join(dir, 'alternate.webp');
  await sharp(logo).webp({ lossless: true }).toFile(alternate);
  const backdrop = join(dir, 'backdrop.jpg');
  await sharp(logo).flatten().jpeg().toFile(backdrop);
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const cdp = await page.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url() !== base + '/api/capture') errors.push(r.url());
  });
  let captures = 0;
  await page.setRequestInterception(true);
  page.on('request', async (r) => {
    const url = r.url();
    if (url === base + '/api/capture') {
      captures++;
      const body = JSON.parse(r.postData()!);

      const github = body.url.includes('github.com');
      const bytes = github
        ? images[body.theme === 'dark' ? 1 : 0]!
        : await sharp({ create: { width: 1280, height: 900, channels: 3, background: '#99ddcc' } })
            .png()
            .toBuffer();
      return r.continue({
        headers: {
          ...r.headers(),
          'X-Fixture-Identity': identity,
          'X-Fixture-Image':
            body.url.includes('quota') && captures === 3 ? 'quota' : bytes.toString('base64'),
        },
      });
    }
    if (
      !url.startsWith('blob:') &&
      !url.startsWith('data:') &&
      (!url.startsWith(base + '/') || url.includes('/api/v1/') || url.endsWith('.ts'))
    ) {
      errors.push(url);
      return r.abort();
    }
    await r.continue();
  });
  const click = async (selector: string) => {
    console.log(selector);
    await page.locator(selector).click();
  };
  const shot = async (label: string) => {
    await page.screenshot({ path: `out/evidence/cloud-${label}.png` });
  };
  const ready = () => page.waitForSelector('#logo-position option');
  const preview = () =>
    page.waitForSelector('#canvas[aria-busy=false] #preview-image:not([hidden])');
  const download = async (ext: string) => {
    for (let n = 0; n < 100; n++) {
      const found = readdirSync(dir).find(
        (f) =>
          (f.endsWith('.' + ext) && f.startsWith('octocat-spoon-knife-')) ||
          (ext === 'zip' && f.startsWith('lonoup-batch-') && f.endsWith('.zip'))
      );
      if (found) return readFileSync(join(dir, found));
      await Bun.sleep(100);
    }
    throw new Error(
      'No download ' + ext + ' ' + (await page.$eval('#status', (n) => n.textContent))
    );
  };
  try {
    await page.goto(base);
    await ready();
    assert.equal(errors.length, 0, errors.join());
    for (const width of [1365, 390, 320, 768]) {
      await page.setViewport({ width, height: width === 1365 ? 900 : 844 });
      await shot(String(width));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.setViewport({ width: 1365, height: 900 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await shot('light');
    await click('[data-view=brands]');
    await click('#new-brand');
    await page.type('#brand-name', 'Fixture');
    await (await page.$('input#brand-file'))!.uploadFile(logo);
    await shot('brand');
    await click('#save-brand');
    await page.waitForSelector('#brand-list article button');
    await click('#brand-list article button');
    await page.type('#extra-logo-name', 'Alternate');
    await (await page.$('input#extra-logo-file'))!.uploadFile(alternate);
    await click('#add-logo');
    await page.waitForSelector('#logo-list img');
    await click('#cancel-brand');
    await click('[data-view=capture]');
    await page.type('#source-url', 'https://github.com/octocat/Spoon-Knife');
    await click('#capture-button');
    await preview();
    await click('#toggle-editor');
    await click('#editor-tab-logo');
    await page.select(
      '#editor-logo',
      await page.$eval('#editor-logo option:nth-child(2)', (n) => (n as HTMLOptionElement).value)
    );
    await click('#drag-logo');
    const box = await (await page.$('#preview-image'))!.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
    await page.mouse.up();
    await click('#drag-logo');
    await page.select('#ratio', '1:1');
    await click('#editor-tab-background');
    await click('[data-style=browserShowcase]');
    await preview();
    await shot('showcase');
    await click('#editor-tab-export');
    await click('#manage-preset');
    await page.type('#preset-name', 'Showcase');
    await shot('preset');
    await click('#create-preset');
    await page.waitForSelector('#preset-dialog:not([open])');
    const preset = await page.$eval('#editor-preset', (n) => (n as HTMLSelectElement).value);
    assert.ok(preset);
    await click('#save-edit');
    await page.waitForFunction(
      () => document.querySelector<HTMLButtonElement>('#save-edit')?.disabled
    );
    for (const format of ['png', 'jpeg', 'webp']) {
      await page.select('#format', format);
      await click('#download');
      const bytes = await download(format === 'jpeg' ? 'jpg' : format);
      const info = await sharp(bytes).metadata();
      assert.equal(info.format, format);
      const catalog = await page.evaluate(
        async () =>
          new Promise<{ captures: [{ editor: unknown }] }>((resolve) => {
            const db = indexedDB.open('lonoup-capture');
            db.onsuccess = () => {
              const get = db.result.transaction('catalog').objectStore('catalog').get('state');
              get.onsuccess = () => resolve(get.result);
            };
          })
      );
      const config = edit(catalog.captures[0].editor);
      assert.ok(config.logoId);
      assert.equal(config.card?.style, 'browser');
      const native = await renderImage(images[0]!, readFileSync(logo), config, false);
      const reference = await sharp(native).metadata();
      assert.equal(info.width, reference.width);
      assert.equal(info.height, reference.height);
      const pixels = async (input: Buffer) =>
        sharp(input).removeAlpha().resize(64, 64, { fit: 'fill' }).raw().toBuffer();
      const a = await pixels(bytes),
        b = await pixels(native);
      const mae = a.reduce((sum, x, i) => sum + Math.abs(x - b[i]!), 0) / a.length;
      console.log(format, info.width, info.height, mae);
      assert.ok(mae < 15);
    }
    await click('#editor-tab-background');
    await page.select('#composer-background-type', 'image');
    await (await page.$('input#background-file'))!.uploadFile(backdrop);
    await page.waitForFunction(
      () => !!document.querySelector<HTMLSelectElement>('#background-asset')?.value
    );
    await preview();
    await click('#editor-tab-export');
    await click('#save-capture-defaults');
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('#save-capture-defaults')?.disabled
    );
    await click('#editor-tab-background');
    await click('#background-remove');
    await click('#delete-dialog [value=confirm]');
    await page.waitForSelector('#status[data-error=true]:not([hidden])');
    assert.ok(await page.$eval('#background-asset', (n) => (n as HTMLSelectElement).value));
    await click('[data-view=settings]');
    await page.select('#language', 'vi');
    await page.select('#appearance', 'dark');
    await page.select('#default-preset', preset);
    await click('#settings-form button');
    await page.waitForSelector('html[lang=vi]');
    await shot('settings');
    await page.reload();
    await ready();
    await click('[data-view=history]');
    await page.waitForSelector('.history-thumbnail.loaded');
    await shot('history');
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await ready();
    await page.tap('[data-view=history]');
    await page.waitForSelector('.history-thumbnail.loaded');
    await shot('history-mobile');
    await page.tap('#history-list article button');
    await preview();
    await shot('preview-mobile');
    await page.setViewport({ width: 1365, height: 900, isMobile: false, hasTouch: false });
    await ready();
    await click('[data-view=history]');
    await click('#history-list article button');
    await preview();
    assert.equal(captures, 1);
    await click('[data-view=batch]');
    await page.select('#batch-preset', preset);
    await page.type(
      '#batch-urls',
      'https://example.com\nhttps://example.com/\nbad\nhttps://quota.example.com'
    );
    await click('#batch-start');
    await page.waitForSelector('[data-state=complete]', { timeout: 35000 });
    await page.waitForSelector('[data-state=failed]', { timeout: 35000 });
    await shot('batch');
    await click('#batch-zip');
    const files = Object.entries(unzipSync(await download('zip')));
    assert.equal(files.length, 1);
    assert.match(files[0]![0], /^example.com-viewport-light-.*\.png$/);
    assert.equal((await sharp(files[0]![1]).metadata()).format, 'png');
    assert.equal(captures, 3);
    await page.reload();
    await ready();
    await click('[data-view=batch]');
    await page.waitForSelector('[data-state=complete]');
    assert.equal(captures, 3);
    await click('[data-action=batchRetry]');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-state=complete]').length === 2,
      { timeout: 35000 }
    );
    await page.type('#batch-urls', 'https://example.net');
    await click('#batch-start');
    await click('#batch-cancel');
    await page.waitForSelector('[data-state=cancelled]');
    assert.equal(captures, 4);
    assert.deepEqual(
      errors.filter((e) => !e.includes('429')),
      []
    );
    console.log('Built UI acceptance passed');
  } catch (e) {
    console.error(errors, await page.$eval('#status', (n) => n.textContent).catch(() => ''));
    await shot('failure');
    throw e;
  }
} finally {
  await browser?.close();
  proc.kill();
  await proc.exited;
  rmSync(dir, { recursive: true, force: true });
}
