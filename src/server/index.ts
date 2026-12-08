import homepage from '../../public/demo.html';
import sharp from 'sharp';
import { DEVICE_PRESETS, getDevice } from '../core/devices';
import { CaptureError, modes, themes } from '../capture/input';
import {
  cropGeometry,
  MAX_ORIGINAL,
  MAX_UPLOAD,
  normalizeLogo,
  renderImage,
} from '../capture/images';
import {
  choice,
  defaultOverlay,
  edit,
  fields,
  formats,
  isId,
  number,
  overlay,
  readmeOptions,
} from '../capture/schema';
import { CaptureService } from '../capture/service';
import { CaptureStore } from '../capture/store';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const hostname = process.env.CAPTURE_CONTAINER_BIND === '1' ? '0.0.0.0' : '127.0.0.1';
const allowedHosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
if (port === 80) {
  allowedHosts.add('localhost');
  allowedHosts.add('127.0.0.1');
}
const store = new CaptureStore(process.env.CAPTURE_DATA_DIR ?? '.capture-data');
const captures = new CaptureService();
let imageJobs = 0;

async function imageJob<T>(work: () => Promise<T>) {
  if (imageJobs >= 2) throw new CaptureError('image_busy', 429);
  imageJobs++;
  try {
    return await work();
  } finally {
    imageJobs--;
  }
}

const json = (data: unknown, status = 200) => Response.json(data, { status });
const deleted = () => new Response(null, { status: 204 });

async function readJson(request: Request, keys: readonly string[]) {
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    throw new CaptureError('invalid_fields', 415);
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > 16384) throw new CaptureError('body_too_large', 413);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new CaptureError('invalid_fields', 400);
  }
  return fields(value, keys);
}

function name(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 80 ||
    Array.from(value).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
    )
  ) {
    throw new CaptureError('invalid_name', 400);
  }
  return value.trim();
}

function image(bytes: Buffer, format = 'png', filename?: string) {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/' + format,
      ...(filename ? { 'Content-Disposition': 'attachment; filename="' + filename + '"' } : {}),
    },
  });
}

async function readUpload(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim();
  if (type !== 'image/png' && type !== 'image/webp') throw new CaptureError('invalid_logo', 415);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_UPLOAD) throw new CaptureError('upload_too_large', 413);
  return imageJob(() => normalizeLogo(bytes));
}

async function readNewBrand(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
    throw new CaptureError('invalid_fields', 415);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new CaptureError('invalid_fields', 400);
  }
  const entries = Array.from(form.keys());
  if (entries.length !== 2 || !entries.includes('name') || !entries.includes('logo')) {
    throw new CaptureError('invalid_fields', 400);
  }
  const brandName = name(form.get('name'));
  const file = form.get('logo');
  if (!(file instanceof File)) throw new CaptureError('invalid_logo', 422);
  if (file.size > MAX_UPLOAD) throw new CaptureError('upload_too_large', 413);
  const logo = await imageJob(async () => normalizeLogo(new Uint8Array(await file.arrayBuffer())));
  return store.createBrand(brandName, logo, defaultOverlay);
}

async function readCaptureEdit(request: Request) {
  const input = await readJson(request, [
    'ratio',
    'zoom',
    'x',
    'y',
    'overlay',
    'brandId',
    'format',
  ]);
  return edit(
    input,
    typeof input.brandId === 'string' && isId(input.brandId)
      ? store.brand(input.brandId).overlay
      : defaultOverlay
  );
}

