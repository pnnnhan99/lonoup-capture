import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import type { BatchRecord } from '../src/capture/batch';
import type { CaptureStore } from '../src/capture/store';
import type { Edit } from '../src/capture/schema';

const dir = mkdtempSync(join(tmpdir(), 'lonoup-browser-'));
const downloadDir = join(dir, 'downloads');
mkdirSync(downloadDir);
const logoFile = join(dir, 'acceptance-logo.png');
const logo = Buffer.alloc(16 * 16 * 4);
for (let y = 2; y < 14; y++) {
  for (let x = 2; x < 14; x++) {
    const offset = (y * 16 + x) * 4;
    logo[offset] = 252;
    logo[offset + 2] = 212;
    logo[offset + 3] = 255;
  }
}
await sharp(logo, { raw: { width: 16, height: 16, channels: 4 } })
  .png()
  .toFile(logoFile);

const temporary = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
const port = temporary.port!;
await temporary.stop();
const base = 'http://127.0.0.1:' + port;
const repo = 'https://github.com/octocat/Spoon-Knife';

function start() {
  return Bun.spawn([process.execPath, './src/server/index.ts'], {
    env: { ...process.env, PORT: String(port), CAPTURE_DATA_DIR: join(dir, 'data') },
    stdout: 'inherit',
    stderr: 'inherit',
  });
}
async function ready(page: Page) {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(base + '/health').then(
        (response) => response.ok,
        () => false
      )
    ) {
      break;
    }
    await Bun.sleep(100);
  }
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#logo-position option'));
}
async function capture(page: Page, theme: string) {
  await page.$eval('#source-url', (element) => {
    (element as HTMLInputElement).value = '';
  });
  await page.type('#source-url', repo);
  await page.select('#capture-mode', 'auto');
  await page.select('#capture-theme', theme);
  const response = page.waitForResponse(
    (item) => item.url().endsWith('/api/v1/captures') && item.request().method() === 'POST',
    { timeout: 50000 }
  );
  await page.click('#capture-button');
  const result = await response;
  const record = await result.json();
  assert.equal(result.status(), 201, JSON.stringify(record));
  await page.waitForFunction(
    () => {
      const image = document.querySelector<HTMLImageElement>('#preview-image');
      return (
        !image?.hidden &&
        image?.naturalWidth &&
        document.querySelector('#canvas')?.getAttribute('aria-busy') === 'false'
      );
    },
    { timeout: 30000 }
  );
  assert.equal(record.mode, 'readme');
  assert.ok(record.height < 900 && record.width < 1280);
  return record as {
    id: string;
    originalUrl: string;
    width: number;
    height: number;
    editor: Edit;
  };
}

async function click(page: Page, selector: string) {
  try {
    await page.waitForSelector(selector, { visible: true, timeout: 7000 });
    await page.$eval(selector, (element) => element.scrollIntoView({ block: 'center' }));
    await page.locator(selector).setTimeout(10000).click();
  } catch (error) {
    const state = await page.evaluate(
      (target) => ({
        disabled: (document.querySelector(target) as HTMLButtonElement | null)?.disabled,
        dialogs: Array.from(document.querySelectorAll('dialog')).map(({ id, open }) => ({
          id,
          open,
        })),
        section: document.querySelector('[aria-current=page]')?.textContent?.trim(),
        editorDisabled: (document.getElementById('editor-controls') as HTMLFieldSetElement)
          .disabled,
      }),
      selector
    );
    throw new Error(
      'Browser acceptance could not click ' + selector + ' ' + JSON.stringify(state),
      { cause: error }
    );
  }
}

