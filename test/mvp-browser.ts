import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import puppeteer, { type Browser, type Page } from 'puppeteer';
import sharp from 'sharp';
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

let server = start();
let browser: Browser | undefined;
try {
  browser = await puppeteer.launch({ args: [] });
  const page = await browser.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => {
    pageErrors.push(String(error));
  });
  await page.setViewport({ width: 1365, height: 900 });
  await ready(page);
  await page.click('[data-view=brands]');
  await page.click('#new-brand');
  await page.type('#brand-name', 'Acceptance Brand');
  await (await page.$('input[type=file]'))!.uploadFile(logoFile);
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

  await page.click('#advanced-editor > summary');
  await page.select('#ratio', '1:1');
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
    assert.ok(tools.some((tool) => tool.name === 'export_capture'));
    const rejected = await agent.callTool({
      name: 'capture_image',
      arguments: { url: 'http://127.0.0.1/' },
    });
    assert.equal(rejected.isError, true);
    assert.match(JSON.stringify(rejected.content), /blocked_target/);
    const captured = await agent.callTool({
      name: 'capture_image',
      arguments: { url: repo, mode: 'readme', theme: 'dark' },
    });
    assert.ok(!captured.isError, JSON.stringify(captured.content));
    const { capture } = captured.structuredContent as { capture: { id: string; editor: Edit } };
    assert.equal(capture.editor.brandId, dark.editor.brandId);
    const exported = await agent.callTool({
      name: 'export_capture',
      arguments: { captureId: capture.id, ratio: '1:1', format: 'webp' },
    });
    assert.ok(!exported.isError, JSON.stringify(exported.content));
    exportPath = (exported.structuredContent as { path: string }).path;
    const info = await sharp(readFileSync(exportPath)).metadata();
    assert.equal(info.format, 'webp');
    assert.equal(info.width, info.height);
  } finally {
    await agent.close();
    if (exportPath) rmSync(exportPath, { force: true });
  }
  console.log(
    'Browser acceptance passed: real GitHub themes, brand reuse after restart, crop and download parity, history, mobile, localization, request boundary, and MCP capture and export.'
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
