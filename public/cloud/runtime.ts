import { zipSync } from 'fflate';
import { BatchQueue, MAX_ZIP_BYTES, type Options } from '../../src/capture/batch';
import {
  resolveEdit,
  MAX_BRANDS,
  MAX_BACKGROUND_STORAGE,
  MAX_BACKGROUNDS,
  MAX_CAPTURES,
  MAX_CAPTURE_BYTES,
} from '../../src/capture/defaults';
import { captureFilename, CaptureError, targetUrl } from '../../src/capture/input';
import { edit, defaultOverlay, overlay, ratioOverlays } from '../../src/capture/schema';
import { upload, render, thumbnail } from './canvas';
import { file, library, type State, type Capture } from './storage';

const uid = () => crypto.randomUUID();
function fail(code: string): never {
  throw new CaptureError(code, 422);
}
function name(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 80 ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  ) {
    fail('invalid_name');
  }
  return value.trim();
}
function validate(s: State, value: unknown) {
  const config = edit(value);
  if (config.brandId) {
    const b = s.brands.find((b) => b.id === config.brandId);
    if (!b) fail('brand_missing');
    if (config.logoId && !b.logos.some((l) => l.id === config.logoId)) fail('logo_missing');
  }
  if (
    (config.background?.imageAssetId || config.background?.type === 'image') &&
    !s.backgrounds.some((a) => a.id === config.background?.imageAssetId)
  ) {
    fail('background_missing');
  }
  return config;
}
function defaults(
  s: State,
  {
    brandId,
    presetId = s.settings.defaultPresetId,
  }: { brandId?: string | null; presetId?: string | null } = {}
) {
  return validate(
    s,
    resolveEdit(
      s.settings,
      (id) => s.presets.find((p) => p.id === id) ?? fail('preset_missing'),
      (id) => s.brands.find((b) => b.id === id)?.overlay ?? fail('brand_missing'),
      brandId,
      presetId
    )
  );
}
function references(s: State) {
  return [
    ...s.captures.map((c) => c.editor),
    ...s.presets.map((p) => p.edit),
    ...(s.settings.defaultEdit ? [s.settings.defaultEdit] : []),
  ];
}

const deadline = () => Number(document.documentElement.dataset.retryAt ?? 0);
function cooldown(seconds: number) {
  const time = Date.now() + seconds * 1000;
  document.documentElement.dataset.retryAt = String(time);
  try {
    localStorage.setItem('lonoup-retry', String(time));
  } catch {
    /* Server still enforces pacing. */
  }
}
try {
  document.documentElement.dataset.retryAt = localStorage.getItem('lonoup-retry') ?? '0';
} catch {
  /* Optional hint. */
}
window.addEventListener('storage', (e) => {
  if (e.key === 'lonoup-retry') document.documentElement.dataset.retryAt = e.newValue ?? '0';
});

async function take(url: string, { edit: editor, mode, theme, readme }: Options) {
  targetUrl(url);
  return navigator.locks.request('lonoup-session', { ifAvailable: true }, async (lock) => {
    if (!lock) fail('capture_busy');
    if (deadline() > Date.now()) fail('cloud_wait');
    cooldown(21);
    const response = await fetch('/api/capture', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, mode, theme, readme }),
    }).catch(() => fail('page_unavailable'));
    if (!response.ok || !response.headers.has('X-Capture')) {
      const retry = response.headers.get('Retry-After');
      if (retry) {
        cooldown(
          Math.max(21, Number(retry) || Math.ceil((Date.parse(retry) - Date.now()) / 1000) || 60)
        );
      }
      const result = await response.json().catch(() => ({}));
      if ([400, 403, 415].includes(response.status)) cooldown(0);
      fail(result.error ?? (response.status === 429 ? 'cloud_quota' : 'cloud_access'));
    }
    const blob = await response.blob();
    if (blob.size > 24 * 1024 ** 2 || blob.type !== 'image/png') fail('page_too_large');
    const info = JSON.parse(decodeURIComponent(response.headers.get('X-Capture')!));
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    bitmap.close();
    if (width * height > 16e6 || height > 10000 || width !== info.width || height !== info.height) {
      fail('page_too_large');
    }
    const id = uid();
    const record: Capture = {
      ...info,
      id,
      bytes: blob.size,
      editor,
      createdAt: new Date().toISOString(),
      originalUrl: 'captures/' + id + '/original',
    };
    try {
      return await library((s, files) => {
        validate(s, editor);
        files.set(id, blob);
        s.captures.unshift(record);
        let total = 0;
        s.captures = s.captures.filter((c, i) => {
          total += c.bytes;
          if (i < MAX_CAPTURES && total <= MAX_CAPTURE_BYTES) return true;
          files.set(c.id, null);
          files.set('thumb:' + c.id, null);
          return false;
        });
        return record;
      }, true);
    } catch (error) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = captureFilename(record, 'png');
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      throw error;
    }
  });
}

