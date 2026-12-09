import homepage from '../../public/demo.html';
import sharp from 'sharp';
import { MAX_BACKGROUND_UPLOAD, normalizeBackground } from '../capture/composer';
import type { Composer } from '../capture/composer-options';
import { zipSync } from 'fflate';
import { BatchQueue, MAX_ZIP_BYTES } from '../capture/batch';
import { DEVICE_PRESETS, getDevice } from '../core/devices';
import {
  CaptureError,
  captureFilename,
  modes,
  themes,
  type Mode,
  type Theme,
} from '../capture/input';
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
  editKeys,
  optionalId,
  ratioOverlays,
  fields,
  formats,
  isId,
  number,
  overlay,
  readmeOptions,
  ratios,
  type Edit,
  type ReadmeOptions,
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

async function readJson(request: Request, keys: readonly string[], maxBytes = 16384) {
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    throw new CaptureError('invalid_fields', 415);
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > maxBytes) throw new CaptureError('body_too_large', 413);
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
  const data =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
  return new Response(data, {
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

async function readNamedLogo(request: Request) {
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
  return { name: brandName, logo };
}

function validatedEdit(input: Record<string, unknown>, composerDefaults?: Composer) {
  const brandId = optionalId(input.brandId);
  const config = edit(
    input,
    brandId ? store.brand(brandId).overlay : defaultOverlay,
    composerDefaults
  );
  if (config.background?.imageAssetId) store.background(config.background.imageAssetId);
  if (config.background?.type === 'image' && !config.background.imageAssetId) {
    throw new CaptureError('background_missing', 422);
  }
  if (brandId) store.logoAsset(brandId, config.logoId);
  return config;
}

async function readCaptureEdit(request: Request, captureId?: string) {
  const input = await readJson(
    request,
    captureId ? [...editKeys, 'presetId', 'fromSaved'] : editKeys
  );
  const { presetId, fromSaved, ...overrides } = input;
  if (fromSaved !== undefined && typeof fromSaved !== 'boolean') {
    throw new CaptureError('invalid_fields', 400);
  }
  if (presetId === undefined && !fromSaved) return validatedEdit(overrides);
  const selectedBrand = overrides.brandId === undefined ? undefined : optionalId(overrides.brandId);
  const ratio =
    overrides.ratio === undefined ? undefined : choice(overrides.ratio, ratios, 'original');
  const base =
    presetId === undefined
      ? store.capture(captureId!).editor
      : store.initialEdit(selectedBrand, optionalId(presetId), ratio);
  const brandId = selectedBrand === undefined ? base.brandId : selectedBrand;
  const sameBrand = brandId === base.brandId;
  const rule = sameBrand ? base.overlay : brandId ? store.brand(brandId).overlay : defaultOverlay;
  return validatedEdit(
    {
      ...base,
      ...overrides,
      brandId,
      logoId:
        overrides.logoId === undefined ? (sameBrand ? base.logoId : undefined) : overrides.logoId,
      overlay: overlay(overrides.overlay, rule),
    },
    base
  );
}

const images = new Map<string, Buffer>();
const rendering = new Map<string, Promise<Buffer>>();
let cachedBytes = 0;
function cachedImage(key: string, render: () => Promise<Buffer>) {
  const existing = images.get(key);
  if (existing) {
    images.delete(key);
    images.set(key, existing);
    return Promise.resolve(existing);
  }
  const pending = rendering.get(key);
  if (pending) return pending;
  const job = imageJob(async () => {
    const bytes = await render();
    if (bytes.length <= 4 * 1024 * 1024 && !images.has(key)) {
      images.set(key, bytes);
      cachedBytes += bytes.length;
      while (images.size > 64 || cachedBytes > 8 * 1024 * 1024) {
        const oldest = images.keys().next().value!;
        cachedBytes -= images.get(oldest)!.length;
        images.delete(oldest);
      }
    }
    return bytes;
  }).finally(() => rendering.delete(key));
  rendering.set(key, job);
  return job;
}

function renderedCapture(id: string, config: Edit, preview = false) {
  store.capture(id);
  const logo = config.brandId ? store.logoAsset(config.brandId, config.logoId) : null;
  const { brandId: _brandId, logoId: _logoId, ...visual } = config;
  const flattenPreview =
    preview && config.format === 'jpeg' && (config.canvas || config.background || config.card);
  const outputFormat = flattenPreview ? 'jpeg-preview' : preview ? 'png' : config.format;
  const key = JSON.stringify([id, logo, { ...visual, format: outputFormat }]);
  return cachedImage(key, () =>
    renderImage(
      store.original(id),
      config.brandId ? store.logo(config.brandId, config.logoId) : null,
      config,
      preview,
      config.background?.type === 'image' && config.background.imageAssetId
        ? store.backgroundImage(config.background.imageAssetId)
        : undefined
    )
  );
}

async function takeCapture(
  url: unknown,
  options: { mode: Mode; theme: Theme; readme: ReadmeOptions; edit: Edit }
) {
  const result = await captures.take(url, options.mode, options.theme, undefined, options.readme);
  if (result.screenshot.length > MAX_ORIGINAL) throw new CaptureError('page_too_large', 422);
  const { width, height } = await sharp(result.screenshot).metadata();
  const capture = store.addCapture(
    {
      url: result.url,
      mode: result.mode,
      theme: result.theme,
      width,
      height,
      title: (result.title || result.url).slice(0, 250),
    },
    result.screenshot,
    options.edit
  );
  return { capture, timing: result.timing };
}

const batches = new BatchQueue(async (url, options) => {
  await captures.waitForIdle();
  return (await takeCapture(url, options)).capture;
});
let zipPending = false;

async function batchZip(id: string) {
  const batch = batches.get(id)!;
  if (batch.active || zipPending) throw new CaptureError('batch_busy', 429);
  const files: Record<string, Uint8Array> = {};
  let bytes = 0;
  zipPending = true;
  try {
    for (const item of batch.items) {
      if (!item.capture) continue;
      // History may normalize a reference when a logo or brand was removed.
      const capture = store.capture(item.capture.id);
      const edit = store.availableEdit(item.capture.editor);
      const output = await renderedCapture(capture.id, edit);
      bytes += output.length;
      if (bytes > MAX_ZIP_BYTES) throw new CaptureError('zip_too_large', 422);
      files[captureFilename(capture, edit.format)] = output;
    }
    if (bytes === 0) throw new CaptureError('batch_empty', 422);
    // The images are already compressed. Keep the bounded archive in memory.
    return new Response(zipSync(files, { level: 0 }), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="lonoup-batch-' + id.slice(0, 8) + '.zip"',
      },
    });
  } finally {
    zipPending = false;
  }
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
    if (batches.get()?.active) throw new CaptureError('capture_busy', 429);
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
  const [resource, id, action, extra, tail] = path.slice(prefix.length).split('/');
  if (
    tail !== undefined ||
    (extra !== undefined && (resource !== 'brands' || action !== 'logos' || !isId(extra))) ||
    (id !== undefined && !isId(id))
  ) {
    throw new CaptureError('not_found', 404);
  }

  if (resource === 'defaults' && !id && method === 'GET') return json(store.initialEdit());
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
        'defaultPresetId',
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
          defaultPresetId:
            input.defaultPresetId === undefined
              ? current.defaultPresetId
              : optionalId(input.defaultPresetId),
          defaultEdit:
            input.defaultEdit === undefined
              ? current.defaultEdit
              : input.defaultEdit === null
                ? null
                : validatedEdit({ ...fields(input.defaultEdit, editKeys), brandId: brand }),
        })
      );
    }
  }
  if (resource === 'brands') {
    if (!id && method === 'GET') return json(store.brands());
    if (!id && method === 'POST') {
      const { name, logo } = await readNamedLogo(request);
      return json(store.createBrand(name, logo, defaultOverlay), 201);
    }
    if (id && action === 'logo' && method === 'GET') return image(store.logo(id));
    if (id && action === 'logo-library' && method === 'POST') {
      const { name, logo } = await readNamedLogo(request);
      return json(store.addLogo(id, name, logo), 201);
    }
    if (id && action === 'logos' && extra && method === 'GET') return image(store.logo(id, extra));
    if (id && action === 'logos' && extra && method === 'DELETE') {
      store.deleteLogo(id, extra);
      return deleted();
    }
    if (id && action === 'logos' && !extra && method === 'POST') {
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
  if (resource === 'batches') {
    if (!action && method === 'GET') return json(batches.get(id));
    if (!id && method === 'POST') {
      const input = await readJson(
        request,
        ['urls', 'mode', 'theme', 'readme', 'brandId', 'presetId'],
        32768
      );
      const settings = store.settings();
      return json(
        batches.start(input.urls, {
          mode: choice(input.mode, modes, settings.captureMode),
          theme: choice(input.theme, themes, settings.theme),
          readme: readmeOptions(input.readme),
          edit: store.initialEdit(
            input.brandId === undefined ? undefined : optionalId(input.brandId),
            input.presetId === undefined ? undefined : optionalId(input.presetId)
          ),
        }),
        202
      );
    }
    if (id && action === 'cancel' && method === 'POST') return json(batches.cancel(id));
    if (id && action === 'retry' && method === 'POST') {
      const input = await readJson(request, ['index']);
      return json(batches.retry(id, input.index));
    }
    if (id && action === 'zip' && method === 'GET') return batchZip(id);
  }
  if (resource === 'backgrounds' && !action) {
    if (!id && method === 'GET') return json(store.backgrounds());
    if (id && method === 'GET') return image(store.backgroundImage(id), 'webp');
    if (id && method === 'DELETE') {
      store.deleteBackground(id);
      return deleted();
    }
    if (!id && method === 'POST') {
      if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
        throw new CaptureError('invalid_fields', 415);
      }
      const form = await request.formData().catch(() => null);
      const file = form?.get('image');
      if (!form || !(file instanceof File) || Array.from(form.keys()).length !== 2) {
        throw new CaptureError('invalid_background', 422);
      }
      if (file.size > MAX_BACKGROUND_UPLOAD) throw new CaptureError('upload_too_large', 413);
      const label = name(form.get('name'));
      const asset = await imageJob(async () =>
        normalizeBackground(new Uint8Array(await file.arrayBuffer()))
      );
      return json(store.addBackground(label, asset), 201);
    }
  }
  if (resource === 'presets' && !action) {
    if (method === 'GET') return json(id ? store.preset(id) : store.presets());
    if ((!id && method === 'POST') || (id && method === 'PATCH')) {
      const input = await readJson(request, ['name', 'edit', 'overlays']);
      const config = validatedEdit(fields(input.edit, editKeys));
      const rules = input.overlays === undefined ? {} : ratioOverlays(input.overlays);
      return json(store.savePreset(id, name(input.name), config, rules), id ? 200 : 201);
    }
    if (id && method === 'DELETE') {
      store.deletePreset(id);
      return deleted();
    }
  }
  if (resource === 'captures') {
    if (!id && method === 'GET') return json(store.captures());
    if (!id && method === 'POST') {
      const input = await readJson(request, [
        'url',
        'mode',
        'theme',
        'readme',
        'brandId',
        'presetId',
        'edit',
      ]);
      const settings = store.settings();
      if (
        input.edit !== undefined &&
        (input.brandId !== undefined || input.presetId !== undefined)
      ) {
        throw new CaptureError('invalid_fields', 400);
      }
      const config =
        input.edit === undefined
          ? store.initialEdit(
              input.brandId === undefined ? undefined : optionalId(input.brandId),
              input.presetId === undefined ? undefined : optionalId(input.presetId)
            )
          : validatedEdit(fields(input.edit, editKeys));
      if (batches.get()?.active) throw new CaptureError('capture_busy', 429);
      const { capture, timing } = await takeCapture(input.url, {
        mode: choice(input.mode, modes, settings.captureMode),
        theme: choice(input.theme, themes, settings.theme),
        readme: readmeOptions(input.readme),
        edit: config,
      });
      const response = json(capture, 201);
      response.headers.set(
        'Server-Timing',
        'browser;dur=' + timing.browser.toFixed(1) + ', capture;dur=' + timing.capture.toFixed(1)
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
    if (id && action === 'thumbnail' && method === 'GET') {
      store.capture(id);
      return image(
        await cachedImage('thumb:' + id, () =>
          sharp(store.original(id))
            .resize(160, 100, { fit: 'cover', position: 'attention' })
            .webp({ quality: 75 })
            .toBuffer()
        ),
        'webp'
      );
    }
    if (id && (action === 'preview' || action === 'export') && method === 'POST') {
      const config = await readCaptureEdit(request, id);
      const preview = action === 'preview';
      const bytes = await renderedCapture(id, config, preview);
      if (!preview) store.saveEdit(id, config);
      return image(
        bytes,
        preview ? 'png' : config.format,
        preview ? undefined : captureFilename(store.capture(id), config.format)
      );
    }
  }
  throw new CaptureError('not_found', 404);
}

const server = Bun.serve({
  port,
  hostname,
  development: false,
  maxRequestBodySize: MAX_BACKGROUND_UPLOAD + 16384,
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
  await batches.close();
  await captures.close();
  store.close();
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
