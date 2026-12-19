import { expect, test } from 'bun:test';
import { generateKeyPair, createLocalJWKSet, exportJWK, SignJWT } from 'jose';
import worker, { handle, normalize } from '../src/worker';
import { CaptureError } from '../src/capture/input';
const origin = 'https://screenshot-worker.pnnn240299.workers.dev';
const iss = 'https://fixture.cloudflareaccess.com';
const pair = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [await exportJWK(pair.publicKey)] });
const jwt = async (audience = 'owner') =>
  new SignJWT({})
    .setSubject('owner')
    .setIssuer(iss)
    .setAudience(audience)
    .setExpirationTime('5m')
    .setProtectedHeader({ alg: 'RS256' })
    .sign(pair.privateKey);
const token = await jwt();
const request = (body: unknown, path = '/screenshot', assertion = token, site = origin) =>
  new Request(origin + path, {
    method: 'POST',
    headers: {
      origin: site,
      'content-type': 'application/json',
      'Cf-Access-Jwt-Assertion': assertion,
    },
    body: JSON.stringify(body),
  });
type Env = Parameters<typeof handle>[1];
const env = {
  ACCESS_ISSUER: iss,
  ACCESS_AUD: 'owner',
  CAPTURE_LIMIT: { limit: async () => ({ success: true }) },
} as unknown as Env;
const url = 'https://example.com';
const unused = async (): Promise<never> => {
  throw Error('unexpected browser');
};
test('signed owner gate fails closed for both endpoints and alternate origins', async () => {
  for (const path of ['/screenshot', '/api/capture']) {
    expect((await worker.fetch(request({ url }, path), {} as Env)).status).toBe(403);
    for (const assertion of ['', 'forged', await jwt('other')]) {
      expect((await handle(request({ url }, path, assertion), env, unused, keys)).status).toBe(403);
    }
    expect(
      (await handle(request({ url }, path, token, 'https://other.example'), env, unused, keys))
        .status
    ).toBe(403);
  }
});
test('rejects credentials, oversized bodies, unsafe URLs and excessive dimensions before Browser Run', async () => {
  for (const body of [
    { url, auth: { bearer: 'fixture' } },
    { url, headers: {} },
    { url, actions: [] },
    { url, width: 9000, height: 9000 },
    { url, clip: { width: 9e8 } },
    { url, device: '__proto__' },
    ...[
      'file:///a',
      'http://localhost',
      'http://169.254.169.254',
      'http://0x7f000001',
      'http://[::1]',
      'https://user@example.com',
      'http://example.org:81',
      'https://name.internal',
    ].map((url) => ({ url })),
  ]) {
    expect([400, 422]).toContain((await handle(request(body), env, unused, keys)).status);
  }
  expect((await handle(request({ url: 'a'.repeat(65537) }), env, unused, keys)).status).toBe(413);
});
test('legacy JSON, binary and normalized README metadata', async () => {
  const render = async () => ({
    title: '<b>Fixture</b>',
    bytes: new Uint8Array([1, 2]),
    width: 100,
    height: 50,
  });
  const response = await handle(request({ url }), env, render, keys);
  expect(await response.json()).toEqual({
    success: true,
    screenshot: 'AQI=',
    metadata: { width: 100, height: 50, size: 2, format: 'png' },
  });
  const image = await handle(request({ url, format: 'image' }), env, render, keys);
  expect(image.headers.get('content-type')).toBe('image/png');
  expect(image.headers.get('cache-control')).toContain('no-store');
  const readme = await handle(
    request({ url: 'https://github.com/octocat/Spoon-Knife.git/tree/main' }, '/api/capture'),
    env,
    render,
    keys
  );
  expect(JSON.parse(decodeURIComponent(readme.headers.get('X-Capture')!))).toMatchObject({
    mode: 'readme',
    url: 'https://github.com/octocat/Spoon-Knife',
  });
  expect(normalize({ url, mode: 'full' }, true).fullPage).toBe(true);
});
test('rate limit and provider failures are sanitized', async () => {
  const denied = await handle(
    request({ url }),
    { ...env, CAPTURE_LIMIT: { limit: async () => ({ success: false }) } },
    unused,
    keys
  );
  expect(denied.status).toBe(429);
  expect(denied.headers.get('Retry-After')).toBe('60');
  for (const error of [
    new Error('429 private detail'),
    new CaptureError('readme_missing', 422),
    new Error('private detail'),
  ]) {
    const result = await handle(
      request({ url }),
      env,
      async () => {
        throw error;
      },
      keys
    );
    expect(result.ok).toBe(false);
    expect(await result.text()).not.toContain('private');
  }
});