async function api(request: Request, path: string) {
  const method = request.method;
  if (path === '/health' && method === 'GET') return json({ status: 'healthy' });
  if (path === '/devices' && method === 'GET') {
    const groups: Record<string, { name: string; width: number; height: number }[]> = {
      iPhone: [],
      iPad: [],
      'Google Pixel': [],
      'Samsung Galaxy S': [],
      'Other Android': [],
      Desktop: [],
    };
    for (const device of Object.values(DEVICE_PRESETS)) {
      const group =
        Object.keys(groups)
          .slice(0, 4)
          .find((group) => device.name.includes(group === 'Google Pixel' ? 'Pixel' : group)) ??
        (/Desktop|MacBook|Laptop/.test(device.name) ? 'Desktop' : 'Other Android');
      groups[group]!.push({
        name: device.name,
        width: device.viewport.width,
        height: device.viewport.height,
      });
    }
    return json({ success: true, devices: groups });
  }
  if (path === '/screenshot' && method === 'POST') {
    const value = await readJson(request, [
      'url',
      'width',
      'height',
      'format',
      'fullPage',
      'device',
      'quality',
      'type',
      'darkMode',
    ]);
    if (
      typeof value.url !== 'string' ||
      (value.fullPage !== undefined && typeof value.fullPage !== 'boolean') ||
      (value.darkMode !== undefined && typeof value.darkMode !== 'boolean') ||
      (value.device !== undefined && (typeof value.device !== 'string' || !getDevice(value.device)))
    ) {
      throw new CaptureError('invalid_fields', 400);
    }
    const type = choice(value.type, formats, 'webp');
    const format = choice(value.format, ['json', 'image'], 'json');
    const result = await captures.take(
      value.url,
      value.fullPage ? 'full' : 'viewport',
      value.darkMode ? 'dark' : 'light',
      {
        url: value.url,
        type,
        device: value.device as string | undefined,
        width: Math.round(number(value.width, 1, 1920, 1920)),
        height: Math.round(number(value.height, 1, 1080, 1080)),
        quality: Math.round(number(value.quality, 1, 100, 90)),
      }
    );
    return format === 'image'
      ? image(result.screenshot, type)
      : json({
          success: true,
          title: result.title,
          description: result.description,
          screenshot: result.screenshot.toString('base64'),
          metadata: result.metadata,
        });
  }
  const prefix = '/api/v1/';
  if (!path.startsWith(prefix)) throw new CaptureError('not_found', 404);
  const [resource, id, action, extra] = path.slice(prefix.length).split('/');
  if (extra !== undefined || (id !== undefined && !isId(id))) {
    throw new CaptureError('not_found', 404);
  }

  if (resource === 'settings' && !id) {
    if (method === 'GET') return json(store.settings());
    if (method === 'PATCH') {
      const input = await readJson(request, [
        'language',
        'appearance',
        'theme',
        'captureMode',
        'defaultBrandId',
        'defaultEdit',
      ]);
      const current = store.settings();
      const brand =
        input.defaultBrandId === undefined ? current.defaultBrandId : input.defaultBrandId;
      if (brand !== null && (typeof brand !== 'string' || !isId(brand))) {
        throw new CaptureError('invalid_fields', 400);
      }
      return json(
        store.updateSettings({
          language: choice(input.language, ['en', 'vi'] as const, current.language),
          appearance: choice(input.appearance, ['system', ...themes] as const, current.appearance),
          theme: choice(input.theme, themes, current.theme),
          captureMode: choice(input.captureMode, modes, current.captureMode),
          defaultBrandId: brand,
          defaultEdit:
            input.defaultEdit === undefined
              ? current.defaultEdit
              : input.defaultEdit === null
                ? null
                : { ...edit(input.defaultEdit), brandId: brand },
        })
      );
    }
  }
  if (resource === 'brands') {
    if (!id && method === 'GET') return json(store.brands());
    if (!id && method === 'POST') return json(await readNewBrand(request), 201);
    if (id && action === 'logo' && method === 'GET') return image(store.logo(id));
    if (id && action === 'logos' && method === 'POST') {
      return json(store.updateBrand(id, { logo: await readUpload(request) }));
    }
    if (id && !action && method === 'PATCH') {
      const input = await readJson(request, ['name', 'overlay']);
      const brand = store.brand(id);
      return json(
        store.updateBrand(id, {
          name: input.name === undefined ? undefined : name(input.name),
          overlay: input.overlay === undefined ? undefined : overlay(input.overlay, brand.overlay),
        })
      );
    }
    if (id && !action && method === 'DELETE') {
      store.deleteBrand(id);
      return deleted();
    }
  }
  if (resource === 'captures') {
    if (!id && method === 'GET') return json(store.captures());
    if (!id && method === 'POST') {
      const input = await readJson(request, ['url', 'mode', 'theme', 'readme']);
      const settings = store.settings();
      const result = await captures.take(
        input.url,
        choice(input.mode, modes, settings.captureMode),
        choice(input.theme, themes, settings.theme),
        undefined,
        readmeOptions(input.readme)
      );
      if (result.screenshot.length > MAX_ORIGINAL) throw new CaptureError('page_too_large', 422);
      const { width, height } = await sharp(result.screenshot).metadata();
      const response = json(
        store.addCapture(
          {
            url: result.url,
            mode: result.mode,
            theme: result.theme,
            width,
            height,
            title: (result.title || result.url).slice(0, 250),
          },
          result.screenshot
        ),
        201
      );
      response.headers.set(
        'Server-Timing',
        'browser;dur=' +
          result.timing.browser.toFixed(1) +
          ', capture;dur=' +
          result.timing.capture.toFixed(1)
      );
      return response;
    }
    if (id && !action && method === 'GET') return json(store.capture(id));
    if (id && !action && method === 'PATCH') {
      const config = await readCaptureEdit(request);
      const { width, height } = store.capture(id);
      cropGeometry(width, height, config);
      store.saveEdit(id, config);
      return json(config);
    }
    if (id && !action && method === 'DELETE') {
      store.deleteCapture(id);
      return deleted();
    }
    if (id && action === 'original' && method === 'GET') return image(store.original(id));
    if (id && (action === 'preview' || action === 'export') && method === 'POST') {
      const config = await readCaptureEdit(request);
      const preview = action === 'preview';
      return imageJob(async () => {
        const bytes = await renderImage(
          store.original(id),
          config.brandId ? store.logo(config.brandId) : null,
          config,
          preview
        );
        if (!preview) store.saveEdit(id, config);
        return image(
          bytes,
          preview ? 'png' : config.format,
          preview
            ? undefined
            : 'capture-' + id.slice(0, 8) + '.' + (config.format === 'jpeg' ? 'jpg' : config.format)
        );
      });
    }
  }
  throw new CaptureError('not_found', 404);
}

const server = Bun.serve({
  port,
  hostname,
  development: false,
  maxRequestBodySize: MAX_UPLOAD + 16384,
  idleTimeout: 70,
  routes: { '/': homepage },
  async fetch(request) {
    const url = new URL(request.url);
    try {
      const origin = request.headers.get('origin');
      const site = request.headers.get('sec-fetch-site');
      if (
        !allowedHosts.has(request.headers.get('host') ?? '') ||
        (origin && origin !== url.origin) ||
        (site && site !== 'same-origin' && site !== 'none')
      ) {
        throw new CaptureError('forbidden_origin', 403);
      }
      const response = await api(request, url.pathname);
      response.headers.set('Cache-Control', 'no-store');
      response.headers.set('X-Content-Type-Options', 'nosniff');
      response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
      return response;
    } catch (error) {
      if (error instanceof CaptureError) return json({ error: error.code }, error.status);
      console.error('Capture request failed', error instanceof Error ? error.name : 'Error');
      return json({ error: 'internal_error' }, 500);
    }
  },
});

console.log('LonoUp Capture is available at http://127.0.0.1:' + port);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await server.stop();
  await captures.close();
  store.close();
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