const checkpoint = async () => {
  try {
    sessionStorage.setItem('lonoup-batch', JSON.stringify(queue.snapshot()));
  } catch {
    /* Committed captures remain in History. */
  }
};
const queue: BatchQueue = new BatchQueue(take, checkpoint, async () => {
  while (deadline() > Date.now() && queue.get()?.items.some((i) => i.state === 'pending')) {
    await new Promise((r) => setTimeout(r, 250));
  }
});
try {
  const snapshot = sessionStorage.getItem('lonoup-batch');
  if (snapshot) queue.restore(JSON.parse(snapshot));
} catch {
  /* The tab has no usable snapshot. */
}

async function archive(id: string) {
  const batch = queue.get(id)!;
  if (batch.active) fail('batch_busy');
  return library(async (s) => {
    const entries: Record<string, Uint8Array> = {};
    let bytes = 0;
    for (const { capture } of batch.items) {
      if (!capture) continue;
      if (!s.captures.some((c) => c.id === capture.id)) fail('capture_missing');
      const config = validate(s, capture.editor);
      const result = await render(capture.id, config, false, file);
      bytes += result.size;
      if (bytes > MAX_ZIP_BYTES) fail('zip_too_large');
      entries[captureFilename(capture, config.format)] = new Uint8Array(await result.arrayBuffer());
    }
    if (!bytes) fail('batch_empty');
    return new Response(zipSync(entries, { level: 0 }) as Uint8Array<ArrayBuffer>, {
      headers: { 'Content-Type': 'application/zip' },
    });
  });
}

