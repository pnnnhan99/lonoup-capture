import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { CaptureStore } from '../src/capture/store';
import { edit } from '../src/capture/schema';
import { normalizeBackground, MAX_BACKGROUND_UPLOAD } from '../src/capture/composer';
import { renderImage } from '../src/capture/images';
import { composerInput } from '../src/capture/composer-schema';

const screenshot = await sharp({
  create: { width: 160, height: 100, channels: 3, background: '#203060' },
})
  .png()
  .toBuffer();

async function pixel(bytes: Buffer, x: number, y: number) {
  const { data } = await sharp(bytes)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

test('composer produces solid and directional gradient backgrounds and preserves the original pipeline', async () => {
  expect(await renderImage(screenshot, null, edit({}), false)).toEqual(screenshot);
  const canvas = { ratio: '1:1', padding: 0.15 };
  const solid = edit({ canvas, background: { type: 'solid', color: '#ff0000', opacity: 0.5 } });
  const preview = await renderImage(screenshot, null, solid, true);
  expect(await renderImage(screenshot, null, solid, false)).toEqual(preview);
  expect(await pixel(preview, 2, 2)).toEqual([255, 0, 0, 128]);
  const { width, height } = await sharp(preview).metadata();
  expect(width).toBe(height);
  expect(await pixel(preview, Math.floor(width / 2), Math.floor(height / 2))).toEqual([
    32, 48, 96, 255,
  ]);

  const gradient = edit({
    canvas,
    background: { type: 'gradient', gradient: { from: '#ff0000', to: '#0000ff', angle: 90 } },
  });
  const output = await renderImage(screenshot, null, gradient, false);
  expect((await pixel(output, 2, 2))[0]).toBeGreaterThan(240);
  expect((await pixel(output, width - 3, 2))[2]).toBeGreaterThan(240);
});

test('card offsets can use the canvas padding when the card fills the inner area', async () => {
  const render = (offsetX: number, offsetY: number) =>
    renderImage(
      screenshot,
      null,
      edit({
        canvas: { ratio: '1:1', padding: 0.1 },
        card: { fit: 'cover', padding: 0, radius: 0, shadow: 0, offsetX, offsetY },
      }),
      false
    );
  const centered = await render(0, 0);
  const { width, height } = await sharp(centered).metadata();
  const x = Math.floor(width / 2);
  const y = Math.floor(height / 2);
  expect((await pixel(centered, x, 0))[3]).toBe(0);
  expect((await pixel(centered, x, height - 1))[3]).toBe(0);

  const topLeft = await render(-0.5, -0.5);
  expect((await pixel(topLeft, x, 0))[3]).toBe(255);
  expect((await pixel(topLeft, 0, y))[3]).toBe(255);
  expect((await pixel(topLeft, x, height - 1))[3]).toBe(0);

  const bottomRight = await render(0.5, 0.5);
  expect((await pixel(bottomRight, x, height - 1))[3]).toBe(255);
  expect((await pixel(bottomRight, width - 1, y))[3]).toBe(255);
  expect((await pixel(bottomRight, x, 0))[3]).toBe(0);
});

test('browser frame renders its title bar without clipping the screenshot', async () => {
  const source = await sharp(screenshot).resize(640, 400).png().toBuffer();
  const config = edit({
    canvas: { padding: 0, ratio: 'original' },
    card: { style: 'browser', radius: 0.025, padding: 0, shadow: 0, fit: 'contain' },
  });
  const preview = await renderImage(source, null, config, true);
  const { width, height } = await sharp(preview).metadata();
  expect(width).toBe(640);
  expect(height).toBeGreaterThan(400);
  const bar = height - 400;
  expect(await pixel(preview, 320, 5)).toEqual([242, 244, 243, 255]);
  expect(await pixel(preview, Math.floor(bar * 0.52), Math.floor(bar / 2))).toEqual([
    230, 90, 85, 255,
  ]);
  expect(await pixel(preview, 320, bar - 1)).toEqual([209, 216, 212, 255]);
  expect(await pixel(preview, 320, bar)).toEqual([32, 48, 96, 255]);
  expect(await pixel(preview, 320, height - 1)).toEqual([32, 48, 96, 255]);
  expect(await renderImage(source, null, config, false)).toEqual(preview);

  const plain = await renderImage(
    source,
    null,
    edit({ canvas: { padding: 0 }, card: { enabled: false, style: 'browser' } }),
    false
  );
  expect((await sharp(plain).metadata()).height).toBe(400);
  expect(composerInput.card.safeParse({ style: 'unknown' }).success).toBe(false);
});

test('rounded frame, border, padding, shadow and JPEG/WebP transparency', async () => {
  const config = edit({
    canvas: { padding: 0.18 },
    card: {
      enabled: true,
      radius: 0.16,
      padding: 0.08,
      color: '#00ff00',
      shadow: 0,
      border: { width: 4, color: '#ff0000' },
    },
  });
  const output = await renderImage(screenshot, null, config, false);
  const { data } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  expect(await pixel(output, 0, 0)).toEqual([0, 0, 0, 0]);
  let red = 0;
  let green = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === 255 && data[i + 1] === 0) red++;
    if (data[i] === 0 && data[i + 1] === 255) green++;
  }
  expect(red).toBeGreaterThan(500);
  expect(green).toBeGreaterThan(500);
  const { width, height } = await sharp(output).metadata();
  const center = Math.floor(width / 2);
  const top = Array.from({ length: height }, (_, index) => index).find((y) => {
    const p = (y * width + center) * 4;
    return data[p] === 255 && data[p + 1] === 0 && data[p + 3] === 255;
  })!;
  expect(top).toBeGreaterThan(4);
  const shadow = await renderImage(
    screenshot,
    null,
    { ...config, card: { ...config.card!, shadow: 0.8 } },
    false
  );
  expect((await pixel(shadow, Math.floor(width / 2), top - 4))[3]).toBeGreaterThan(0);
  const jpeg = await renderImage(screenshot, null, { ...config, format: 'jpeg' }, false);
  expect(await pixel(jpeg, 0, 0)).toEqual([255, 255, 255, 255]);
  const jpegPreview = await renderImage(screenshot, null, { ...config, format: 'jpeg' }, true);
  expect(await pixel(jpegPreview, 0, 0)).toEqual([255, 255, 255, 255]);
  const webp = await renderImage(screenshot, null, { ...config, format: 'webp' }, false);
  expect((await sharp(webp).metadata()).hasAlpha).toBe(true);
  expect((await pixel(webp, 0, 0))[3]).toBe(0);
});

