import { actionIcon, mountActionIcons, type ActionIcon } from './action-icons';
import { createEditorTabs, mountRatios, type EditorTool } from './editor-controls';
import { createColorPicker } from './color-picker';
import { copy } from './locale';
import { createBackgroundEditor } from './background';
import { createBatchView } from './batch';
import type { CaptureStore } from '../src/capture/store';
import type { Edit, Overlay, ReadmeOptions } from '../src/capture/schema';

type Brand = ReturnType<CaptureStore['brand']>;
type Capture = ReturnType<CaptureStore['capture']>;
type Settings = ReturnType<CaptureStore['settings']>;
type Preset = ReturnType<CaptureStore['preset']>;
type CaptureOptions = {
  url: string;
  mode: string;
  theme: string;
  readme: ReadmeOptions;
};

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => el<HTMLInputElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const preview = el<HTMLImageElement>('preview-image');
const editor = el<HTMLFieldSetElement>('editor-controls');
const editorPanel = el('advanced-editor');
const editorToggle = el<HTMLButtonElement>('toggle-editor');
const brandDialog = el<HTMLDialogElement>('brand-dialog');
const deleteDialog = el<HTMLDialogElement>('delete-dialog');
const defaults: Overlay = { position: 'bottom-right', size: 0.18, opacity: 1, padding: 0.04 };
const positions = ['top-left', 'top-right', 'center', 'bottom-left', 'bottom-right', 'custom'];
let settings: Settings = {
  language: 'en',
  appearance: 'system',
  theme: 'light',
  captureMode: 'auto',
  defaultBrandId: null,
  defaultEdit: null,
  defaultPresetId: null,
};
let brands: Brand[] = [];
let presets: Preset[] = [];
let activePreset: Preset | undefined;
let lastCapture: { id: string; options: CaptureOptions; edit: Edit } | undefined;
let overlayPoint: Pick<Overlay, 'x' | 'y'> = {};
let initialized = false;
let capturePending = false;
let outputPending = false;
let history: Capture[] = [];
let current: Capture | undefined;
let editing: Brand | undefined;
let status = '';
let statusError = false;
let activeTool: EditorTool = 'crop';
let dragMode: '' | 'crop' | 'logo' = '';
let savedEdit = '';
let editMessage = '';
let savingEdit = false;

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

function fillPresets(id: string, value = '') {
  const control = select(id);
  control.replaceChildren(
    new Option(t('none'), ''),
    ...presets.map((preset) => new Option(preset.name, preset.id))
  );
  control.value = presets.some((preset) => preset.id === value) ? value : '';
}

function fillLogos(logoId?: string) {
  const logos = brands.find((brand) => brand.id === select('editor-brand').value)?.logos ?? [];
  select('editor-logo').replaceChildren(
    new Option(t('primaryLogo'), ''),
    ...logos.map((logo) => new Option(logo.name, logo.id))
  );
  select('editor-logo').value = logos.some((logo) => logo.id === logoId) ? logoId! : '';
  el('logo-select-label').hidden = !logos.length;
}

function localize() {
  document.documentElement.lang = settings.language;
  document.documentElement.dataset.appearance = settings.appearance;
  backgroundEditor.localize();
  editorToggle.title = t('edit');
  editorToggle.setAttribute('aria-label', editorToggle.title);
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
  fillPresets('editor-preset', activePreset?.id);
  fillLogos(select('editor-logo').value);
  syncCropRatio();
  if (current) {
    el('preview-mode').textContent = t(current.mode);
    syncEditStatus();
  }
  notice(status, statusError);
  renderBrands();
  renderHistory();
  batchView.render();
}

function syncSettings() {
  select('language').value = settings.language;
  select('appearance').value = settings.appearance;
  select('default-theme').value = settings.theme;
  fillBrands('default-brand', settings.defaultBrandId);
  fillPresets('default-preset', settings.defaultPresetId ?? '');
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
  if (view === 'batch') {
    syncBatchChoices();
    void batchView.refresh();
  }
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
  if (prefix === 'logo') overlayPoint = { x: value.x, y: value.y };
  for (const key of ['size', 'opacity', 'padding'] as const) {
    input(prefix + '-' + key).value = String(
      scale === 1 ? value[key] : Math.round(value[key] * scale)
    );
  }
}

