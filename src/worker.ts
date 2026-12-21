import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { BrowserRun, RateLimit } from '@cloudflare/workers-types';
import { DEVICE_PRESETS } from './core/devices';
import { CaptureError, modes, themes, repositoryUrl, targetUrl } from './capture/input';
import { fields, choice, number, formats, readmeOptions } from './capture/schema';
import { renderSession } from './worker-session';

export interface Env {
  BROWSER: BrowserRun;
  CAPTURE_LIMIT: RateLimit;
  ACCESS_ISSUER?: string;
  ACCESS_AUD?: string;
  DEV_LANG_THANG_LOGO?: string;
  DEV_LANG_THANG_LOGO_2?: string;
}
export const origin = 'https://screenshot-worker.pnnn240299.workers.dev';
const MAX_JSON_BODY_BYTES = 65536;
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};
const json = (data: unknown, status = 200, retry = 0) =>
  Response.json(data, {
    status,
    headers: { ...privateHeaders, ...(retry ? { 'Retry-After': String(retry) } : {}) },
  });
let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
let issuer = '';
export async function authorize(
  request: Request,
  env: Env,
  keys?: Parameters<typeof jwtVerify>[1]
) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  const iss = env.ACCESS_ISSUER;
  if (
    !token ||
    !iss ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(iss) ||
    !env.ACCESS_AUD ||
    !env.CAPTURE_LIMIT
  ) {
    throw new CaptureError('cloud_access', 403);
  }
  if (!jwks || issuer !== iss) {
    jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', iss));
    issuer = iss;
  }
  try {
    return await jwtVerify(token, keys ?? jwks, {
      issuer: iss,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub'],
    });
  } catch {
    throw new CaptureError('cloud_access', 403);
  }
}
export function normalize(body: unknown, ui: boolean) {
  const raw = fields(
    body,
    ui
      ? ['url', 'mode', 'theme', 'readme']
      : [
          'url',
          'width',
          'height',
          'device',
          'type',
          'quality',
          'format',
          'timeout',
          'fullPage',
          'clip',
          'selector',
          'waitUntil',
        ]
  );
  const input = targetUrl(raw.url);
  if (input.hostname.includes('*')) throw new CaptureError('invalid_url', 400);
  if (
    /(?:^|\.)(?:internal|local|localhost|home|lan|arpa|invalid|test|onion)$/.test(input.hostname) ||
    input.origin === origin
  ) {
    throw new CaptureError('blocked_target', 422);
  }
  const repository = repositoryUrl(input);
  if (raw.fullPage !== undefined && typeof raw.fullPage !== 'boolean') {
    throw new CaptureError('invalid_fields', 400);
  }
  const requested = choice(raw.mode, modes, ui ? 'auto' : raw.fullPage ? 'full' : 'viewport');
  const mode = requested === 'auto' ? (repository ? 'readme' : 'viewport') : requested;
  const url = mode === 'readme' || mode === 'overview' ? repository : input;
  if (!url) throw new CaptureError('repository_required', 400);
  const device =
    typeof raw.device === 'string' && Object.hasOwn(DEVICE_PRESETS, raw.device)
      ? DEVICE_PRESETS[raw.device]
      : undefined;
  if (raw.device !== undefined && !device) throw new CaptureError('invalid_fields', 400);
  const dim = (v: unknown, d: number, min = 1) => Math.round(number(v, min, 10000, d));
  const viewport = device?.viewport ?? {
    width: dim(raw.width, ui ? 1280 : 1920),
    height: dim(raw.height, ui ? 900 : 1080),
    deviceScaleFactor: 1,
  };
  const c = raw.clip === undefined ? null : fields(raw.clip, ['x', 'y', 'width', 'height']);
  const clip = c
    ? {
        x: dim(c.x, 0, 0),
        y: dim(c.y, 0, 0),
        width: dim(c.width, viewport.width),
        height: dim(c.height, viewport.height),
      }
    : undefined;
  const selector = raw.selector;
  if (
    selector !== undefined &&
    (typeof selector !== 'string' ||
      !selector.length ||
      selector.length > 256 ||
      selector.includes('>>>') ||
      /^(xpath|text|aria|pierce)\//.test(selector))
  ) {
    throw new CaptureError('invalid_fields', 400);
  }
  if ([clip, selector, raw.fullPage].filter(Boolean).length > 1) {
    throw new CaptureError('invalid_fields', 400);
  }
  for (const box of [viewport, clip]) {
    const scale = viewport.deviceScaleFactor ?? 1;
    if (box && (box.width * box.height * scale ** 2 > 16000000 || box.height * scale > 10000)) {
      throw new CaptureError('page_too_large', 422);
    }
  }
  return {
    url: url.href,
    github: url.hostname === 'github.com',
    mode,
    theme: choice(raw.theme, themes, 'light'),
    readme: readmeOptions(raw.readme),
    viewport,
    userAgent: device?.userAgent,
    clip,
    selector,
    fullPage: mode === 'full',
    type: choice(raw.type, formats, 'png'),
    quality: Math.round(number(raw.quality, 1, 100, 90)),
    timeout: number(raw.timeout, 1, 30000, 25000),
    format: choice(raw.format, ['json', 'image'] as const, ui ? 'image' : 'json'),
    waitUntil: choice(
      raw.waitUntil,
      ['domcontentloaded', 'load', 'networkidle0', 'networkidle2'] as const,
      'domcontentloaded'
    ),
  };
}

export async function permitCapture(env: Env) {
  return (await env.CAPTURE_LIMIT.limit({ key: 'owner' })).success;
}
export default { fetch: (request: Request, env: Env) => handle(request, env, renderSession) };
export async function handle(
  request: Request,
  env: Env,
  render: typeof renderSession,
  keys?: Parameters<typeof jwtVerify>[1]
) {
  const url = new URL(request.url);
  const ui = url.pathname === '/api/capture';
  if (['/health', '/devices'].includes(url.pathname)) {
    if (request.method !== 'GET') return json({ error: 'method' }, 405);
    return json(
      url.pathname === '/health'
        ? { status: 'healthy', runtime: 'cloudflare-worker' }
        : { success: true, devices: groupDevices() }
    );
  }
  if (!ui && url.pathname !== '/screenshot') return json({ error: 'not_found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  try {
    if (
      url.origin !== origin ||
      (request.headers.has('Origin') && request.headers.get('Origin') !== origin) ||
      request.headers.get('Sec-Fetch-Site') === 'cross-site'
    ) {
      throw new CaptureError('cloud_access', 403);
    }
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
      throw new CaptureError('invalid_fields', 415);
    }
    await authorize(request, env, keys);
    const options = normalize(await readJson(request), ui);
    if (!(await permitCapture(env))) {
      return json({ error: 'cloud_wait' }, 429, 60);
    }
    const { bytes, title, width, height } = await render(env.BROWSER, options, request.signal);
    const metadata = { width, height, size: bytes.byteLength, format: options.type };
    if (options.format === 'json') {
      return json({
        success: true,
        screenshot: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('base64'),
        metadata,
      });
    }
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        ...privateHeaders,
        'Content-Type': 'image/' + options.type,
        'X-Capture': encodeURIComponent(
          JSON.stringify({
            title,
            url: options.url,
            mode: options.mode,
            theme: options.theme,
            width,
            height,
          })
        ),
      },
    });
  } catch (e) {
    if (e instanceof CaptureError) {
      return json(
        { error: e.code },
        e.status,
        e.status === 429 ? Number((e as CaptureError & { retry?: number }).retry ?? 21) : 0
      );
    }
    if (/429|rate limit|quota|browser time/i.test(String(e))) {
      return json({ error: 'cloud_quota' }, 429, 60);
    }
    return json(
      { error: /timeout/i.test(String(e)) ? 'capture_timeout' : 'page_unavailable' },
      502
    );
  }
}
export async function boundedBody(request: Request, limit = MAX_JSON_BODY_BYTES) {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (contentLength > limit) {
    throw new CaptureError('invalid_fields', 413);
  }

  if (!request.body) {
    throw new CaptureError('invalid_fields', 400);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    received += value.byteLength;
    if (received > limit) {
      await reader.cancel();
      throw new CaptureError('invalid_fields', 413);
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}
async function readJson(request: Request) {
  const bytes = await boundedBody(request);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new CaptureError('invalid_fields', 400);
  }
}

interface DeviceSummary {
  name: string;
  width: number;
  height: number;
}

interface DeviceGroups {
  iPhone: DeviceSummary[];
  iPad: DeviceSummary[];
  'Google Pixel': DeviceSummary[];
  'Samsung Galaxy S': DeviceSummary[];
  'Other Android': DeviceSummary[];
  Desktop: DeviceSummary[];
}

function groupDevices(): DeviceGroups {
  const grouped: DeviceGroups = {
    iPhone: [],
    iPad: [],
    'Google Pixel': [],
    'Samsung Galaxy S': [],
    'Other Android': [],
    Desktop: [],
  };

  for (const [name, device] of Object.entries(DEVICE_PRESETS)) {
    const deviceInfo = {
      name: device.name,
      width: device.viewport.width,
      height: device.viewport.height,
    };

    if (name.includes('iPhone')) grouped.iPhone.push(deviceInfo);
    else if (name.includes('iPad')) grouped.iPad.push(deviceInfo);
    else if (name.includes('Pixel')) grouped['Google Pixel'].push(deviceInfo);
    else if (name.includes('Samsung Galaxy S')) grouped['Samsung Galaxy S'].push(deviceInfo);
    else if (
      name.includes('OnePlus') ||
      name.includes('Xiaomi') ||
      name.includes('Samsung Galaxy Tab')
    ) {
      grouped['Other Android'].push(deviceInfo);
    } else if (name.includes('Desktop') || name.includes('MacBook') || name.includes('Laptop')) {
      grouped.Desktop.push(deviceInfo);
    }
  }

  return grouped;
}
