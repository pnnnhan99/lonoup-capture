import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import sharp from 'sharp';
import puppeteer from 'puppeteer';
import { ImageLinks, inlineImage, inlineLimit } from '../src/agent/remote-images';

const repo = 'https://github.com/octocat/Spoon-Knife';
const scopes = 'capture:write image:read';
const privateIssuer = 'approved-owner';
const browserTest = test.skipIf(process.env.CAPTURE_REMOTE_PROTOCOL_ONLY === '1');
let directory: string | undefined;
let api: Bun.Subprocess | undefined;
let gateway: Bun.Subprocess | undefined;
let stopIssuer: (() => Promise<void>) | undefined;
let app: string;
let remote: string;
let issuer: string;
let certificate: string;
let signKey: CryptoKey;

async function unusedPort() {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = probe.port;
  await probe.stop();
  return port;
}

function tlsFetch(url: string | URL | Request, init?: RequestInit) {
  return fetch(url, {
    ...init,
    tls: { ca: certificate },
    signal: init?.signal ?? AbortSignal.timeout(60000),
  });
}

async function ready(url: string, fetcher = tlsFetch) {
  for (let i = 0; i < 100; i++) {
    if (
      await fetcher(url).then(
        (response) => response.ok,
        () => false
      )
    ) {
      return;
    }
    await Bun.sleep(100);
  }
  throw new Error('Test service did not start at ' + url);
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'lonoup-remote-'));
  const key = join(directory, 'test-key.pem');
  const cert = join(directory, 'test-cert.pem');
  const gitOpenSsl = 'C:/Program Files/Git/mingw64/bin/openssl.exe';
  const openssl = process.env.OPENSSL_BIN ?? (existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl');
  const generated = Bun.spawnSync([
    openssl,
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-keyout',
    key,
    '-out',
    cert,
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
  ]);
  if (generated.exitCode !== 0) throw new Error('Temporary TLS certificate generation failed.');
  certificate = readFileSync(cert, 'utf8');
  const keys = await generateKeyPair('RS256');
  signKey = keys.privateKey;
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'local-test', alg: 'RS256', use: 'sig' };
  const identity = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { cert: Bun.file(cert), key: Bun.file(key) },
    fetch: () => Response.json({ keys: [jwk] }),
  });
  stopIssuer = async () => {
    await identity.stop();
  };
  issuer = 'https://127.0.0.1:' + identity.port;
  const apiPort = await unusedPort();
  const gatewayPort = await unusedPort();
  app = 'http://127.0.0.1:' + apiPort;
  remote = 'https://127.0.0.1:' + gatewayPort;
  api = Bun.spawn([process.execPath, 'src/server/index.ts'], {
    env: { ...process.env, PORT: String(apiPort), CAPTURE_DATA_DIR: join(directory, 'data') },
    stdout: 'ignore',
    stderr: 'inherit',
  });
  gateway = Bun.spawn([process.execPath, 'src/agent/remote.ts'], {
    env: {
      ...process.env,
      NODE_EXTRA_CA_CERTS: cert,
      CAPTURE_REMOTE_PORT: String(gatewayPort),
      CAPTURE_REMOTE_PUBLIC_URL: remote + '/mcp',
      CAPTURE_MCP_PORT: String(apiPort),
      CAPTURE_OAUTH_ISSUER: issuer,
      CAPTURE_OAUTH_JWKS_URL: issuer + '/jwks',
      CAPTURE_OAUTH_SUBJECTS: privateIssuer,
      CAPTURE_REMOTE_TLS_CERT: cert,
      CAPTURE_REMOTE_TLS_KEY: key,
    },
    stdout: 'ignore',
    stderr: 'inherit',
  });
  await Promise.all([
    ready(app + '/health', fetch),
    ready(remote + '/.well-known/oauth-protected-resource/mcp'),
  ]);
}, 25000);