function readOverlay(prefix: string, scale = 1): Overlay {
  return {
    position: select(prefix + '-position').value as Overlay['position'],
    ...(prefix === 'logo' && select('logo-position').value === 'custom' ? overlayPoint : {}),
    size: input(prefix + '-size').valueAsNumber / scale,
    opacity: input(prefix + '-opacity').valueAsNumber / scale,
    padding: input(prefix + '-padding').valueAsNumber / scale,
  };
}

function readEdit(): Edit {
  return {
    brandId: select('editor-brand').value || null,
    ...(select('editor-logo').value ? { logoId: select('editor-logo').value } : {}),
    ratio: select('ratio').value as Edit['ratio'],
    format: select('format').value as Edit['format'],
    zoom: input('zoom').valueAsNumber,
    x: input('crop-x').valueAsNumber,
    y: input('crop-y').valueAsNumber,
    overlay: readOverlay('logo'),
    ...backgroundEditor.read(),
  };
}

function applyEdit(value: Edit, asSaved = false) {
  editMessage = '';
  fillBrands('editor-brand', value.brandId);
  fillLogos(value.logoId);
  select('ratio').value = value.ratio;
  select('format').value = value.format;
  input('zoom').value = String(value.zoom);
  input('crop-x').value = String(value.x);
  input('crop-y').value = String(value.y);
  applyOverlay('logo', value.overlay);
  backgroundEditor.apply(value);
  syncCropRatio();
  if (asSaved) savedEdit = JSON.stringify(readEdit());
  schedulePreview();
}

function setEditorOpen(open: boolean) {
  editorPanel.hidden = !open;
  editorToggle.setAttribute('aria-expanded', String(open));
  if (!open) {
    colorPicker.close();
    setDragMode('');
  }
}

editorToggle.addEventListener('click', () => {
  setEditorOpen(editorPanel.hidden);
  if (!editorPanel.hidden) {
    el('editor-title').scrollIntoView({
      block: matchMedia('(min-width: 651px)').matches ? 'start' : 'nearest',
    });
  }
});

function setCapture(capture: Capture, preset?: Preset, render = true) {
  current = capture;
  activePreset = preset;
  fillPresets('editor-preset', preset?.id);
  el('result-actions').hidden = false;
  el('capture-again').hidden = !lastCapture;
  editor.disabled = false;
  editorToggle.disabled = false;
  el('preview-caption').hidden = false;
  el('preview-name').textContent = capture.title;
  el('preview-mode').textContent = t(capture.mode);
  preview.alt = capture.title;
  setDragMode('');
  applyEdit(capture.editor, true);
  if (!render) clearTimeout(timer);
}

let previewVersion = 0;
let timer: ReturnType<typeof setTimeout>;
let pending = false;
let previewUrl = '';

let previewKey = '';

function syncEditStatus(state = readEdit()) {
  const dirty = !!current && JSON.stringify(state) !== savedEdit;
  el<HTMLButtonElement>('save-edit').disabled = !dirty || savingEdit;
  el('edit-save-status').textContent = editMessage
    ? t(editMessage)
    : dirty
      ? t('unsavedEdits')
      : '';
}

function markSaved(config: Edit) {
  savedEdit = JSON.stringify(config);
  current!.editor = config;
  if (lastCapture?.id === current!.id) lastCapture.edit = config;
  syncEditStatus();
}

function previewStatus(key = '', busy = false, failed = false) {
  const feedback = el('preview-status');
  feedback.hidden = !key;
  feedback.dataset.error = String(failed);
  feedback.textContent = key ? t(key) : '';
  el('canvas').setAttribute('aria-busy', String(busy));
}

function schedulePreview() {
  const state = readEdit();
  el('overlay-controls').hidden = !state.brandId;
  if (dragMode === 'logo' && !state.brandId) setDragMode('');
  el('zoom-value').textContent = state.zoom.toFixed(2) + '×';
  for (const key of ['size', 'opacity', 'padding'] as const) {
    el('logo-' + key + '-value').textContent = Math.round(state.overlay[key] * 100) + '%';
  }
  syncEditStatus(state);
  if (!current) return;
  const format = state.canvas && state.format === 'jpeg' ? 'jpeg' : 'png';
  const key = JSON.stringify([current.id, { ...state, format }]);
  if (key === previewKey) return;
  previewKey = key;
  previewVersion++;
  previewStatus('renderingPreview', true);
  clearTimeout(timer);
  timer = setTimeout(() => void renderPreview(), 180);
}