type Payload = Partial<Options> & {
  brandId?: string | null;
  presetId?: string | null;
  url: string;
  urls: string[];
  index: number;
  name: string;
  overlays: unknown;
  overlay: unknown;
};
export async function dispatch(path: string, method: string, data?: object): Promise<Response> {
  const [resource, id, action, extra] = path.split('/');
  const input = (data ?? {}) as Payload;
  const json = Response.json.bind(Response);
  if (resource === 'batches') {
    if (!id && method === 'POST') {
      const config = await library((s) => defaults(s, input));
      queue.start(input.urls, {
        mode: input.mode!,
        theme: input.theme!,
        readme: input.readme!,
        edit: config,
      });
    } else if (id && action === 'cancel') queue.cancel(id);
    else if (id && action === 'retry') queue.retry(id, input.index);
    else if (id && action === 'zip') return archive(id);
    if (method === 'POST') await checkpoint();
    return json(queue.get(id));
  }
  if (resource === 'captures' && !id && method === 'POST') {
    if (queue.get()?.active) fail('capture_busy');
    const config = await library((s) => (input.edit ? validate(s, input.edit) : defaults(s)));
    return json(
      await take(input.url, {
        mode: input.mode!,
        theme: input.theme!,
        readme: input.readme!,
        edit: config,
      })
    );
  }
  return library(
    async (s, files) => {
      const form = data instanceof FormData ? data : undefined;
      if (resource === 'settings') {
        if (method === 'PATCH') {
          Object.assign(s.settings, data);
          if (s.settings.defaultEdit) validate(s, s.settings.defaultEdit);
          defaults(s);
        }
        return json(s.settings);
      }
      if (resource === 'defaults') return json(defaults(s));
      if (resource === 'brands') {
        if (!id) {
          if (!form) return json(s.brands);
          if (s.brands.length >= MAX_BRANDS) fail('brand_limit');
          const key = uid();
          files.set(key, (await upload(form.get('logo') as File, true)).blob);
          s.brands.push({
            id: key,
            name: name(form.get('name')),
            logos: [],
            overlay: defaultOverlay,
            logoUrl: 'brands/' + key + '/logo',
          });
          if (s.brands.length === 1) s.settings.defaultBrandId = key;
        } else {
          const brand = s.brands.find((b) => b.id === id) ?? fail('brand_missing');
          if (method === 'DELETE') {
            if (extra) {
              files.set(extra, null);
              brand.logos = brand.logos.filter((l) => l.id !== extra);
            } else {
              s.brands = s.brands.filter((b) => b !== brand);
              if (s.settings.defaultBrandId === id) s.settings.defaultBrandId = null;
              files.set(id, null);
              for (const logo of brand.logos) files.set(logo.id, null);
            }
            for (const config of references(s)) {
              if (config.brandId === id) {
                if (!extra) config.brandId = null;
                if (!extra || config.logoId === extra) delete config.logoId;
              }
            }
          } else if (action === 'logo-library' && form) {
            if (brand.logos.length >= 4) fail('logo_limit');
            const key = uid();
            files.set(key, (await upload(form.get('logo') as File, true)).blob);
            brand.logos.push({ id: key, name: name(form.get('name')) });
          } else if (data instanceof File) files.set(id, (await upload(data, true)).blob);
          else {
            brand.name = name(input.name);
            brand.overlay = overlay(input.overlay);
          }
        }
        s.brands.sort((a, b) => a.name.localeCompare(b.name));
        return json(s.brands);
      }
      if (resource === 'backgrounds') {
        if (form) {
          const { blob, width, height } = await upload(form.get('image') as File, false);
          if (
            s.backgrounds.length >= MAX_BACKGROUNDS ||
            s.backgrounds.reduce((n, a) => n + a.bytes, blob.size) > MAX_BACKGROUND_STORAGE
          ) {
            fail('background_limit');
          }
          const asset = {
            id: uid(),
            width,
            height,
            bytes: blob.size,
            name: name(form.get('name')),
          };
          files.set(asset.id, blob);
          s.backgrounds.unshift(asset);
          return json(asset);
        }
        if (id && method === 'DELETE') {
          if (references(s).some((c) => c.background?.imageAssetId === id)) {
            fail('background_in_use');
          }
          s.backgrounds = s.backgrounds.filter((a) => a.id !== id);
          files.set(id, null);
        }
        return json(s.backgrounds);
      }
      if (resource === 'presets') {
        if (method === 'GET') return json(s.presets);
        if (id && !s.presets.some((p) => p.id === id)) fail('preset_missing');
        s.presets = s.presets.filter((p) => p.id !== id);
        if (method === 'DELETE') {
          if (s.settings.defaultPresetId === id) s.settings.defaultPresetId = null;
          return json(null);
        }
        const label = name(input.name);
        if (s.presets.length >= 40) fail('preset_limit');
        if (s.presets.some((p) => p.name.toLowerCase() === label.toLowerCase())) {
          fail('preset_name_taken');
        }
        const preset = {
          id: id ?? uid(),
          name: label,
          edit: validate(s, input.edit),
          overlays: ratioOverlays(input.overlays),
        };
        s.presets.push(preset);
        s.presets.sort((a, b) => a.name.localeCompare(b.name));
        return json(preset);
      }
      if (resource === 'captures') {
        if (!id) return json(s.captures);
        const c = s.captures.find((c) => c.id === id) ?? fail('capture_missing');
        if (method === 'DELETE') {
          s.captures = s.captures.filter((v) => v !== c);
          files.set(id, null);
          files.set('thumb:' + id, null);
          return json(null);
        }
        if (action === 'original') return new Response(await file(id));
        if (method === 'GET') return json(c);
        const config = validate(s, data);
        if (action !== 'preview') c.editor = config;
        if (method === 'PATCH') return json(config);
        const result = await render(id, config, action === 'preview', file);
        return new Response(result, {
          headers: {
            'Content-Disposition':
              'attachment; filename="' + captureFilename(c, config.format) + '"',
          },
        });
      }
      return fail('not_found');
    },
    method !== 'GET' && action !== 'preview'
  );
}
export async function loadAsset(image: HTMLImageElement, path: string) {
  const [, id, action, extra] = path.split('/');
  const blob =
    action === 'thumbnail'
      ? await library(async (s, changes) => {
          if (!s.captures.some((c) => c.id === id)) fail('capture_missing');
          const key = 'thumb:' + id;
          try {
            return await file(key);
          } catch {
            const small = await thumbnail(await file(id!));
            changes.set(key, small);
            return small;
          }
        })
      : await file(extra ?? id!);
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
}
