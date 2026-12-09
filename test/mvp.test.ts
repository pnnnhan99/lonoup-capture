import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { HTTPRequest, Page } from 'puppeteer';
import sharp from 'sharp';
import { publicAddress, repositoryUrl, targetUrl } from '../src/capture/input';
import { controlNetwork, pinPublicAddresses, resolvePublic } from '../src/capture/network';
import { cropGeometry, normalizeLogo, renderImage } from '../src/capture/images';
import { defaultOverlay, edit, formats, ratios } from '../src/capture/schema';
import { BatchQueue } from '../src/capture/batch';
import { readmeOptions } from '../src/capture/schema';
import { readmeClip } from '../src/capture/service';
import { CaptureStore } from '../src/capture/store';

test('README captures include both margins within the page edges', () => {
  expect(readmeClip({ left: 56.5, right: 300.5, top: 12, bottom: 110 }, 400)).toEqual({
    x: 24,
    y: 12,
    width: 285,
    height: 98,
  });
  expect(readmeClip({ left: 8, right: 300, top: 12, bottom: 110 }, 304)).toEqual({
    x: 0,
    y: 12,
    width: 304,
    height: 98,
  });
});

test('public URL policy handles IPv4, IPv6 and GitHub repository normalization', async () => {
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fc00::5',
    '2001:db8::1',
    'ff02::1',
  ]) {
    expect(publicAddress(address)).toBe(false);
  }
  expect(publicAddress('8.8.8.8')).toBe(true);
  expect(publicAddress('2606:4700::1111')).toBe(true);
  expect(() => targetUrl('file:///tmp/sample')).toThrow('invalid_url');
  expect(() => targetUrl('http://127.0.0.1')).toThrow('blocked_target');
  expect(() => targetUrl('http://localhost')).toThrow('blocked_target');
  expect(() => targetUrl('https://foo:bar@github.com')).toThrow('invalid_url');
  await expect(resolvePublic('localhost')).rejects.toThrow('blocked_target');
  expect(
    repositoryUrl(
      targetUrl('https://www.github.com/octocat/Spoon-Knife.git/blob/main/README.md?q=1')
    )?.href
  ).toBe('https://github.com/octocat/Spoon-Knife');
  expect(repositoryUrl(targetUrl('https://github.com/topics/typescript'))).toBeNull();
});

test('a capture reuses its first verified DNS answer for every request to a host', async () => {
  let calls = 0;
  const resolve = async () => {
    calls++;
    if (calls > 1) throw new Error('blocked_target');
    return ['8.8.8.8'];
  };
  const pinned = pinPublicAddresses(resolve);
  const first = pinned('example.com');
  expect(pinned('example.com')).toBe(first);
  expect(await first).toEqual(['8.8.8.8']);
  expect(await pinned('example.com')).toEqual(['8.8.8.8']);
  expect(calls).toBe(1);
  await expect(pinPublicAddresses(resolve)('example.com')).rejects.toThrow('blocked_target');
});

test('browser request guard blocks private redirects and subresources before transport', async () => {
  const frame = {};
  let handle: (request: HTTPRequest) => void = () => undefined;
  const page = {
    on(_event: string, handler: typeof handle) {
      handle = handler;
    },
    mainFrame: () => frame,
    setBypassServiceWorker: () => Promise.resolve(),
    setRequestInterception: () => Promise.resolve(),
  } as unknown as Page;
  const lifetime = new AbortController();
  const guard = await controlNetwork(page, lifetime.signal);
  async function blocked(url: string, main: boolean, redirected = false) {
    const outcome = Promise.withResolvers<string>();
    handle({
      url: () => url,
      isNavigationRequest: () => main,
      frame: () => frame,
      method: () => 'GET',
      resourceType: () => (main ? 'document' : 'image'),
      redirectChain: () => (redirected ? [{}] : []),
      isInterceptResolutionHandled: () => false,
      abort: (reason: string) => {
        outcome.resolve(reason);
      },
      respond: () => {
        outcome.resolve('unexpected response');
      },
    } as unknown as HTTPRequest);
    expect(await outcome.promise).toBe('blockedbyclient');
  }
  await blocked('http://127.0.0.1/', true, true);
  expect(guard.error()?.code).toBe('blocked_target');
  await blocked('http://169.254.169.254/', false);
  await blocked('http://[::1]/', false);
  lifetime.abort();
  await blocked('http://8.8.8.8/', true);
  expect(guard.error()?.code).toBe('capture_timeout');
});

