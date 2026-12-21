import { expect, test } from 'bun:test';
import { layoutFor, outputSize } from '../src/agent/cloud-layout';

test('Cloud MCP preserves raw captures and supports exact output sizing', () => {
  expect(layoutFor({})).toBeUndefined();
  const src = { width: 878, height: 6424 };
  expect(outputSize(src, layoutFor({ preset: 'facebook-portrait' })!)).toEqual({
    width: 1080,
    height: 1350,
  });
  expect(outputSize(src, layoutFor({ preset: 'facebook-square' })!)).toEqual({
    width: 1080,
    height: 1080,
  });
  expect(outputSize(src, layoutFor({ preset: 'facebook-landscape' })!)).toEqual({
    width: 1200,
    height: 630,
  });
  expect(outputSize(src, { width: 439 })).toEqual({ width: 439, height: 3212 });
  expect(outputSize(src, { height: 3212 })).toEqual({ width: 439, height: 3212 });
  expect(() => outputSize(src, { width: 4096 })).toThrow('page_too_large');
  expect(() => layoutFor({ width: 4096, height: 4096 })).toThrow('page_too_large');
  expect(() => layoutFor({ overlay: { position: 'bottom-left' } })).toThrow('logo_required');
});

test('Dev Lang Thang matches the approved Facebook image and respects overrides', () => {
  expect(layoutFor({ preset: 'dev-lang-thang' })).toMatchObject({
    width: 1080,
    height: 1350,
    fit: 'cover',
    padding: 0.09,
    background: '#ffffff',
    logo: 'dev-lang-thang',
    overlay: { position: 'bottom-left', size: 0.18, padding: 0.022, opacity: 1 },
  });
  expect(
    layoutFor({ preset: 'dev-lang-thang', fit: 'contain', overlay: { position: 'top-right' } })
  ).toMatchObject({ fit: 'contain', overlay: { position: 'top-right', size: 0.18 } });
});