test('photo backgrounds support crop positioning, blur, scale and alpha', async () => {
  const colored = Buffer.alloc(200 * 80 * 3);
  for (let i = 0; i < colored.length; i += 3) {
    if ((i / 3) % 200 < 100) colored[i] = 255;
    else colored[i + 2] = 255;
  }
  const source = await sharp(colored, { raw: { width: 200, height: 80, channels: 3 } })
    .png()
    .toBuffer();
  const imageAsset = await normalizeBackground(source);
  const canvas = { ratio: '1:1', padding: 0.28 };
  const background = {
    type: 'image',
    imageAssetId: crypto.randomUUID(),
    opacity: 0.6,
    fit: 'cover',
    x: 0,
    blur: 0,
  };
  const left = await renderImage(
    screenshot,
    null,
    edit({ canvas, background }),
    false,
    imageAsset.bytes
  );
  expect((await pixel(left, 1, 1))[0]).toBeGreaterThan(240);
  expect((await pixel(left, 1, 1))[3]).toBe(153);
  const right = await renderImage(
    screenshot,
    null,
    edit({ canvas, background: { ...background, x: 1 } }),
    false,
    imageAsset.bytes
  );
  expect((await pixel(right, 1, 1))[2]).toBeGreaterThan(240);
  const base = { type: 'blurred_capture', brightness: 0.8, scale: 1.2 };
  const noBlur = await renderImage(
    source,
    null,
    edit({ canvas, background: { ...base, blur: 0 } }),
    false
  );
  const blurred = await renderImage(
    source,
    null,
    edit({ canvas, background: { ...base, blur: 20 } }),
    false
  );
  const { width } = await sharp(blurred).metadata();
  expect(await pixel(blurred, Math.floor(width * 0.46), 5)).not.toEqual(
    await pixel(noBlur, Math.floor(width * 0.46), 5)
  );
  expect((await pixel(blurred, 0, 0))[3]).toBe(255);
});