async function fixtureLogo() {
  return sharp(Buffer.from([0, 0, 0, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0]), {
    raw: { width: 2, height: 2, channels: 4 },
  })
    .png()
    .toBuffer();
}

test('Sharp validates uploads and renders every crop ratio and export format', async () => {
  const logo = await normalizeLogo(await fixtureLogo());
  await expect(normalizeLogo(Buffer.from('<svg />'))).rejects.toThrow('invalid_logo');
  await expect(normalizeLogo(new Uint8Array(4 * 1024 * 1024 + 1))).rejects.toThrow(
    'upload_too_large'
  );
  const original = await sharp({
    create: { width: 480, height: 320, channels: 3, background: '#112233' },
  })
    .png()
    .toBuffer();

  for (const ratio of ratios) {
    const configuration = edit({ ratio, zoom: 1.2, x: 1, y: 1 });
    const crop = cropGeometry(480, 320, configuration);
    const result = await sharp(await renderImage(original, null, configuration, false)).metadata();
    expect([result.width, result.height]).toEqual([crop.width, crop.height]);
    if (ratio !== 'original') {
      const [w, h] = ratio.split(':').map(Number);
      expect(result.width * h!).toBe(result.height * w!);
    }
  }
  for (const format of formats) {
    const configuration = edit({
      format,
      ratio: '1:1',
      overlay: { position: 'top-left', size: 0.25, opacity: 0.6, padding: 0.1 },
    });
    const preview = await renderImage(original, logo, configuration, true);
    const file = await renderImage(original, logo, configuration, false);
    const info = await sharp(file).metadata();
    expect(info.format).toBe(format);
    expect(info.width).toBe(320);
    expect(info.height).toBe(320);
    if (format === 'png') {
      expect(file.equals(preview)).toBe(true);
      const marked = await sharp(file)
        .extract({ left: 100, top: 42, width: 1, height: 1 })
        .raw()
        .toBuffer();
      expect(marked[1]).toBeGreaterThan(80);
      expect(marked[1]).toBeLessThan(210);
    }
  }
});