afterAll(async () => {
  gateway?.kill();
  api?.kill();
  await Promise.all([gateway?.exited, api?.exited, stopIssuer?.()]);
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function token(
  scope = scopes,
  audience = remote + '/mcp',
  subject = privateIssuer,
  expiration: string | number = '5m'
) {
  return new SignJWT({ scope })
    .setProtectedHeader({ alg: 'RS256', kid: 'local-test', typ: 'at+jwt' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(expiration)
    .sign(signKey);
}

async function withClient<T>(run: (client: Client) => Promise<T>, accessToken?: string) {
  const client = new Client({ name: 'lonoup-https-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(remote + '/mcp'), {
      fetch: tlsFetch,
      requestInit: { headers: accessToken ? { Authorization: 'Bearer ' + accessToken } : {} },
    })
  );
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

function rpc(
  headers: Record<string, string> = {},
  body: object = { jsonrpc: '2.0', id: 1, method: 'ping' }
) {
  return tlsFetch(remote + '/mcp', {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test('HTTPS discovery exposes one tool and its preview resource without exposing local REST', async () => {
  const metadata = await (
    await tlsFetch(remote + '/.well-known/oauth-protected-resource/mcp')
  ).json();
  expect(metadata).toMatchObject({
    resource: remote + '/mcp',
    authorization_servers: [issuer],
    scopes_supported: ['capture:write', 'image:read', 'brand:use'],
  });
  expect((await tlsFetch(remote + '/api/v1/captures')).status).toBe(404);
  expect((await tlsFetch(remote + '/health')).status).toBe(404);
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['capture_and_send_image']);
    expect(tools[0]?._meta).toMatchObject({
      ui: { resourceUri: 'ui://lonoup-capture/preview.html' },
      securitySchemes: [{ type: 'oauth2', scopes: ['capture:write', 'image:read'] }],
    });
    const { contents } = await client.readResource({ uri: 'ui://lonoup-capture/preview.html' });
    expect(contents[0]).toMatchObject({ mimeType: 'text/html;profile=mcp-app' });
    expect(contents[0] && 'text' in contents[0] && contents[0].text).toContain('Capture preview');
    const blocked = await client.callTool({
      name: 'capture_and_send_image',
      arguments: { url: repo },
    });
    expect(blocked.structuredContent).toMatchObject({ error: { code: 'authentication_required' } });
    expect(blocked._meta?.['mcp/www_authenticate']).toBeDefined();
  });
});

test('rejects wrong audience, expired tokens, unapproved principals, foreign hosts, origins, sessions and oversized bodies', async () => {
  for (const invalid of [
    'invalid',
    await token(scopes, issuer),
    await token(scopes, remote + '/mcp', privateIssuer, Math.floor(Date.now() / 1000) - 60),
  ]) {
    const response = await rpc({ Authorization: 'Bearer ' + invalid });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toInclude('resource_metadata=');
  }
  expect(
    (await rpc({ Authorization: 'Bearer ' + (await token(scopes, remote + '/mcp', 'unapproved')) }))
      .status
  ).toBe(403);
  expect((await rpc({ Host: 'unapproved.example' })).status).toBe(403);
  expect((await rpc({ Origin: 'https://unapproved.example' })).status).toBe(403);
  expect((await rpc({ 'Mcp-Session-Id': 'another-client-session' })).status).toBe(400);
  expect((await rpc({}, { data: 'x'.repeat(25000) })).status).toBe(413);
  const invalidUrl = await withClient(
    (client) =>
      client.callTool({ name: 'capture_and_send_image', arguments: { url: 'http://127.0.0.1/' } }),
    await token()
  );
  expect(invalidUrl.structuredContent).toMatchObject({ error: { code: 'blocked_target' } });
  const forbiddenBrand = await withClient(
    (client) =>
      client.callTool({
        name: 'capture_and_send_image',
        arguments: { url: repo, brandId: crypto.randomUUID() },
      }),
    await token()
  );
  expect(forbiddenBrand.structuredContent).toMatchObject({ error: { code: 'insufficient_scope' } });
  const missingImageScope = await withClient(
    (client) => client.callTool({ name: 'capture_and_send_image', arguments: { url: repo } }),
    await token('capture:write')
  );
  expect(missingImageScope.structuredContent).toMatchObject({
    error: { code: 'insufficient_scope' },
  });
});

browserTest(
  'captures real GitHub README over authenticated HTTPS, applies stored branding and returns image bytes',
  async () => {
    const logo = await sharp(
      Buffer.from([0, 0, 0, 0, 255, 0, 160, 255, 255, 0, 160, 255, 0, 0, 0, 0]),
      { raw: { width: 2, height: 2, channels: 4 } }
    )
      .png()
      .toBuffer();
    const form = new FormData();
    form.set('name', 'Remote brand');
    form.set('logo', new File([new Uint8Array(logo)], 'logo.png', { type: 'image/png' }));
    const brand = await (
      await fetch(app + '/api/v1/brands', { method: 'POST', body: form })
    ).json();
    expect(brand.id).toBeDefined();
    const preset = await (
      await fetch(app + '/api/v1/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Remote preset', edit: { brandId: brand.id, ratio: '1:1' } }),
      })
    ).json();
    expect(preset.id).toBeDefined();
    const [first, second] = await withClient(
      async (client) => {
        const capture = () =>
          client.callTool({
            name: 'capture_and_send_image',
            arguments: {
              url: repo,
              theme: 'dark',
              format: 'webp',
              presetId: preset.id,
              readme: { height: 240 },
            },
          });
        return Promise.all([capture(), capture()]);
      },
      await token(scopes + ' brand:use')
    );
    const result = first.isError ? second : first;
    const busy = first.isError ? first : second;
    expect(busy.structuredContent).toMatchObject({ error: { code: 'capture_busy' } });
    expect(result.isError).not.toBe(true);
    const output = result.structuredContent as {
      width: number;
      height: number;
      bytes: number;
      captureId: string;
    };
    expect(output).toMatchObject({
      sourceUrl: repo,
      format: 'webp',
      mimeType: 'image/webp',
      previewReduced: true,
    });
    expect(output.width).toBe(output.height);
    expect(output).not.toHaveProperty('data');
    const blocks = result.content as {
      type: string;
      data?: string;
      uri?: string;
      mimeType?: string;
    }[];
    const image = blocks.find((item) => item.type === 'image');
    const link = blocks.find((item) => item.type === 'resource_link');
    expect(image?.mimeType).toBe('image/jpeg');
    expect((await sharp(Buffer.from(image!.data!, 'base64')).metadata()).width).toBe(output.width);
    const download = await tlsFetch(link!.uri!);
    expect(download.headers.get('content-type')).toBe('image/webp');
    expect(download.headers.get('content-disposition')).toStartWith('attachment;');
    const full = Buffer.from(await download.arrayBuffer());
    expect(full.length).toBe(output.bytes);
    const info = await sharp(full).metadata();
    expect(info.width).toBe(output.width);
    const pixels = await sharp(full).stats();
    expect(pixels.channels[0]!.mean).toBeLessThan(110);
    const raw = await sharp(full).removeAlpha().raw().toBuffer();
    let pinkPixels = 0;
    for (let offset = 0; offset < raw.length; offset += 3) {
      if (raw[offset]! > 170 && raw[offset + 1]! < 75 && raw[offset + 2]! > 90) pinkPixels++;
    }
    expect(pinkPixels).toBeGreaterThan(50);
    const history = await (await fetch(app + '/api/v1/captures/' + output.captureId)).json();
    expect(history.editor).toMatchObject({ brandId: brand.id, format: 'webp', ratio: '1:1' });
    expect((await tlsFetch(remote + '/mcp/image/' + 'a'.repeat(43))).status).toBe(404);
    const resource = await withClient((client) =>
      client.readResource({ uri: 'ui://lonoup-capture/preview.html' })
    );
    const template = resource.contents[0];
    if (!template || !('text' in template)) throw new Error('Missing preview widget HTML');
    const browser = await puppeteer.launch({ args: [] });
    try {
      const page = await browser.newPage();
      await page.evaluate(
        (html, output) => {
          const frame = document.createElement('iframe');
          frame.sandbox.add('allow-scripts');
          window.addEventListener('message', (event) => {
            if (event.source !== frame.contentWindow) return;
            const message = event.data;
            if (message?.method === 'ui/initialize') {
              frame.contentWindow?.postMessage(
                {
                  jsonrpc: '2.0',
                  id: message.id,
                  result: {
                    protocolVersion: message.params.protocolVersion,
                    hostInfo: { name: 'Local MCP Apps test host', version: '1.0.0' },
                    hostCapabilities: { openLinks: {} },
                    hostContext: { theme: 'dark' },
                  },
                },
                '*'
              );
            }
            if (message?.method === 'ui/notifications/initialized') {
              frame.contentWindow?.postMessage(
                { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: output },
                '*'
              );
            }
          });
          frame.srcdoc = html;
          document.body.append(frame);
        },
        template.text,
        result
      );
      const frame = await (await page.waitForSelector('iframe'))!.contentFrame();
      await frame!.waitForFunction(
        () => {
          const image = document.querySelector<HTMLImageElement>('#image');
          return image?.complete && image.naturalWidth > 0;
        },
        { timeout: 10000 }
      );
      expect(await frame!.$eval('#image', (node) => (node as HTMLImageElement).naturalWidth)).toBe(
        output.width
      );
      expect(await frame!.$eval('#download', (node) => (node as HTMLAnchorElement).href)).toBe(
        link!.uri!
      );
    } finally {
      await browser.close();
    }
  },
  65000
);

browserTest(
  'captures a real public website as native PNG without granting brand access',
  async () => {
    const result = await withClient(
      (client) =>
        client.callTool({
          name: 'capture_and_send_image',
          arguments: {
            url: 'https://example.com/',
            mode: 'viewport',
            format: 'png',
            ratio: '16:9',
          },
        }),
      await token()
    );
    expect(result.isError).not.toBe(true);
    const blocks = result.content as { type: string; data?: string; mimeType?: string }[];
    const image = blocks.find((item) => item.type === 'image');
    expect(image?.mimeType).toBe('image/png');
    const info = await sharp(Buffer.from(image!.data!, 'base64')).metadata();
    expect(info.width / info.height).toBeCloseTo(16 / 9);
    const { captureId } = result.structuredContent as { captureId: string };
    const history = await (await fetch(app + '/api/v1/captures/' + captureId)).json();
    expect(history.editor.brandId).toBeNull();
  },
  45000
);

test('native preview bytes are bounded, and capability links are revoked on gateway shutdown', async () => {
  const bytes = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#fff' } })
    .png()
    .toBuffer();
  const image = { bytes, mimeType: 'image/png', name: 'preview.png' };
  expect((await inlineImage(image)).preview?.data).toBe(bytes.toString('base64'));
  const oversized = { ...image, bytes: Buffer.alloc(32 * 1024 * 1024 + 1) };
  const noisy = await sharp(crypto.getRandomValues(new Uint8Array(60_000)), {
    raw: { width: 200, height: 100, channels: 3 },
  })
    .resize(900, 900)
    .png()
    .toBuffer();
  expect(noisy.length).toBeGreaterThan(inlineLimit);
  const bounded = await inlineImage({ ...image, bytes: noisy });
  expect(bounded.reduced).toBe(true);
  expect(Buffer.from(bounded.preview!.data, 'base64').length).toBeLessThanOrEqual(inlineLimit);
  const links = new ImageLinks('https://capture.example');
  expect(() => links.add(oversized)).toThrow('image_too_large');
  const ticket = links.add(image);
  const key = new URL(ticket.viewUrl).pathname.split('/').at(-1)!;
  expect(links.respond(key, false, true).status).toBe(200);
  links.close();
  expect(links.respond(key, false, true).status).toBe(404);
});