async function renderPreview() {
  if (!current || pending) return;
  const version = previewVersion;
  pending = true;
  let problem = '';
  try {
    const response = await request('captures/' + current.id + '/preview', 'POST', readEdit());
    await showPreview(await response.blob(), version);
  } catch (error) {
    problem = failure(error);
  } finally {
    pending = false;
    if (version !== previewVersion && current) void renderPreview();
    else if (version === previewVersion) {
      if (problem) previewKey = '';
      previewStatus(problem, false, !!problem);
    }
  }
}

function readOptions(): CaptureOptions {
  return {
    url: input('source-url').value.trim(),
    mode: select('capture-mode').value,
    theme: select('capture-theme').value,
    readme: {
      height: input('readme-height').valueAsNumber,
      top: input('readme-top').valueAsNumber,
      bottom: input('readme-bottom').valueAsNumber,
      section: input('readme-section').checked,
      header: input('readme-header').checked,
    },
  };
}

function restoreOptions(options: Partial<CaptureOptions>) {
  if (options.url) input('source-url').value = options.url;
  select('capture-mode').value = options.mode ?? settings.captureMode;
  select('capture-theme').value = options.theme ?? settings.theme;
  if (options.readme) {
    input('readme-height').value = String(options.readme.height);
    input('readme-top').value = String(options.readme.top);
    input('readme-bottom').value = String(options.readme.bottom);
    input('readme-section').checked = options.readme.section;
    input('readme-header').checked = options.readme.header;
  }
}

function rememberOptions(options: CaptureOptions) {
  try {
    localStorage.setItem(
      'capture-options',
      JSON.stringify({ mode: options.mode, theme: options.theme, readme: options.readme })
    );
  } catch {
    // Storage can be unavailable in private sessions.
  }
}

