import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';

const dir = mkdtempSync(join(tmpdir(), 'capture-perf-'));
const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
const port = listener.port;
await listener.stop();
const base = 'http://127.0.0.1:' + port;
const server = Bun.spawn([process.execPath, './src/server/index.ts'], {
  env: { ...process.env, PORT: String(port), CAPTURE_DATA_DIR: dir },
});
async function measure(path: string, data?: object) {
  const start = performance.now();
  const response = await fetch(
    base + '/api/v1/' + path,
    data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      : undefined
  );
  const bytes = await response.arrayBuffer();
  if (!response.ok) throw new Error(new TextDecoder().decode(bytes));
  console.log(
    path.split('/').at(-1),
    Math.round(performance.now() - start) + ' ms',
    bytes.byteLength + ' B',
    response.headers.get('server-timing') ?? ''
  );
  return bytes;
}

try {
  const browserStart = performance.now();
  const browser = await puppeteer.launch();
  console.log('standalone Chromium launch', Math.round(performance.now() - browserStart) + ' ms');
  await browser.close();
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(base + '/health').then(
        (r) => r.ok,
        () => false
      )
    ) {
      break;
    }
    await Bun.sleep(100);
  }
  let id = '';
  for (let i = 0; i < 3; i++) {
    const data = await measure('captures', { url: 'https://github.com/octocat/Spoon-Knife' });
    id = JSON.parse(new TextDecoder().decode(data)).id;
  }
  await measure('captures');
  const original = await measure('captures/' + id + '/original');
  await measure('captures/' + id + '/preview', {});
  await measure('captures/' + id + '/thumbnail');
  await measure('captures/' + id + '/thumbnail');
  const adjusted = { ratio: '1:1', zoom: 1.2 };
  await measure('captures/' + id + '/preview', adjusted);
  await measure('captures/' + id + '/export', adjusted);
  await measure('captures/' + id + '/export', { ...adjusted, format: 'jpeg' });
  const client = await puppeteer.launch();
  try {
    const page = await client.newPage();
    await page.goto(base);
    const result = await page.evaluate(async (captureId) => {
      const start = performance.now();
      const response = await fetch('/api/v1/captures/' + captureId + '/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!response.ok) throw new Error('Preview failed');
      const blob = await response.blob();
      const image = new Image();
      const url = URL.createObjectURL(blob);
      try {
        image.src = url;
        await image.decode();
        return { milliseconds: Math.round(performance.now() - start), width: image.naturalWidth };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, id);
    console.log('browser preview fetch and decode', result, original.byteLength + ' B original');
  } finally {
    await client.close();
  }
  const processInfo =
    process.platform === 'win32'
      ? Bun.spawnSync([
          'powershell',
          '-NoProfile',
          '-Command',
          'Get-Process -Id ' +
            server.pid +
            ' | Select-Object WorkingSet64,PeakWorkingSet64 | ConvertTo-Json',
        ])
      : Bun.spawnSync(['ps', '-o', 'rss=', '-p', String(server.pid)]);
  console.log('server process memory', processInfo.stdout.toString().trim());
} finally {
  server.kill();
  await server.exited;
  rmSync(dir, { recursive: true, force: true });
}