let server = start();
let browser: Browser | undefined;
try {
  browser = await puppeteer.launch({ args: [] });
  const page = await browser.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => {
    pageErrors.push(String(error));
    console.error('Browser page error:', error);
  });
  await page.setViewport({ width: 1365, height: 900 });
  await ready(page);
  await page.click('[data-view=brands]');
  await page.click('#new-brand');
  await page.type('#brand-name', 'Acceptance Brand');
  await (await page.$('input#brand-file'))!.uploadFile(logoFile);
  await page.click('#save-brand');
  await page.waitForFunction(() =>
    document.querySelector('#brand-list')?.textContent?.includes('Acceptance Brand')
  );
  await page.click('[data-view=capture]');

  const light = await capture(page, 'light');
  assert.ok(light.editor.brandId);
  assert.equal(
    await page.$eval('#editor-brand', (node) => (node as HTMLSelectElement).value),
    light.editor.brandId
  );
  const original = Buffer.from(await (await fetch(base + light.originalUrl)).arrayBuffer());
  const initialPreview = await page.$eval('#preview-image', async (node) =>
    Array.from(new Uint8Array(await (await fetch((node as HTMLImageElement).src)).arrayBuffer()))
  );
  const previewStats = await sharp(Buffer.from(initialPreview)).stats();
  const unbrandedStats = await sharp(original).stats();
  assert.notEqual(
    previewStats.channels[0]?.mean,
    unbrandedStats.channels[0]?.mean,
    'default logo changed image pixels'
  );

  await page.click('#toggle-editor');
  await page.waitForSelector('#toggle-editor[aria-expanded=true]');
  await page.click('#toggle-editor');
  await page.waitForSelector('#advanced-editor[hidden]');
  await page.click('#toggle-editor');
  await page.focus('#editor-tab-crop');
  await page.keyboard.press('ArrowRight');
  assert.equal(
    await page.$eval('[role=tab][aria-selected=true]', (tab) => tab.id),
    'editor-tab-background'
  );
  assert.equal(await page.$$eval('[role=tabpanel]:not([hidden])', (panels) => panels.length), 1);
  assert.equal(
    await page.$eval('#save-edit', (button) => (button as HTMLButtonElement).disabled),
    true
  );
  await page.keyboard.press('Home');
  await click(page, '#crop-ratio-options label:has(input[value="1:1"])');
  await click(page, '#crop-more > summary');
  await click(page, '#editor-tab-logo');
  await page.select('#logo-position', 'top-left');
  await page.evaluate(() => {
    for (const [id, value] of [
      ['zoom', '1.25'],
      ['crop-x', '.3'],
      ['logo-opacity', '.72'],
      ['logo-padding', '.08'],
      ['logo-size', '.3'],
    ] as const) {
      const field = document.getElementById(id) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLImageElement>('#preview-image');
    return (
      node?.naturalWidth &&
      node.naturalWidth === node.naturalHeight &&
      document.querySelector('#canvas')?.getAttribute('aria-busy') === 'false'
    );
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  const exported = page.waitForResponse((item) => item.url().endsWith('/export'));
  await page.click('#download');
  const fileResponse = await exported;
  assert.equal(fileResponse.status(), 200);
  const rendered = await page.$eval('#preview-image', async (node) =>
    Array.from(new Uint8Array(await (await fetch((node as HTMLImageElement).src)).arrayBuffer()))
  );
  const expected = Buffer.from(rendered);
  let downloaded: Buffer | undefined;
  for (let i = 0; i < 100; i++) {
    const file = readdirSync(downloadDir).find((name) => name.endsWith('.png'));
    if (file) {
      downloaded = readFileSync(join(downloadDir, file));
      if (downloaded.length >= expected.length) break;
    }
    await Bun.sleep(100);
  }
  assert.ok(downloaded?.length, 'Chromium downloaded a PNG');
  assert.deepEqual(downloaded, expected);

  await page.select('#ratio', '16:9');
  await click(page, '#editor-tab-export');
  await page.select('#format', 'jpeg');
  await page.click('#save-edit');
  await page.waitForFunction(
    () => document.querySelector('#edit-save-status')?.textContent === 'Edits saved to History.'
  );

  await page.select('#capture-mode', 'readme');
  await page.select('#capture-theme', 'dark');
  await page.select('#ratio', '4:3');
  await page.select('#format', 'webp');
  await page.click('#save-capture-defaults');
  await page.waitForFunction(
    () => document.querySelector('#status')?.textContent === 'Defaults saved for new captures.'
  );

  await page.click('[data-view=settings]');
  await page.select('#language', 'vi');
  await page.select('#appearance', 'dark');
  await page.select('#default-theme', 'dark');
  await page.click('#settings-form button');
  await page.waitForFunction(() => document.documentElement.lang === 'vi');
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await page.click('[data-view=capture]');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.ok(
    await page.$eval('#capture-download', (button) => {
      const icon = button.querySelector('svg[aria-hidden="true"]');
      return (
        !!icon?.getBoundingClientRect().width && button.textContent?.trim() !== 'Capture & download'
      );
    }),
    'the action icon stays visible after localization on mobile'
  );

  server.kill();
  await server.exited;
  server = start();
  await ready(page);
  await page.waitForFunction(
    () =>
      document.documentElement.lang === 'vi' &&
      document.documentElement.dataset.appearance === 'dark'
  );
  assert.equal(
    await page.$eval('#capture-mode', (node) => (node as HTMLSelectElement).value),
    'readme'
  );
  assert.equal(
    await page.$eval('#capture-theme', (node) => (node as HTMLSelectElement).value),
    'dark'
  );
  await page.click('[data-view=history]');
  await page.waitForSelector('#history-list article');
  await page.click('#history-list article button');
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLSelectElement>('#ratio')?.value === '16:9' &&
      document.querySelector<HTMLSelectElement>('#format')?.value === 'jpeg'
  );
  const dark = await capture(page, 'dark');
  assert.equal(dark.editor.ratio, '4:3');
  assert.equal(dark.editor.format, 'webp');
  assert.equal(dark.editor.overlay.position, 'top-left');
  const previewFits = await page.$eval('#preview-image', (image) => {
    const bounds = image.getBoundingClientRect();
    const canvas = image.parentElement!.getBoundingClientRect();
    return bounds.left >= canvas.left && bounds.right <= canvas.right;
  });
  assert.ok(previewFits, 'the complete original preview fits on mobile');
  assert.equal(
    dark.editor.brandId,
    light.editor.brandId,
    'same uploaded logo applied after restart'
  );
  const darkImage = Buffer.from(await (await fetch(base + dark.originalUrl)).arrayBuffer());
  const darkStats = await sharp(darkImage).stats();
  assert.ok(
    unbrandedStats.channels[0]!.mean - darkStats.channels[0]!.mean > 100,
    'GitHub light and dark screenshots differ in actual rendered pixels'
  );

  const crossOrigin = await fetch(base + '/api/v1/settings', {
    method: 'PATCH',
    body: '{}',
    headers: { 'content-type': 'application/json', origin: 'https://example.com' },
  });
  assert.equal(crossOrigin.status, 403);
  const blocked = await fetch(base + '/api/v1/captures', {
    method: 'POST',
    body: JSON.stringify({ url: 'http://127.0.0.1/' }),
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(blocked.status, 422);
  assert.deepEqual(await blocked.json(), { error: 'blocked_target' });
  const framed = await fetch(base + '/api/v1/captures', {
    method: 'POST',
    body: JSON.stringify({ url: repo, theme: 'light', readme: { top: 12, bottom: -7 } }),
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(framed.status, 201);
  assert.equal((await framed.json()).height, light.height - 19);
  await page.$eval('#source-url', (element) => {
    (element as HTMLInputElement).value = '';
  });
  await page.type('#source-url', 'https://github.com/octocat/octocat.github.io');
  await page.click('#capture-button');
  await page.waitForSelector('#fallback', { visible: true, timeout: 45000 });
  const overview = page.waitForResponse(
    (item) => item.url().endsWith('/api/v1/captures') && item.request().method() === 'POST',
    { timeout: 45000 }
  );
  await page.click('#overview-button');
  const overviewResponse = await overview;
  assert.equal(overviewResponse.status(), 201);
  assert.equal((await overviewResponse.json()).mode, 'overview');
  assert.deepEqual(pageErrors, []);

  await page.setViewport({ width: 1365, height: 900 });
  // Leaving mobile emulation can reload Chromium's document.
  await page.waitForSelector('#logo-position option');
  await click(page, '[data-view=history]');
  await click(page, '#history-list article button');

  await click(page, '[data-view=brands]');
  await click(page, '#brand-list article button');
  await page.type('#extra-logo-name', 'Alternate');
  await (await page.$('input#extra-logo-file'))!.uploadFile(logoFile);
  await click(page, '#add-logo');
  await page.waitForFunction(() =>
    document.querySelector('#logo-list')?.textContent?.includes('Alternate')
  );
  await click(page, '#cancel-brand');
  await click(page, '[data-view=capture]');
  if (await page.$eval('#advanced-editor', (node) => (node as HTMLElement).hidden)) {
    await click(page, '#toggle-editor');
  }
  await click(page, '#editor-tab-logo');
  await page.select('#editor-brand', dark.editor.brandId!);
  await page.waitForSelector('#editor-logo option:nth-child(2)');
  const alternate = await page.$eval(
    '#editor-logo',
    (node) => (node as HTMLSelectElement).options[1]!.value
  );
  await page.select('#editor-logo', alternate);
  await click(page, '#drag-logo');
  await page.waitForSelector('#canvas[aria-busy=false] #preview-image:not([hidden])');
  await page.$eval('#preview-image', (image) => image.scrollIntoView({ block: 'center' }));
  const imageBox = await (await page.$('#preview-image'))!.boundingBox();
  assert.ok(imageBox);
  await page.mouse.move(imageBox.x + imageBox.width * 0.4, imageBox.y + imageBox.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(imageBox.x + imageBox.width * 0.6, imageBox.y + imageBox.height * 0.6);
  await page.mouse.up();
  assert.equal(
    await page.$eval('#logo-position', (node) => (node as HTMLSelectElement).value),
    'custom'
  );
  await click(page, '#drag-logo');
  await page.select('#ratio', '1:1');
  await page.select('#logo-position', 'top-left');
  await page.select('#format', 'png');
  await page.waitForSelector('#canvas[aria-busy=false]');
  await click(page, '#editor-tab-background');
  await click(page, '[data-style=browserShowcase]');
  await page.waitForSelector('#canvas[aria-busy=false]');
  assert.equal(
    await page.$eval('#composer-card-style', (node) => (node as HTMLSelectElement).value),
    'browser'
  );
  const showcasePreview = await page.$eval('#preview-image', async (node) =>
    Array.from(new Uint8Array(await (await fetch((node as HTMLImageElement).src)).arrayBuffer()))
  );
  const showcaseDownload = page.waitForResponse((response) => response.url().endsWith('/export'));
  await click(page, '#download');
  const showcaseResponse = await showcaseDownload;
  assert.equal(showcaseResponse.status(), 200);
  const showcaseFilename = showcaseResponse
    .headers()
    ['content-disposition']?.match(/filename="([^"]+)"/)?.[1];
  assert.ok(showcaseFilename);
  for (let i = 0; i < 100 && !readdirSync(downloadDir).includes(showcaseFilename); i++) {
    await Bun.sleep(100);
  }
  assert.deepEqual(readFileSync(join(downloadDir, showcaseFilename)), Buffer.from(showcasePreview));
  await click(page, '[data-style=storyVertical]');
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('#preview-image');
    return image?.naturalWidth && image.naturalWidth * 16 === image.naturalHeight * 9;
  });
  await click(page, '[data-style=socialDark]');
  const swatch = '#composer-background-color + .color-swatch';
  await click(page, swatch);
  await page.waitForSelector('#editor-color-picker:popover-open');
  await page.keyboard.type('#043c29');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#canvas[aria-busy=false]');
  assert.equal(await page.$eval(swatch, (element) => element.textContent?.trim()), '#043C29');
  const expectedColor = await page.$eval('#preview-image', (element) => {
    const image = element as HTMLImageElement;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  });
  assert.deepEqual(expectedColor, [4, 60, 41, 255]);
  await click(page, '#editor-tab-frame');
  await click(page, '#frame-more > summary');
  assert.equal(
    await page.$eval('.editor-scroll', (node) => node.clientHeight < node.scrollHeight),
    true
  );
  await click(page, '#editor-tab-background');
  assert.equal(await page.$eval(swatch, (element) => element.textContent?.trim()), '#043C29');
  for (const width of [768, 390, 320]) {
    await page.setViewport({ width, height: 844 });
    await click(page, swatch);
    const bounds = await page.$eval('#editor-color-picker', (element) => {
      const { top, left, right, bottom } = element.getBoundingClientRect();
      return { fits: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight };
    });
    assert.ok(bounds.fits, 'color popover fits width ' + width);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'no horizontal overflow at width ' + width
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('#editor-color-picker:not(:popover-open)');
  }
  await page.setViewport({ width: 1365, height: 900 });
  await page.select('#composer-background-type', 'transparent');
  await page.waitForSelector('#composer-background-color + .color-swatch', { hidden: true });
  assert.equal(
    await page.$eval('#background-more', (element) => element.hasAttribute('hidden')),
    true
  );
  await page.select('#composer-background-type', 'image');
  await page.waitForSelector('#background-file', { visible: true });
  const uploadedBackground = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/backgrounds') && response.request().method() === 'POST'
  );
  await (await page.$('input#background-file'))!.uploadFile(logoFile);
  const backgroundResponse = await uploadedBackground;
  assert.equal(backgroundResponse.status(), 201, await backgroundResponse.text());
  const backgroundAsset = (await backgroundResponse.json()) as { id: string };
  await page.waitForFunction(
    (id) => document.querySelector<HTMLSelectElement>('#background-asset')?.value === id,
    {},
    backgroundAsset.id
  );
  for (const [bytes, expected] of [
    [new Uint8Array([1, 2, 3]), 422],
    [new Uint8Array(8 * 1024 * 1024 + 1), 413],
  ] as const) {
    const form = new FormData();
    form.set('name', 'Rejected background');
    form.set('image', new File([bytes], 'invalid.png', { type: 'image/png' }));
    const rejected = await fetch(base + '/api/v1/backgrounds', { method: 'POST', body: form });
    assert.equal(rejected.status, expected);
  }
  await click(page, '#editor-tab-export');
  await page.waitForSelector('#canvas[aria-busy=false]');
  await click(page, '#manage-preset');
  await page.waitForSelector('#preset-dialog[open]', { timeout: 7000 });
  await page.type('#preset-name', 'Release preset');
  await click(page, '#create-preset');
  await page.waitForFunction(
    () => !document.querySelector<HTMLDialogElement>('#preset-dialog')?.open
  );
  const presetId = await page.$eval('#editor-preset', (node) => (node as HTMLSelectElement).value);
  assert.ok(presetId);
  await page.select('#ratio', '16:9');
  await page.select('#logo-position', 'top-right');
  await click(page, '#editor-tab-export');
  await page.waitForSelector('#canvas[aria-busy=false]');
  await click(page, '#manage-preset');
  await page.waitForSelector('#preset-dialog[open]', { timeout: 7000 });
  await click(page, '#update-preset');
  await page.waitForFunction(
    () => !document.querySelector<HTMLDialogElement>('#preset-dialog')?.open
  );
  await page.select('#ratio', '1:1');
  assert.equal(
    await page.$eval('#logo-position', (node) => (node as HTMLSelectElement).value),
    'top-left'
  );

  await click(page, '[data-view=settings]');
  await page.select('#language', 'en');
  await page.select('#default-preset', presetId);
  await click(page, '#settings-form button');
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await click(page, '[data-view=capture]');
  await page.$eval('#source-url', (node) => {
    (node as HTMLInputElement).value = 'https://github.com/sindresorhus/awesome';
  });
  await page.select('#capture-mode', 'auto');
  await click(page, '#readme-options > summary');
  await page.$eval('#readme-height', (node) => {
    (node as HTMLInputElement).value = '240';
  });
  await click(page, '#readme-header');
  await click(page, '#readme-section');
  const quickResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/captures') && response.request().method() === 'POST'
  );
  const quickDownload = page.waitForResponse((response) => response.url().endsWith('/export'));
  await click(page, '#capture-download');
  const [quick, downloadResponse] = await Promise.all([quickResponse, quickDownload]);
  assert.equal(quick.status(), 201, await quick.text());
  assert.equal(downloadResponse.status(), 200);
  const quickCapture = (await quick.json()) as ReturnType<CaptureStore['capture']>;
  assert.ok(quickCapture.height <= 240);
  assert.equal(quickCapture.mode, 'readme');
  assert.equal(quickCapture.editor.brandId, dark.editor.brandId);
  assert.equal(quickCapture.editor.logoId, alternate);
  assert.equal(quickCapture.editor.ratio, '16:9');
  assert.equal(quickCapture.editor.canvas?.ratio, '1:1');
  assert.equal(quickCapture.editor.background?.imageAssetId, backgroundAsset.id);
  const quickFilename = downloadResponse
    .headers()
    ['content-disposition']?.match(/filename="([^"]+)"/)?.[1];
  assert.match(quickFilename ?? '', /^sindresorhus-awesome-readme-dark-.*[.]png$/);
  await page.waitForFunction(
    () => document.querySelector('#status')?.textContent === 'Download started.'
  );
  for (
    let i = 0;
    i < 50 && !(quickFilename && readdirSync(downloadDir).includes(quickFilename));
    i++
  ) {
    await Bun.sleep(100);
  }
  assert.ok(
    quickFilename && readdirSync(downloadDir).includes(quickFilename),
    'quick download reached the browser download directory'
  );

  const composedPreview = await fetch(base + '/api/v1/captures/' + quickCapture.id + '/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(quickCapture.editor),
  });
  assert.equal(composedPreview.status, 200);
  assert.deepEqual(
    Buffer.from(await composedPreview.arrayBuffer()),
    readFileSync(join(downloadDir, quickFilename!))
  );
  const usedBackground = await fetch(base + '/api/v1/backgrounds/' + backgroundAsset.id, {
    method: 'DELETE',
  });
  assert.equal(usedBackground.status, 409);

  await browser
    .defaultBrowserContext()
    .overridePermissions(base, ['clipboard-read', 'clipboard-sanitized-write']);
  await click(page, '#copy-image');
  await page.waitForFunction(
    () => document.querySelector('#status')?.textContent === 'Image copied.'
  );
  const clipboard = await page.evaluate(async () => {
    const item = (await navigator.clipboard.read()).find((item) =>
      item.types.includes('image/png')
    );
    return item
      ? Array.from(new Uint8Array(await (await item.getType('image/png')).arrayBuffer()))
      : [];
  });
  const copied = await sharp(Buffer.from(clipboard)).metadata();
  assert.equal(copied.format, 'png');
  const renderedQuick = await sharp(readFileSync(join(downloadDir, quickFilename!))).metadata();
  assert.equal(copied.width, renderedQuick.width);
  assert.equal(copied.height, renderedQuick.height);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: () =>
          Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError')),
      },
    });
  });
  const fallbackFile = join(downloadDir, quickFilename!);
  rmSync(fallbackFile);
  await click(page, '#copy-image');
  await page.waitForFunction(
    () =>
      document.querySelector('#status')?.textContent === 'Clipboard unavailable. Image downloaded.'
  );
  for (let i = 0; i < 100 && !readdirSync(downloadDir).includes(quickFilename!); i++) {
    await Bun.sleep(100);
  }
  assert.equal((await sharp(readFileSync(fallbackFile)).metadata()).format, 'png');

  if (await page.$eval('#advanced-editor', (node) => (node as HTMLElement).hidden)) {
    await click(page, '#toggle-editor');
  }
  await click(page, '#editor-tab-crop');
  await page.focus('#composer-canvas-padding');
  await page.keyboard.press('End');
  await page.waitForSelector('#canvas[aria-busy=false]');
  await click(page, '#save-edit');
  await page.waitForFunction(
    () => document.querySelector('#edit-save-status')?.textContent === 'Edits saved to History.'
  );
  const saved = (await (
    await fetch(base + '/api/v1/captures/' + quickCapture.id)
  ).json()) as ReturnType<CaptureStore['capture']>;
  assert.equal(saved.editor.canvas?.padding, 0.35, 'Save edits keeps the new canvas padding');

  const adjustedQuick = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/captures') && response.request().method() === 'POST'
  );
  const adjustedDownload = page.waitForResponse((response) => response.url().endsWith('/export'));
  await click(page, '#capture-download');
  const [adjustedRecord, adjustedExport] = await Promise.all([adjustedQuick, adjustedDownload]);
  assert.equal(adjustedRecord.status(), 201);
  assert.equal(adjustedExport.status(), 200);
  const adjusted = (await adjustedRecord.json()) as ReturnType<CaptureStore['capture']>;
  assert.equal(
    adjusted.editor.canvas?.padding,
    0.35,
    'Capture and download keeps the edited padding'
  );
  const adjustedPreview = await fetch(base + '/api/v1/captures/' + adjusted.id + '/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(adjusted.editor),
  });
  assert.equal(adjustedPreview.status, 200);
  const adjustedFilename = adjustedExport
    .headers()
    ['content-disposition']?.match(/filename="([^"]+)"/)?.[1];
  assert.ok(adjustedFilename);
  for (let i = 0; i < 100 && !readdirSync(downloadDir).includes(adjustedFilename); i++) {
    await Bun.sleep(100);
  }
  assert.deepEqual(
    readFileSync(join(downloadDir, adjustedFilename)),
    Buffer.from(await adjustedPreview.arrayBuffer())
  );
  await page.waitForSelector('#canvas[aria-busy=false]');

  await page.evaluate(async (url) => {
    Reflect.deleteProperty(navigator, 'clipboard');
    await navigator.clipboard.writeText(url);
  }, repo);
  await click(page, '#paste-url');
  await page.waitForFunction(
    (url) => document.querySelector<HTMLInputElement>('#source-url')?.value === url,
    {},
    repo
  );
  const again = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/captures') && response.request().method() === 'POST'
  );
  await click(page, '#capture-again');
  const repeated = await again;
  assert.equal(repeated.status(), 201, await repeated.text());
  const repeatRecord = await repeated.json();
  assert.equal(repeatRecord.url, quickCapture.url);
  assert.equal(repeatRecord.height, quickCapture.height);
  assert.equal(repeatRecord.editor.canvas?.padding, 0.35);

  await click(page, '[data-view=batch]');
  await page.select('#batch-preset', presetId);
  await page.select('#batch-theme', 'light');
  await page.type(
    '#batch-urls',
    [
      repo,
      repo.toLowerCase() + '/blob/main/README.md',
      'invalid',
      'https://github.com/sindresorhus/awesome',
      'https://github.com/octocat/octocat.github.io',
    ].join('\n')
  );
  await click(page, '#batch-start');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('#batch-list [data-state=complete]').length === 2 &&
      document.querySelectorAll('#batch-list [data-state=failed]').length === 1,
    { timeout: 65000 }
  );
  const batch = (await (await fetch(base + '/api/v1/batches')).json()) as BatchRecord;
  assert.equal(batch.duplicates, 1);
  assert.equal(batch.items.filter((item) => item.state === 'invalid').length, 1);
  assert.equal(batch.items[0]?.capture?.editor.logoId, alternate);
  for (const item of batch.items) {
    if (!item.capture) continue;
    assert.equal(item.capture.editor.canvas?.ratio, '1:1');
    assert.equal(item.capture.editor.background?.imageAssetId, backgroundAsset.id);
  }
  assert.match(batch.items[0]?.capture?.url ?? '', /Spoon-Knife$/);
  const retry = page.waitForResponse((response) => response.url().endsWith('/retry'));
  await click(page, '#batch-list [data-action=batchRetry]');
  assert.equal((await retry).status(), 200);
  await page.waitForFunction(() => document.querySelector('#batch-list [data-state=failed]'));
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('#batch-zip')?.disabled
  );
  const zip = page.waitForResponse((response) => response.url().endsWith('/zip'));
  await click(page, '#batch-zip');
  const zipResponse = await zip;
  assert.equal(zipResponse.status(), 200);
  const zipFilename = 'lonoup-batch-' + batch.id.slice(0, 8) + '.zip';
  for (let i = 0; i < 100 && !readdirSync(downloadDir).includes(zipFilename); i++) {
    await Bun.sleep(100);
  }
  assert.ok(
    readdirSync(downloadDir).includes(zipFilename),
    'Chromium downloaded the batch archive'
  );
  const entries = unzipSync(readFileSync(join(downloadDir, zipFilename)));
  assert.equal(Object.keys(entries).length, 2);
  assert.ok(Object.keys(entries).some((name) => name.startsWith('octocat-spoon-knife-')));
  for (const image of Object.values(entries)) {
    const info = await sharp(image).metadata();
    assert.equal(info.format, 'png');
    assert.equal(info.width, info.height);
  }
  const single = page.waitForResponse((response) => response.url().endsWith('/export'));
  await click(page, '#batch-list [data-action=download]');
  assert.equal((await single).status(), 200);
  await click(page, '#batch-list [data-action=preview]');
  await page.waitForFunction(() => !document.getElementById('capture')?.hidden);
  await click(page, '[data-view=history]');
  await page.waitForSelector('#history-list .history-thumbnail.loaded');
  const batchIds = batch.items.flatMap((item) => item.capture?.id ?? []);
  const records = (await (await fetch(base + '/api/v1/captures')).json()) as { id: string }[];
  assert.ok(batchIds.every((id) => records.some((record) => id === record.id)));
  assert.deepEqual(pageErrors, []);

  const agent = new Client({ name: 'capture-acceptance', version: '1.0.0' });
  let exportPath: string | undefined;
  try {
    await agent.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/agent/mcp.ts'],
        env: { CAPTURE_MCP_PORT: String(port) },
      })
    );
    const { tools } = await agent.listTools();
    assert.ok(tools.some((tool) => tool.name === 'list_presets'));
    const presets = await agent.callTool({ name: 'list_presets', arguments: {} });
    assert.ok(
      (presets.structuredContent as { presets: { id: string }[] }).presets.some(
        (item) => item.id === presetId
      )
    );
    const unknown = await agent.callTool({
      name: 'capture_image',
      arguments: { url: repo, unexpected: true },
    });
    assert.equal(unknown.isError, true);
    const rejected = await agent.callTool({
      name: 'capture_image',
      arguments: { url: 'http://127.0.0.1/' },
    });
    assert.equal(rejected.isError, true);
    assert.equal(
      (rejected.structuredContent as { error: { code: string } }).error.code,
      'blocked_target'
    );
    const captured = await agent.callTool({
      name: 'capture_image',
      arguments: {
        url: repo,
        mode: 'readme',
        theme: 'dark',
        brandId: dark.editor.brandId,
        presetId,
      },
    });
    assert.ok(!captured.isError, JSON.stringify(captured.content));
    const { capture } = captured.structuredContent as { capture: { id: string; editor: Edit } };
    assert.equal(capture.editor.brandId, dark.editor.brandId);
    assert.equal(capture.editor.logoId, alternate);
    const exported = await agent.callTool({
      name: 'export_capture',
      arguments: {
        captureId: capture.id,
        ratio: '1:1',
        format: 'webp',
        presetId,
        canvas: { ratio: '4:5' },
        background: { blur: 6 },
        card: { shadow: 0.2 },
      },
    });
    assert.ok(!exported.isError, JSON.stringify(exported.content));
    exportPath = (exported.structuredContent as { path: string }).path;
    const info = await sharp(readFileSync(exportPath)).metadata();
    assert.equal(info.format, 'webp');
    assert.equal(info.width * 5, info.height * 4);
    assert.match(exportPath, /octocat-spoon-knife-.*[.]webp$/);
    const saved = await (await fetch(base + '/api/v1/captures/' + capture.id)).json();
    assert.equal(saved.editor.overlay.position, 'top-left');
    assert.equal(saved.editor.background.imageAssetId, backgroundAsset.id);
    assert.equal(saved.editor.background.blur, 6);
    assert.equal(saved.editor.card.shadow, 0.2);
  } finally {
    await agent.close();
    if (exportPath) rmSync(exportPath, { force: true });
  }
  console.log(
    'Browser acceptance passed: Quick Capture, GitHub themes and framing, presets and logos, PNG clipboard and fallback, Batch and ZIP, preview parity, history, mobile, request boundaries and MCP.'
  );
} finally {
  try {
    await browser?.close();
  } finally {
    server.kill();
    await server.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}
