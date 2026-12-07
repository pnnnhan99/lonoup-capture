import { copy } from './locale';
import type { CaptureStore } from '../src/capture/store';
import type { Edit, Overlay } from '../src/capture/schema';

type Brand = ReturnType<CaptureStore['brand']>;
type Capture = ReturnType<CaptureStore['capture']>;
type Settings = ReturnType<CaptureStore['settings']>;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => el<HTMLInputElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const preview = el<HTMLImageElement>('preview-image');
const editor = el<HTMLFieldSetElement>('editor-controls');
const brandDialog = el<HTMLDialogElement>('brand-dialog');
const deleteDialog = el<HTMLDialogElement>('delete-dialog');
const defaults: Overlay = { position: 'bottom-right', size: 0.18, opacity: 1, padding: 0.04 };
const positions = ['top-left', 'top-right', 'center', 'bottom-left', 'bottom-right'];
let settings: Settings = {
  language: 'en',
  appearance: 'system',
  theme: 'light',
  captureMode: 'auto',
  defaultBrandId: null,
  defaultEdit: null,
};
let brands: Brand[] = [];
let history: Capture[] = [];
let current: Capture | undefined;
let editing: Brand | undefined;
let status = '';
let statusError = false;

function t(key: string) {
  return (Object.hasOwn(copy, key) ? copy[key] : copy.internal_error)![
    settings.language === 'vi' ? 1 : 0
  ];
}

function notice(key = '', error = false) {
  status = key;
  statusError = error;
  const box = el('status');
  box.hidden = !key;
  box.dataset.error = String(error);
  box.textContent = key ? t(key) : '';
}

const failure = (error: unknown) => (error instanceof Error ? error.message : 'internal_error');