test('SQLite store persists logo, defaults and edits and collects owned files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lonoup-store-'));
  let store = new CaptureStore(directory);
  try {
    const logo = await fixtureLogo();
    const brand = store.createBrand('Example', logo, defaultOverlay);
    expect(store.settings().defaultBrandId).toBe(brand.id);
    const item = store.addCapture(
      {
        url: 'https://example.com/',
        title: 'Example',
        mode: 'viewport',
        theme: 'dark',
        width: 2,
        height: 2,
      },
      logo
    );
    store.saveEdit(item.id, edit({ brandId: brand.id, ratio: '1:1' }));
    store.close();
    store = new CaptureStore(directory);
    expect(store.logo(brand.id).equals(logo)).toBe(true);
    expect(store.captures()[0]?.editor).toMatchObject({ brandId: brand.id, ratio: '1:1' });
    store.deleteCapture(item.id);
    expect(() => store.original(item.id)).toThrow('capture_missing');
    store.deleteBrand(brand.id);
    expect(store.settings().defaultBrandId).toBeNull();
    expect(readdirSync(join(directory, 'assets'))).toEqual([]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('batch queues one capture at a time, deduplicates, cancels pending and retries failures', async () => {
  type Capture = ReturnType<CaptureStore['capture']>;
  const pending = Promise.withResolvers<Capture>();
  const retry = Promise.withResolvers<Capture>();
  const third = Promise.withResolvers<Capture>();
  const visited: string[] = [];
  const queue = new BatchQueue((url) => {
    visited.push(url);
    return [pending, retry, third][visited.length - 1]!.promise;
  });
  const config = {
    mode: 'auto',
    theme: 'light',
    readme: readmeOptions({}),
    edit: edit({}),
  } as const;
  expect(() => queue.start(Array(11).fill('https://example.com/'), config)).toThrow('batch_limit');
  const repo = 'https://github.com/octocat/Spoon-Knife';
  const batch = queue.start(
    [
      repo,
      repo.toLowerCase() + '/blob/main/README.md',
      'http://127.0.0.1/',
      'https://example.com/',
    ],
    config
  );
  expect(batch.duplicates).toBe(1);
  expect(batch.items.map((item) => item.state)).toEqual(['running', 'invalid', 'pending']);
  expect(visited).toEqual([repo]);
  expect(() => queue.start([repo], config)).toThrow('batch_busy');
  queue.cancel(batch.id);
  pending.reject(new Error('Synthetic capture failure'));
  await Bun.sleep(0);
  expect(batch.active).toBe(false);
  expect(batch.items.map((item) => item.state)).toEqual(['failed', 'invalid', 'cancelled']);
  expect(() => queue.retry(batch.id, 2)).toThrow('batch_retry_unavailable');
  queue.retry(batch.id, 0);
  expect(batch.items[0]?.state).toBe('running');
  retry.resolve({ id: 'fixture' } as Capture);
  await Bun.sleep(0);
  expect(batch.items[0]?.state).toBe('complete');
  expect(visited).toEqual([repo, repo]);
  const sequential = queue.start([repo], config);
  third.resolve({ id: 'fixture2' } as Capture);
  await Bun.sleep(0);
  expect(sequential.items[0]?.capture?.id).toBe('fixture2');
  await queue.close();
});

test('named presets retain ratio watermarks and logo ownership across restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'capture-presets-'));
  let store = new CaptureStore(directory);
  try {
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#0000' } })
      .png()
      .toBuffer();
    const brand = store.createBrand('Primary', png, defaultOverlay);
    const other = store.createBrand('Other', png, defaultOverlay);
    const { id: logoId } = store.addLogo(brand.id, 'Alternate', png).logos[0]!;
    const config = edit({
      brandId: brand.id,
      logoId,
      ratio: '4:3',
      overlay: { position: 'top-left' },
    });
    const preset = store.savePreset(undefined, 'Social', config, {
      '4:3': config.overlay,
      '1:1': { ...defaultOverlay, position: 'custom', x: 0.25, y: 0.75 },
    });
    store.updateSettings({ defaultPresetId: preset.id });
    expect(() => store.logo(other.id, logoId)).toThrow('logo_missing');
    expect(() => store.savePreset(undefined, 'social', config, {})).toThrow('preset_name_taken');
    store.close();
    store = new CaptureStore(directory);
    expect(store.settings().defaultPresetId).toBe(preset.id);
    expect(store.initialEdit()).toMatchObject({ brandId: brand.id, logoId, ratio: '4:3' });
    expect(store.initialEdit(undefined, preset.id, '1:1').overlay).toMatchObject({
      position: 'custom',
      x: 0.25,
      y: 0.75,
    });
    expect(store.initialEdit(other.id, preset.id).logoId).toBeUndefined();
    store.deleteLogo(brand.id, logoId);
    expect(store.initialEdit().logoId).toBeUndefined();
    store.deletePreset(preset.id);
    expect(store.settings().defaultPresetId).toBeNull();
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('README framing accepts bounded integer pixel offsets and rejects unsupported options', () => {
  expect(readmeOptions({ top: -20, bottom: 10, header: true })).toMatchObject({
    top: -20,
    bottom: 10,
    height: 10000,
    header: true,
    section: false,
  });
  for (const input of [
    { height: 1 },
    { height: 10001 },
    { top: 1.5 },
    { bottom: -513 },
    { section: 'yes' },
    { title: true },
  ]) {
    expect(() => readmeOptions(input)).toThrow('invalid_fields');
  }
});