test('image uploads enforce formats, decoded size and byte constraints', async () => {
  await expect(normalizeBackground(Buffer.from('<svg width="30" height="30"/>'))).rejects.toThrow(
    'invalid_background'
  );
  await expect(normalizeBackground(Buffer.from([255, 216, 255]))).rejects.toThrow(
    'invalid_background'
  );
  await expect(normalizeBackground(Buffer.alloc(MAX_BACKGROUND_UPLOAD + 1))).rejects.toThrow(
    'upload_too_large'
  );
  const large = await sharp({
    create: { width: 4001, height: 4000, channels: 3, background: '#fff' },
  })
    .png()
    .toBuffer();
  await expect(normalizeBackground(large)).rejects.toThrow('invalid_background');
  for (const format of ['jpeg', 'png', 'webp'] as const) {
    const asset = await normalizeBackground(await sharp(screenshot).toFormat(format).toBuffer());
    expect((await sharp(asset.bytes).metadata()).format).toBe('webp');
  }
});

test('composer schema rejects invalid MCP and REST values and supports nested overrides', () => {
  const saved = edit({
    canvas: { ratio: '4:5', padding: 0.2 },
    background: { type: 'gradient', gradient: { from: '#123456', angle: 10 } },
    card: { color: '#123123' },
  });
  const changed = edit({ background: { gradient: { angle: 270 } }, card: null }, undefined, saved);
  expect(changed.canvas).toEqual(saved.canvas);
  expect(changed.background?.gradient).toMatchObject({ from: '#123456', angle: 270 });
  expect(changed.card).toBeUndefined();
  for (const bad of [
    { color: 'url(fake)' },
    { scale: 20 },
    { imageAssetId: '../../other' },
    { unknown: true },
  ]) {
    expect(composerInput.background.safeParse(bad).success).toBe(false);
    expect(() => edit({ background: bad })).toThrow('invalid_fields');
  }
  expect(composerInput.canvas.safeParse({ ratio: '10:5' }).success).toBe(false);
  expect(composerInput.card.safeParse({ border: { width: 100 } }).success).toBe(false);
});

test('background assets, crop and complete composition persist in presets and captures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lonoup-composer-'));
  let store = new CaptureStore(dir);
  try {
    const asset = store.addBackground('Photo', await normalizeBackground(screenshot));
    const config = edit({
      ratio: '4:3',
      zoom: 1.2,
      canvas: { ratio: '9:16' },
      background: { type: 'image', imageAssetId: asset.id },
      card: { scale: 0.8 },
    });
    const preset = store.savePreset(undefined, 'Story photo', config, {});
    store.updateSettings({ defaultPresetId: preset.id });
    const capture = store.addCapture(
      {
        url: 'https://example.com/',
        title: 'Example',
        mode: 'viewport',
        theme: 'light',
        width: 160,
        height: 100,
      },
      screenshot
    );
    store.close();
    store = new CaptureStore(dir);
    expect(store.initialEdit()).toMatchObject(config);
    expect(store.capture(capture.id).editor).toMatchObject(config);
    expect(await sharp(store.backgroundImage(asset.id)).metadata()).toMatchObject({
      width: 160,
      height: 100,
    });
    expect(() => store.deleteBackground(asset.id)).toThrow('background_in_use');
    store.deleteCapture(capture.id);
    store.deletePreset(preset.id);
    store.deleteBackground(asset.id);
    expect(store.backgrounds()).toEqual([]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