function syncActions() {
  for (const id of ['capture-button', 'capture-download', 'capture-again', 'overview-button']) {
    el<HTMLButtonElement>(id).disabled = !initialized || capturePending || outputPending;
  }
  for (const id of ['download', 'copy-image']) {
    el<HTMLButtonElement>(id).disabled = capturePending || outputPending;
  }
  el('capture-icon').classList.toggle('spinner', capturePending);
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function exportImage(id: string, config: Edit) {
  const response = await request('captures/' + id + '/export', 'POST', config);
  return {
    blob: await response.blob(),
    filename:
      response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ??
      'capture.' + config.format,
  };
}

async function showPreview(blob: Blob, version: number) {
  if (version !== previewVersion) return;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(blob);
  preview.src = previewUrl;
  await preview.decode();
  if (version !== previewVersion) return;
  preview.hidden = false;
  el('empty-preview').hidden = true;
  el('dimensions').textContent = preview.naturalWidth + ' × ' + preview.naturalHeight + ' px';
}

async function capturePage(download = false, options = readOptions(), edit?: Edit) {
  if (!initialized || capturePending || outputPending) return;
  const preset = edit
    ? current?.id === lastCapture?.id
      ? activePreset
      : undefined
    : presets.find((item) => item.id === settings.defaultPresetId);
  capturePending = true;
  syncActions();
  el('fallback').hidden = true;
  notice('capturing');
  try {
    const capture = await json<Capture>('captures', 'POST', { ...options, edit });
    rememberOptions(options);
    lastCapture = { id: capture.id, options, edit: capture.editor };
    if (download) {
      const reuseExport = capture.editor.format === 'png';
      setCapture(capture, preset, !reuseExport);
      const version = previewVersion;
      const exported = await exportImage(capture.id, capture.editor).catch((error: unknown) => {
        if (reuseExport && version === previewVersion) {
          previewKey = '';
          schedulePreview();
        }
        throw error;
      });
      triggerDownload(exported.blob, exported.filename);
      if (reuseExport && version === previewVersion) {
        await showPreview(exported.blob, version);
        if (version === previewVersion) previewStatus();
      }
    } else {
      setCapture(capture, preset);
    }
    notice(download ? 'exported' : 'captured');
  } catch (error) {
    if (failure(error) === 'readme_missing') {
      notice();
      el('fallback').hidden = false;
    } else notice(failure(error), true);
  } finally {
    capturePending = false;
    syncActions();
  }
}

function action(label: string, icon: ActionIcon, run: () => void | Promise<void>) {
  const button = document.createElement('button');
  button.type = 'button';
  button.append(actionIcon(icon), t(label));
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

function confirmDelete(
  kind: 'Brand' | 'Capture' | 'Logo' | 'Preset' | 'Background',
  run: () => Promise<void>
) {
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
    actions.append(action('editBrand', 'edit', () => openBrand(brand)));
    if (!isDefault) {
      actions.append(
        action('useDefault', 'check', async () => {
          settings = await json<Settings>('settings', 'PATCH', { defaultBrandId: brand.id });
          renderBrands();
          notice('saved');
        })
      );
    }
    actions.append(
      action('delete', 'delete', () =>
        confirmDelete('Brand', async () => {
          await request('brands/' + brand.id, 'DELETE');
          await refreshBrands();
        })
      )
    );
    list.append(row);
  }
}

const thumbnails = new Map<HTMLImageElement, string>();
const visibleThumbnails = new Set<HTMLImageElement>();
let loadingThumbnail = false;
const observeHistory = new IntersectionObserver((entries) => {
  for (const item of entries) {
    if (item.isIntersecting) visibleThumbnails.add(item.target as HTMLImageElement);
    else visibleThumbnails.delete(item.target as HTMLImageElement);
  }
  void loadThumbnails();
});

async function loadThumbnails() {
  if (loadingThumbnail) return;
  loadingThumbnail = true;
  try {
    for (const image of visibleThumbnails) {
      const url = thumbnails.get(image);
      if (image.isConnected && url) {
        image.src = url;
        try {
          await image.decode();
          image.classList.add('loaded');
        } catch {
          image.removeAttribute('src');
        }
      }
      observeHistory.unobserve(image);
      visibleThumbnails.delete(image);
    }
  } finally {
    loadingThumbnail = false;
  }
}

function openCapture(item: Capture) {
  input('source-url').value = item.url;
  select('capture-theme').value = item.theme;
  select('capture-mode').value = item.mode;
  void navigate('capture');
  setCapture(item);
}

function renderHistory() {
  const list = el('history-list');
  observeHistory.disconnect();
  thumbnails.clear();
  visibleThumbnails.clear();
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
    const thumbnail = new Image(72, 45);
    thumbnail.className = 'history-thumbnail';
    thumbnail.alt = '';
    row.prepend(thumbnail);
    thumbnails.set(thumbnail, '/api/v1/captures/' + item.id + '/thumbnail');
    observeHistory.observe(thumbnail);
    details.title = item.url;
    actions.append(
      action('open', 'open', () => openCapture(item)),
      action('delete', 'delete', () =>
        confirmDelete('Capture', async () => {
          await request('captures/' + item.id, 'DELETE');
          history = history.filter((record) => record.id !== item.id);
          renderHistory();
          if (current?.id !== item.id) return;
          current = undefined;
          el('result-actions').hidden = true;
          previewVersion++;
          editor.disabled = true;
          setEditorOpen(false);
          editorToggle.disabled = true;
          previewKey = '';
          previewStatus();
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
  fillLogos(select('editor-logo').value);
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
  el<HTMLFormElement>('logo-library').reset();
  el('logo-error').hidden = true;
  renderLogoLibrary();
  if (!brandDialog.open) brandDialog.showModal();
}

function namedLogoForm(name: string, logo: File) {
  const form = new FormData();
  form.set('name', name);
  form.set('logo', logo);
  return form;
}

function renderLogoLibrary() {
  el('logo-library').hidden = !editing;
  const list = el('logo-list');
  list.replaceChildren();
  for (const logo of editing?.logos ?? []) {
    const brandId = editing!.id;
    const row = document.createElement('div');
    row.className = 'logo-row';
    const image = new Image(36, 36);
    image.alt = '';
    image.src = '/api/v1/brands/' + brandId + '/logos/' + logo.id;
    const title = document.createElement('span');
    title.textContent = logo.name;
    const remove = action('delete', 'delete', () =>
      confirmDelete('Logo', async () => {
        await request('brands/' + brandId + '/logos/' + logo.id, 'DELETE');
        await refreshBrands();
        editing = brands.find((brand) => brand.id === brandId);
        renderLogoLibrary();
      })
    );
    row.append(image, title, remove);
    list.append(row);
  }
}

el<HTMLFormElement>('logo-library').addEventListener('submit', async (event) => {
  event.preventDefault();
  const brandId = editing?.id;
  const file = input('extra-logo-file').files?.[0];
  const button = el<HTMLButtonElement>('add-logo');
  const error = el('logo-error');
  if (!brandId || !file || button.disabled) return;
  button.disabled = true;
  error.hidden = true;
  try {
    await request(
      'brands/' + brandId + '/logo-library',
      'POST',
      namedLogoForm(input('extra-logo-name').value, file)
    );
    await refreshBrands();
    editing = brands.find((brand) => brand.id === brandId);
    el<HTMLFormElement>('logo-library').reset();
    renderLogoLibrary();
  } catch (problem) {
    error.textContent = t(failure(problem));
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});

const presetDialog = el<HTMLDialogElement>('preset-dialog');
el('manage-preset').addEventListener('click', () => {
  input('preset-name').value = activePreset?.name ?? '';
  el('preset-error').hidden = true;
  el('update-preset').hidden = !activePreset;
  el('delete-preset').hidden = !activePreset;
  presetDialog.showModal();
});
el('cancel-preset').addEventListener('click', () => presetDialog.close());

async function modifyPreset(work: () => Promise<Preset | undefined>) {
  const buttons = ['create-preset', 'update-preset', 'delete-preset'].map((id) =>
    el<HTMLButtonElement>(id)
  );
  if (buttons.some((button) => button.disabled)) return;
  buttons.forEach((button) => (button.disabled = true));
  try {
    activePreset = await work();
    [presets, settings] = await Promise.all([
      json<Preset[]>('presets'),
      json<Settings>('settings'),
    ]);
    fillPresets('editor-preset', activePreset?.id);
    presetDialog.close();
    notice('saved');
  } catch (error) {
    el('preset-error').textContent = t(failure(error));
    el('preset-error').hidden = false;
  } finally {
    buttons.forEach((button) => (button.disabled = false));
  }
}

el('preset-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const updating = (event as SubmitEvent).submitter?.id === 'update-preset' && activePreset;
  const config = readEdit();
  void modifyPreset(() =>
    json<Preset>(updating ? 'presets/' + updating.id : 'presets', updating ? 'PATCH' : 'POST', {
      name: input('preset-name').value,
      edit: config,
      overlays: { ...(activePreset?.overlays ?? {}), [config.ratio]: config.overlay },
    })
  );
});
el('delete-preset').addEventListener('click', () => {
  const id = activePreset?.id;
  if (!id) return;
  confirmDelete('Preset', async () => {
    await request('presets/' + id, 'DELETE');
    [presets, settings] = await Promise.all([
      json<Preset[]>('presets'),
      json<Settings>('settings'),
    ]);
    activePreset = undefined;
    fillPresets('editor-preset');
    presetDialog.close();
  });
});

const canvas = el('canvas');
function setDragMode(mode: typeof dragMode) {
  if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
  drag = undefined;
  dragMode = mode;
  canvas.dataset.drag = mode;
  el('drag-crop').setAttribute('aria-pressed', String(mode === 'crop'));
  el('drag-logo').setAttribute('aria-pressed', String(mode === 'logo'));
}
el('drag-crop').addEventListener('click', () => setDragMode(dragMode === 'crop' ? '' : 'crop'));
el('drag-logo').addEventListener('click', () => setDragMode(dragMode === 'logo' ? '' : 'logo'));
el<HTMLDetailsElement>('crop-more').addEventListener('toggle', (event) => {
  if (!(event.currentTarget as HTMLDetailsElement).open && dragMode === 'crop') setDragMode('');
});

const clamp = (value: number) => Math.min(1, Math.max(0, value));
let drag: { id: number; startX: number; startY: number; x: number; y: number } | undefined;
canvas.addEventListener('pointerdown', (event) => {
  const mode = dragMode;
  if (
    editorPanel.hidden ||
    event.target !== preview ||
    !mode ||
    event.button !== 0 ||
    (mode === 'logo' && !readEdit().brandId)
  ) {
    return;
  }
  canvas.setPointerCapture(event.pointerId);
  drag = {
    id: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    x: input('crop-x').valueAsNumber,
    y: input('crop-y').valueAsNumber,
  };
  if (mode === 'logo') movePreview(event);
});
function movePreview(event: PointerEvent) {
  if (event.pointerId !== drag?.id) return;
  const rect = preview.getBoundingClientRect();
  if (dragMode === 'crop') {
    input('crop-x').value = String(clamp(drag.x - (event.clientX - drag.startX) / rect.width));
    input('crop-y').value = String(clamp(drag.y - (event.clientY - drag.startY) / rect.height));
  } else {
    overlayPoint = {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
    select('logo-position').value = 'custom';
  }
  editMessage = '';
  schedulePreview();
}
canvas.addEventListener('pointermove', movePreview);
canvas.addEventListener('lostpointercapture', () => {
  drag = undefined;
});

document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => {
  button.addEventListener('click', () => {
    void navigate(button.dataset.view!);
  });
});
el('capture-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const download = (event as SubmitEvent).submitter?.id === 'capture-download';
  const options = readOptions();
  const keepEdit =
    download &&
    lastCapture &&
    current?.id === lastCapture.id &&
    JSON.stringify(options) === JSON.stringify(lastCapture.options);
  void capturePage(download, options, keepEdit ? readEdit() : undefined);
});
el('capture-again').addEventListener('click', () => {
  if (!lastCapture) return;
  const { id, options, edit } = lastCapture;
  restoreOptions(options);
  void capturePage(false, options, current?.id === id ? readEdit() : edit);
});
el('paste-url').addEventListener('click', async () => {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (text) input('source-url').value = text;
    el('fallback').hidden = true;
    input('source-url').focus();
  } catch {
    input('source-url').focus();
    notice('clipboardPasteError', true);
  }
});
el('overview-button').addEventListener('click', () => {
  select('capture-mode').value = 'overview';
  void capturePage();
});
input('source-url').addEventListener('input', () => {
  el('fallback').hidden = true;
});
editor.addEventListener('input', (event) => {
  editMessage = '';
  if (event.target === select('editor-preset')) {
    activePreset = presets.find((preset) => preset.id === select('editor-preset').value);
    if (activePreset) {
      const { edit, overlays } = activePreset;
      applyEdit({ ...edit, overlay: overlays[edit.ratio] ?? edit.overlay });
    }
    return;
  }
  if (event.target === select('ratio') && activePreset) {
    const rule = activePreset.overlays[readEdit().ratio] ?? activePreset.edit.overlay;
    applyOverlay('logo', rule);
  }
  if (event.target === select('editor-brand')) {
    activePreset = undefined;
    fillPresets('editor-preset');
    fillLogos();
    applyOverlay(
      'logo',
      brands.find((brand) => brand.id === select('editor-brand').value)?.overlay ?? defaults
    );
  }
  schedulePreview();
});
el('reset').addEventListener('click', () => {
  if (!current || activeTool !== 'crop') return;
  select('ratio').value = 'original';
  input('zoom').value = '1';
  input('crop-x').value = '0.5';
  input('crop-y').value = '0.5';
  editMessage = '';
  syncCropRatio();
  schedulePreview();
});
el('restore-default').addEventListener('click', async () => {
  const id = current?.id;
  try {
    const config = await json<Edit>('defaults');
    if (id !== current?.id) return;
    activePreset = presets.find((preset) => preset.id === settings.defaultPresetId);
    fillPresets('editor-preset', activePreset?.id);
    applyEdit(config);
  } catch (error) {
    notice(failure(error), true);
  }
});
el<HTMLButtonElement>('save-edit').addEventListener('click', async () => {
  if (!current || savingEdit) return;
  const id = current.id;
  const config = readEdit();
  savingEdit = true;
  editMessage = '';
  syncEditStatus();
  try {
    await json<Edit>('captures/' + id, 'PATCH', config);
    if (current?.id === id) {
      editMessage = JSON.stringify(readEdit()) === JSON.stringify(config) ? 'editSaved' : '';
      markSaved(config);
    }
  } catch (error) {
    if (current?.id === id) editMessage = failure(error);
  } finally {
    savingEdit = false;
    syncEditStatus();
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
      defaultPresetId: null,
    });
    renderBrands();
    rememberOptions(readOptions());
    notice('captureDefaultsSaved');
  } catch (error) {
    notice(failure(error), true);
  } finally {
    button.disabled = false;
  }
});
async function outputImage(copyImage: boolean) {
  if (!current || capturePending || outputPending) return;
  const id = current.id;
  const config = readEdit();
  outputPending = true;
  syncActions();
  notice('exporting');
  let png: ReturnType<typeof exportImage> | undefined;
  try {
    if (copyImage && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      try {
        const image =
          config.format === 'png'
            ? (png = exportImage(id, config)).then(({ blob }) => blob)
            : request('captures/' + id + '/preview', 'POST', config).then((response) =>
                response.blob()
              );
        // Supply the promise while the click still grants clipboard access.
        void image.catch(() => undefined);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
        if (config.format === 'png' && current?.id === id) markSaved(config);
        notice('copiedImage');
        return;
      } catch {
        // Use the regular download when the clipboard rejects image writes.
      }
    }
    const result = await (png ?? exportImage(id, config));
    triggerDownload(result.blob, result.filename);
    if (current?.id === id) markSaved(config);
    notice(copyImage ? 'clipboardDownload' : 'exported');
  } catch (error) {
    notice(failure(error), true);
  } finally {
    outputPending = false;
    syncActions();
  }
}

el('download').addEventListener('click', () => void outputImage(false));
el('copy-image').addEventListener('click', () => void outputImage(true));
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
      await request('brands', 'POST', namedLogoForm(name, logo));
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
      defaultPresetId: select('default-preset').value || null,
    });
    select('capture-theme').value = settings.theme;
    rememberOptions(readOptions());
    localize();
    syncSettings();
    notice('saved');
  } catch (error) {
    notice(failure(error), true);
  }
});