async function request(path: string, method = 'GET', data?: object) {
  const raw = data instanceof FormData || data instanceof File;
  let response: Response;
  try {
    response = await fetch('/api/v1/' + path, {
      method,
      body: data ? (raw ? data : JSON.stringify(data)) : undefined,
      headers: data && !raw ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch {
    throw new Error('connection_error');
  }
  if (!response.ok) {
    const result = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      result.error ?? (response.status === 413 ? 'body_too_large' : 'internal_error')
    );
  }
  return response;
}

async function json<T>(path: string, method?: string, data?: object) {
  return (await request(path, method, data)).json() as Promise<T>;
}

function fillBrands(id: string, value: string | null) {
  const control = select(id);
  control.replaceChildren(
    new Option(t('none'), ''),
    ...brands.map((brand) => new Option(brand.name, brand.id))
  );
  control.value = value && brands.some((brand) => brand.id === value) ? value : '';
}

function localize() {
  document.documentElement.lang = settings.language;
  document.documentElement.dataset.appearance = settings.appearance;
  document.querySelectorAll<HTMLElement>('[data-t]').forEach((node) => {
    node.textContent = t(node.dataset.t!);
  });
  for (const id of ['logo-position', 'brand-position']) {
    const control = select(id);
    const value = control.value || defaults.position;
    control.replaceChildren(...positions.map((position) => new Option(t(position), position)));
    control.value = value;
  }
  fillBrands('editor-brand', select('editor-brand').value);
  if (current) el('preview-mode').textContent = t(current.mode);
  notice(status, statusError);
  renderBrands();
  renderHistory();
}

function syncSettings() {
  select('language').value = settings.language;
  select('appearance').value = settings.appearance;
  select('default-theme').value = settings.theme;
  fillBrands('default-brand', settings.defaultBrandId);
}

async function navigate(view: string) {
  notice();
  document.querySelectorAll<HTMLElement>('.view').forEach((node) => {
    node.hidden = node.id !== view;
  });
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (view === 'settings') syncSettings();
  if (view === 'history') {
    try {
      history = await json<Capture[]>('captures');
      renderHistory();
    } catch (error) {
      notice(failure(error), true);
    }
  }
}

function applyOverlay(prefix: string, value: Overlay, scale = 1) {
  select(prefix + '-position').value = value.position;
  for (const key of ['size', 'opacity', 'padding'] as const) {
    input(prefix + '-' + key).value = String(
      scale === 1 ? value[key] : Math.round(value[key] * scale)
    );
  }
}

function readOverlay(prefix: string, scale = 1): Overlay {
  return {
    position: select(prefix + '-position').value as Overlay['position'],
    size: input(prefix + '-size').valueAsNumber / scale,
    opacity: input(prefix + '-opacity').valueAsNumber / scale,
    padding: input(prefix + '-padding').valueAsNumber / scale,
  };
}

function readEdit(): Edit {
  return {
    brandId: select('editor-brand').value || null,
    ratio: select('ratio').value as Edit['ratio'],
    format: select('format').value as Edit['format'],
    zoom: input('zoom').valueAsNumber,
    x: input('crop-x').valueAsNumber,
    y: input('crop-y').valueAsNumber,
    overlay: readOverlay('logo'),
  };
}

function applyEdit(value: Edit) {
  el('edit-save-status').textContent = '';
  fillBrands('editor-brand', value.brandId);
  select('ratio').value = value.ratio;
  select('format').value = value.format;
  input('zoom').value = String(value.zoom);
  input('crop-x').value = String(value.x);
  input('crop-y').value = String(value.y);
  applyOverlay('logo', value.overlay);
  schedulePreview();
}

function setCapture(capture: Capture) {
  current = capture;
  editor.disabled = false;
  el<HTMLButtonElement>('reset').disabled = false;
  el('preview-caption').hidden = false;
  el('preview-name').textContent = capture.title;
  el('preview-mode').textContent = t(capture.mode);
  preview.alt = capture.title;
  applyEdit(capture.editor);
}

let previewVersion = 0;
let timer: ReturnType<typeof setTimeout>;
let pending = false;
let previewUrl = '';

function schedulePreview() {
  const state = readEdit();
  el('overlay-controls').hidden = !state.brandId;
  el('zoom-value').textContent = state.zoom.toFixed(2) + '×';
  for (const key of ['size', 'opacity', 'padding'] as const) {
    el('logo-' + key + '-value').textContent = Math.round(state.overlay[key] * 100) + '%';
  }
  if (!current) return;
  previewVersion++;
  el('canvas').setAttribute('aria-busy', 'true');
  clearTimeout(timer);
  timer = setTimeout(() => {
    void renderPreview();
  }, 180);
}

async function renderPreview() {
  if (!current || pending) return;
  const version = previewVersion;
  pending = true;
  try {
    const response = await request('captures/' + current.id + '/preview', 'POST', readEdit());
    const blob = await response.blob();
    if (version !== previewVersion) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(blob);
    preview.src = previewUrl;
    await preview.decode();
    if (version !== previewVersion) return;
    preview.hidden = false;
    el('empty-preview').hidden = true;
    el('dimensions').textContent = preview.naturalWidth + ' × ' + preview.naturalHeight + ' px';
  } catch (error) {
    if (version === previewVersion) notice(failure(error), true);
  } finally {
    pending = false;
    if (version !== previewVersion && current) void renderPreview();
    else el('canvas').setAttribute('aria-busy', 'false');
  }
}

async function capturePage() {
  const button = el<HTMLButtonElement>('capture-button');
  if (button.disabled) return;
  button.disabled = true;
  el('capture-icon').classList.add('spinner');
  el('fallback').hidden = true;
  notice('capturing');
  try {
    const capture = await json<Capture>('captures', 'POST', {
      url: input('source-url').value,
      mode: select('capture-mode').value,
      theme: select('capture-theme').value,
    });
    setCapture(capture);
    notice('captured');
  } catch (error) {
    if (failure(error) === 'readme_missing') {
      notice();
      el('fallback').hidden = false;
    } else notice(failure(error), true);
  } finally {
    button.disabled = false;
    el('capture-icon').classList.remove('spinner');
  }
}

function action(label: string, icon: string, run: () => void | Promise<void>) {
  const button = document.createElement('button');
  button.type = 'button';
  const symbol = document.createElement('span');
  symbol.setAttribute('aria-hidden', 'true');
  symbol.textContent = icon;
  button.append(symbol, t(label));
  button.addEventListener('click', () => {
    void Promise.resolve(run()).catch((error) => notice(failure(error), true));
  });
  return button;
}

function entry(title: string, description: string) {
  const row = document.createElement('article');
  row.className = 'card item';
  const identity = document.createElement('div');
  identity.className = 'identity';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const details = document.createElement('p');
  details.textContent = description;
  const actions = document.createElement('div');
  actions.className = 'item-actions';
  identity.append(heading, details);
  row.append(identity, actions);
  return { row, details, actions };
}

function confirmDelete(kind: 'Brand' | 'Capture', run: () => Promise<void>) {
  el('delete-title').textContent = t('delete' + kind);
  el('delete-description').textContent = t('delete' + kind + 'Hint');
  deleteDialog.returnValue = '';
  deleteDialog.addEventListener(
    'close',
    () => {
      if (deleteDialog.returnValue === 'confirm') {
        void run()
          .then(() => notice('removed'))
          .catch((error) => notice(failure(error), true));
      }
    },
    { once: true }
  );
  deleteDialog.showModal();
}

function renderBrands() {
  const list = el('brand-list');
  list.replaceChildren();
  if (!brands.length) list.textContent = t('noBrands');
  for (const brand of brands) {
    const isDefault = brand.id === settings.defaultBrandId;
    const { row, details, actions } = entry(brand.name, isDefault ? t('defaultBrand') : '');
    details.hidden = !isDefault;
    details.className = 'tag';
    const frame = document.createElement('div');
    frame.className = 'item-logo';
    const logo = document.createElement('img');
    logo.alt = '';
    logo.src = brand.logoUrl;
    frame.append(logo);
    row.prepend(frame);
    actions.append(action('editBrand', '✎', () => openBrand(brand)));
    if (!isDefault) {
      actions.append(
        action('useDefault', '✓', async () => {
          settings = await json<Settings>('settings', 'PATCH', { defaultBrandId: brand.id });
          renderBrands();
          notice('saved');
        })
      );
    }
    actions.append(
      action('delete', '×', () =>
        confirmDelete('Brand', async () => {
          await request('brands/' + brand.id, 'DELETE');
          await refreshBrands();
        })
      )
    );
    list.append(row);
  }
}

function renderHistory() {
  const list = el('history-list');
  list.replaceChildren();
  if (!history.length) list.textContent = t('noHistory');
  const date = new Intl.DateTimeFormat(settings.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  for (const item of history) {
    const { row, details, actions } = entry(
      item.title,
      [
        t(item.mode),
        date.format(new Date(item.createdAt)),
        item.width + ' × ' + item.height + ' px',
      ].join(' · ')
    );
    details.title = item.url;
    actions.append(
      action('open', '↗', () => {
        input('source-url').value = item.url;
        select('capture-theme').value = item.theme;
        select('capture-mode').value = item.mode;
        void navigate('capture');
        setCapture(item);
      }),
      action('delete', '×', () =>
        confirmDelete('Capture', async () => {
          await request('captures/' + item.id, 'DELETE');
          history = history.filter((record) => record.id !== item.id);
          renderHistory();
          if (current?.id !== item.id) return;
          current = undefined;
          previewVersion++;
          editor.disabled = true;
          el<HTMLButtonElement>('reset').disabled = true;
          el('empty-preview').hidden = false;
          el('preview-caption').hidden = true;
          el('dimensions').textContent = '';
          preview.hidden = true;
          preview.removeAttribute('src');
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = '';
        })
      )
    );
    list.append(row);
  }
}

async function refreshBrands() {
  [brands, settings] = await Promise.all([json<Brand[]>('brands'), json<Settings>('settings')]);
  fillBrands('editor-brand', select('editor-brand').value);
  renderBrands();
  if (current) schedulePreview();
}

function openBrand(brand?: Brand) {
  editing = brand;
  el<HTMLFormElement>('brand-form').reset();
  el('brand-dialog-title').textContent = t(brand ? 'editBrand' : 'newBrand');
  el('brand-rules').hidden = !brand;
  el('brand-error').hidden = true;
  input('brand-name').value = brand?.name ?? '';
  input('brand-file').required = !brand;
  if (brand) applyOverlay('brand', brand.overlay, 100);
  brandDialog.showModal();
}

document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => {
  button.addEventListener('click', () => {
    void navigate(button.dataset.view!);
  });
});
el('capture-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void capturePage();
});
el('overview-button').addEventListener('click', () => {
  select('capture-mode').value = 'overview';
  void capturePage();
});
input('source-url').addEventListener('input', () => {
  el('fallback').hidden = true;
});
editor.addEventListener('input', (event) => {
  el('edit-save-status').textContent = '';
  if (event.target === select('editor-brand')) {
    applyOverlay(
      'logo',
      brands.find((brand) => brand.id === select('editor-brand').value)?.overlay ?? defaults
    );
  }
  if (event.target !== select('format')) schedulePreview();
});
el('reset').addEventListener('click', () => {
  if (!current) return;
  const brand = brands.find((item) => item.id === settings.defaultBrandId);
  applyEdit({
    ratio: 'original',
    zoom: 1,
    x: 0.5,
    y: 0.5,
    format: 'png',
    brandId: brand?.id ?? null,
    overlay: brand?.overlay ?? defaults,
  });
});
el<HTMLButtonElement>('save-edit').addEventListener('click', async (event) => {
  if (!current) return;
  const id = current.id;
  const config = readEdit();
  const button = event.currentTarget as HTMLButtonElement;
  const feedback = el('edit-save-status');
  button.disabled = true;
  feedback.textContent = '';
  try {
    const saved = await json<Edit>('captures/' + id, 'PATCH', config);
    if (current?.id === id) {
      current.editor = saved;
      feedback.textContent = t('editSaved');
    }
  } catch (error) {
    if (current?.id === id) feedback.textContent = t(failure(error));
  } finally {
    button.disabled = false;
  }
});
el<HTMLButtonElement>('save-capture-defaults').addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const edit = readEdit();
  button.disabled = true;
  try {
    settings = await json<Settings>('settings', 'PATCH', {
      captureMode: select('capture-mode').value,
      theme: select('capture-theme').value,
      defaultBrandId: edit.brandId,
      defaultEdit: edit,
    });
    renderBrands();
    notice('captureDefaultsSaved');
  } catch (error) {
    notice(failure(error), true);
  } finally {
    button.disabled = false;
  }
});
el<HTMLButtonElement>('download').addEventListener('click', async (event) => {
  if (!current) return;
  const id = current.id;
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  notice('exporting');
  try {
    const config = readEdit();
    const response = await request('captures/' + id + '/export', 'POST', config);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download =
      response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ??
      'capture.' + config.format;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    if (current?.id === id) current.editor = config;
    notice('exported');
  } catch (error) {
    notice(failure(error), true);
  } finally {
    button.disabled = false;
  }
});
el('new-brand').addEventListener('click', () => openBrand());
el('cancel-brand').addEventListener('click', () => brandDialog.close());
el('brand-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const save = el<HTMLButtonElement>('save-brand');
  const error = el('brand-error');
  error.hidden = true;
  save.disabled = true;
  try {
    const name = input('brand-name').value;
    const logo = input('brand-file').files?.[0];
    if (editing) {
      if (logo) await request('brands/' + editing.id + '/logos', 'POST', logo);
      await request('brands/' + editing.id, 'PATCH', { name, overlay: readOverlay('brand', 100) });
    } else if (logo) {
      const form = new FormData();
      form.set('name', name);
      form.set('logo', logo);
      await request('brands', 'POST', form);
    }
    await refreshBrands();
    brandDialog.close();
    notice('saved');
  } catch (problem) {
    error.textContent = t(failure(problem));
    error.hidden = false;
  } finally {
    save.disabled = false;
  }
});
el('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    settings = await json<Settings>('settings', 'PATCH', {
      language: select('language').value,
      appearance: select('appearance').value,
      theme: select('default-theme').value,
      defaultBrandId: select('default-brand').value || null,
    });
    select('capture-theme').value = settings.theme;
    localize();
    syncSettings();
    notice('saved');
  } catch (error) {
    notice(failure(error), true);
  }
});

async function start() {
  try {
    [brands, settings] = await Promise.all([json<Brand[]>('brands'), json<Settings>('settings')]);
    select('capture-mode').value = settings.captureMode;
    select('capture-theme').value = settings.theme;
  } catch (error) {
    notice(failure(error), true);
  }
  localize();
}
void start();
