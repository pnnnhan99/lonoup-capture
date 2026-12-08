import assert from 'node:assert/strict';
import sharp from 'sharp';

const project = 'lonoup-acceptance-' + crypto.randomUUID().slice(0, 8);
const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
const port = socket.port;
await socket.stop();
const base = 'http://127.0.0.1:' + port;

const composeArgs = ['docker', 'compose', '-p', project];
const env = { ...process.env, CAPTURE_PORT: String(port) };

async function compose(args: string[]) {
  const child = Bun.spawn([...composeArgs, ...args], {
    env,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  assert.equal(await child.exited, 0, 'docker compose ' + args.join(' '));
}

async function exec(args: string[]) {
  const child = Bun.spawn([...composeArgs, 'exec', '-T', 'capture', ...args], {
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 25000,
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, status };
}

type Capture = { id: string; mode: string; originalUrl: string; editor: { brandId: string } };

async function request(path: string, expected = 200, body?: object) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers:
      body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
    signal: AbortSignal.timeout(80000),
  });
  if (response.status !== expected) {
    assert.fail(path + ' returned ' + response.status + ' ' + (await response.text()));
  }
  return response;
}

async function capture(theme: 'dark' | 'light', brandId: string, sandbox: boolean) {
  let record: Capture;
  if (sandbox) {
    record = (await (
      await request('/api/v1/captures', 201, {
        url: 'https://github.com/octocat/Spoon-Knife',
        theme,
      })
    ).json()) as Capture;
  } else {
    // Seed a synthetic source directly inside this disposable test project.
    // This still exercises the same app storage and Sharp export endpoints.
    const seeded = await exec([
      'bun',
      '-e',
      `
      import { CaptureStore } from './src/capture/store';
      import sharp from 'sharp';
      const theme = process.argv.at(-1);
      const store = new CaptureStore(process.env.CAPTURE_DATA_DIR);
      try {
        const width = 120;
        const height = 80;
        const background = theme === 'dark' ? '#101418' : '#ffffff';
        const original = await sharp({create:{width,height,channels:3,background}}).png().toBuffer();
        console.log(JSON.stringify(store.addCapture({
          url:'https://example.com/', title:'Compose fixture', mode:'readme', theme, width, height
        },original)));
      } finally {
        store.close();
      }
    `,
      theme,
    ]);
    assert.equal(seeded.status, 0, seeded.stderr);
    record = JSON.parse(seeded.stdout) as Capture;
  }
  assert.equal(record.mode, 'readme');
  assert.equal(record.editor.brandId, brandId);
  const original = await request(record.originalUrl);
  const pixels = Buffer.from(await original.arrayBuffer());
  const stats = await sharp(pixels).stats();
  return { id: record.id, intensity: stats.channels[0]!.mean };
}

let completed = false;
try {
  await compose(['up', '-d', '--build', '--wait', '--wait-timeout', '120']);
  const probe = await exec([
    'bun',
    '-e',
    `
      import puppeteer from 'puppeteer';
      const browser = await puppeteer.launch({ args: ['--disable-background-networking'], timeout: 18000 });
      try {
        const page = await browser.newPage();
        await page.goto('about:blank');
        await page.screenshot();
      } finally {
        await browser.close();
      }
    `,
  ]);
  const sandbox = probe.status === 0;
  if (!sandbox) {
    const scopeError = probe.stderr
      .split('\n')
      .find((line) =>
        /no usable sandbox|failed to move to new namespace|sandbox.*operation not permitted/i.test(
          line
        )
      );
    if (!scopeError || process.env.CAPTURE_TEST_REQUIRE_SANDBOX === '1') {
      assert.fail('Chromium sandbox preflight failed: ' + probe.stderr);
    }
    console.warn(
      'Real Docker capture skipped because the host blocked the Chromium sandbox. ' +
        scopeError.trim()
    );
    const failedCapture = await request('/api/v1/captures', 503, {
      url: 'https://github.com/octocat/Spoon-Knife',
      theme: 'light',
    });
    assert.deepEqual(await failedCapture.json(), { error: 'browser_unavailable' });
  }

  const overlay = Buffer.from([0, 0, 0, 0, 255, 20, 90, 255, 255, 20, 90, 255, 0, 0, 0, 0]);
  const logo = await sharp(overlay, { raw: { width: 2, height: 2, channels: 4 } })
    .png()
    .toBuffer();
  const form = new FormData();
  form.set('name', 'Docker acceptance brand');
  form.set('logo', new File([new Uint8Array(logo)], 'logo.png', { type: 'image/png' }));
  const brand = (await (await request('/api/v1/brands', 201, form)).json()) as {
    id: string;
    logoUrl: string;
  };
  const light = await capture('light', brand.id, sandbox);

  for (const format of ['png', 'jpeg', 'webp']) {
    const result = await request('/api/v1/captures/' + light.id + '/export', 200, {
      brandId: brand.id,
      ratio: '1:1',
      format,
    });
    const info = await sharp(Buffer.from(await result.arrayBuffer())).metadata();
    assert.equal(info.format, format);
    assert.equal(info.width, info.height);
  }

  // Recreate the container to exercise the named volume independently of its filesystem.
  await compose(['up', '-d', '--force-recreate', '--wait', '--wait-timeout', '120']);
  const settings = (await (await request('/api/v1/settings')).json()) as { defaultBrandId: string };
  assert.equal(settings.defaultBrandId, brand.id);
  const saved = await request(brand.logoUrl);
  assert.ok(Buffer.from(await saved.arrayBuffer()).length > 0);
  const dark = await capture('dark', brand.id, sandbox);
  assert.ok(light.intensity - dark.intensity > 100, 'GitHub light and dark pixels must differ');
  const history = (await (await request('/api/v1/captures')).json()) as Capture[];
  assert.ok(history.some((item) => item.id === light.id));
  assert.ok(history.some((item) => item.id === dark.id));
  console.log(
    sandbox
      ? 'Compose acceptance passed: both GitHub README themes, three encoders, and logo and history reuse after container recreation.'
      : 'Compose storage acceptance passed: sandbox error response, three encoders on a synthetic image, and logo and history reuse after container recreation.'
  );
  completed = true;
} catch (error) {
  await compose(['logs', '--tail', '50']).catch(() => undefined);
  throw error;
} finally {
  await compose(['down', '--volumes', '--remove-orphans']).catch((error) => {
    if (completed) throw error;
    console.error('Compose cleanup failed:', error);
  });
}