let batchConfigured = false;
function syncBatchChoices() {
  const presetId = batchConfigured ? select('batch-preset').value : settings.defaultPresetId;
  const defaultBrand =
    presets.find((preset) => preset.id === presetId)?.edit.brandId ?? settings.defaultBrandId;
  fillBrands('batch-brand', batchConfigured ? select('batch-brand').value : defaultBrand);
  fillPresets('batch-preset', presetId ?? undefined);
  if (!batchConfigured) {
    select('batch-theme').value = select('capture-theme').value;
    batchConfigured = initialized;
  }
}
select('batch-preset').addEventListener('change', () => {
  const brand = presets.find((preset) => preset.id === select('batch-preset').value)?.edit.brandId;
  if (brand) select('batch-brand').value = brand;
});
const batchView = createBatchView({
  request,
  readmeOptions: () => readOptions().readme,
  download: triggerDownload,
  async exportImage(capture) {
    const { blob, filename } = await exportImage(capture.id, capture.editor);
    triggerDownload(blob, filename);
  },
  open: openCapture,
  translate: t,
  error: (error) => notice(failure(error), true),
});

const colorPicker = createColorPicker(t);
const syncCropRatio = mountRatios(
  select('ratio'),
  el('crop-ratio-options'),
  el('crop-ratio-label')
);
createEditorTabs((tool) => {
  activeTool = tool;
  setDragMode('');
  colorPicker.close();
  if (tool === 'background') backgroundEditor.openBackground();
});
const backgroundEditor = createBackgroundEditor({
  t,
  request,
  changed: () => {
    editMessage = '';
    schedulePreview();
  },
  colors: colorPicker,
  error: (error) => notice(failure(error), true),
  confirmRemoval: (run) => confirmDelete('Background', run),
});

async function start() {
  try {
    [brands, settings, presets] = await Promise.all([
      json<Brand[]>('brands'),
      json<Settings>('settings'),
      json<Preset[]>('presets'),
    ]);
    restoreOptions({});
    try {
      restoreOptions(JSON.parse(localStorage.getItem('capture-options') ?? '{}'));
    } catch {
      // The server defaults still apply when local storage is unavailable.
    }
    initialized = true;
  } catch (error) {
    notice(failure(error), true);
  }
  localize();
  syncActions();
}
mountActionIcons();
syncActions();
void start();
