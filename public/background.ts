import { mountRatios } from './editor-controls';
import type { createColorPicker } from './color-picker';
import {
  alignments,
  backgroundTypes,
  cardStyles,
  defaultBackground,
  defaultCanvas,
  defaultCard,
  imageFits,
  ratios,
  type Background,
  type Card,
  type Canvas,
  type Composer,
} from '../src/capture/composer-options';

type Asset = { id: string; name: string };
type Control = HTMLInputElement | HTMLSelectElement;
type Options = {
  t: (key: string) => string;
  request: (path: string, method?: string, data?: object) => Promise<Response>;
  changed: () => void;
  error: (error: unknown) => void;
  confirmRemoval: (run: () => Promise<void>) => void;
  colors: ReturnType<typeof createColorPicker>;
};
type Field = readonly [
  key: string,
  label: string,
  spec: readonly string[] | 'color' | 'checkbox' | readonly [number, number, number],
  mode?: string,
  advanced?: boolean,
];

const canvasFields: Field[] = [
  ['ratio', 'canvasRatio', ratios],
  ['padding', 'canvasPadding', [0, 0.35, 0.01]],
];
const backgroundFields: Field[] = [
  ['type', 'backgroundMode', backgroundTypes],
  ['color', 'backgroundColor', 'color', 'solid'],
  ['gradientFrom', 'gradientFrom', 'color', 'gradient'],
  ['gradientTo', 'gradientTo', 'color', 'gradient'],
  ['angle', 'gradientAngle', [0, 360, 1], 'gradient'],
  ['fit', 'imageFit', imageFits, 'image'],
  ['blur', 'backgroundBlur', [0, 80, 1], 'photo'],
  ['opacity', 'backgroundOpacity', [0, 1, 0.01], 'visible', true],
  ['brightness', 'backgroundBrightness', [0.25, 2, 0.05], 'visible'],
  ['scale', 'backgroundScale', [0.5, 2, 0.05], 'photo', true],
  ['x', 'backgroundX', [0, 1, 0.01], 'photo', true],
  ['y', 'backgroundY', [0, 1, 0.01], 'photo', true],
];
const cardFields: Field[] = [
  ['enabled', 'cardEnabled', 'checkbox'],
  ['style', 'cardStyle', cardStyles, 'card'],
  ['color', 'cardColor', 'color', 'card', true],
  ['radius', 'cardRadius', [0, 0.35, 0.005], 'card'],
  ['shadow', 'cardShadow', [0, 1, 0.05], 'card'],
  ['borderWidth', 'borderWidth', [0, 32, 1], 'card', true],
  ['borderColor', 'borderColor', 'color', 'card', true],
  ['padding', 'cardPadding', [0, 0.25, 0.01], 'card'],
  ['fit', 'imageFit', imageFits, 'card', true],
  ['align', 'cardAlign', alignments, 'card', true],
  ['offsetX', 'cardOffsetX', [-0.5, 0.5, 0.01], 'card', true],
  ['offsetY', 'cardOffsetY', [-0.5, 0.5, 0.01], 'card', true],
  ['scale', 'cardScale', [0.2, 1, 0.01], 'card', true],
];

const styles = [
  [
    'browserShowcase',
    { ratio: 'original', padding: 0.07 },
    { type: 'gradient', gradient: { from: '#45d574', to: '#087746', angle: 135 } },
    {
      style: 'browser',
      padding: 0.02,
      radius: 0.015,
      shadow: 0.7,
      border: { width: 1, color: '#d1d8d4' },
    },
  ],
  [
    'socialDark',
    { ratio: '1:1', padding: 0.1 },
    { type: 'solid', color: '#18181b' },
    { color: '#27272a' },
  ],
  [
    'lonoupGreen',
    { ratio: '4:5', padding: 0.12 },
    { type: 'gradient', gradient: { from: '#043c29', to: '#02ac3e', angle: 135 } },
    { color: '#ffffff' },
  ],
  [
    'cleanWhite',
    { ratio: '4:3', padding: 0.08 },
    { type: 'solid', color: '#f4f4f5' },
    { shadow: 0.25, border: { width: 1, color: '#d4d4d8' } },
  ],
  [
    'blurredReadme',
    { ratio: '16:9', padding: 0.1 },
    { type: 'blurred_capture', blur: 35, scale: 1.15 },
    { color: '#18181b' },
  ],
  [
    'storyVertical',
    { ratio: '9:16', padding: 0.07 },
    { type: 'gradient', gradient: { from: '#0f1915', to: '#087b49', angle: 150 } },
    { radius: 0.05 },
  ],
] as const satisfies readonly [string, Canvas, Partial<Background>, Partial<Card>][];

export function createBackgroundEditor({
  t,
  request,
  changed,
  error,
  confirmRemoval,
  colors,
}: Options) {
  const panel = document.getElementById('editor-controls')!;
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const use = el<HTMLInputElement>('composer-enabled');
  const styleButtons = new Map<string, HTMLButtonElement>();
  let syncCanvasRatio: (() => void) | undefined;
  const assets = el<HTMLSelectElement>('background-asset');
  const file = el<HTMLInputElement>('background-file');
  const remove = el<HTMLButtonElement>('background-remove');
  let records: Asset[] = [];
  let uploading = false;
  let loading: Promise<void> | undefined;
  let revision = 0;

  function options(control: HTMLSelectElement, entries: string[]) {
    const selected = control.value;
    control.replaceChildren(
      ...entries.map((entry) => new Option(entry.includes(':') ? entry : t(entry), entry))
    );
    if (entries.includes(selected)) control.value = selected;
  }

  const definitions = [
    ['canvas', canvasFields],
    ['background', backgroundFields],
    ['card', cardFields],
  ] as const;
  for (const [group, fields] of definitions) {
    for (const [key, label, spec, mode, advanced] of fields) {
      const ratio = group === 'canvas' && key === 'ratio';
      const compound = ratio || spec === 'color';
      const field = document.createElement(compound ? 'div' : 'label');
      if (compound) field.className = spec === 'color' ? 'color-field' : 'editor-field-group';
      const title = document.createElement('span');
      title.dataset.t = label;
      title.textContent = t(label);
      let control: Control;
      if (Array.isArray(spec) && typeof spec[0] === 'string') {
        control = document.createElement('select');
        options(control, [...spec] as string[]);
      } else {
        const input = document.createElement('input');
        if (typeof spec === 'string') {
          input.type = spec;
          if (spec === 'checkbox') field.classList.add('checkbox');
        } else {
          input.type = 'range';
          input.min = String(spec[0]);
          input.max = String(spec[1]);
          input.step = String(spec[2]);
          field.classList.add('slider');
        }
        control = input;
      }
      if (mode) field.dataset.composerMode = mode;
      control.id = 'composer-' + group + '-' + key;
      field.append(title);
      if (control instanceof HTMLInputElement && control.type === 'range') {
        const display = document.createElement('output');
        display.setAttribute('for', control.id);
        field.append(display);
      }
      field.append(control);
      if (spec === 'color' && control instanceof HTMLInputElement) {
        field.append(colors.mount(control, label, title));
      }
      if (ratio && control instanceof HTMLSelectElement) {
        control.hidden = true;
        title.id = 'canvas-ratio-label';
        title.textContent = t('canvasRatio');
        title.dataset.t = 'canvasRatio';
        const choices = document.createElement('div');
        choices.className = 'ratio-options';
        field.append(choices);
        syncCanvasRatio = mountRatios(control, choices, title);
      }
      const destination =
        group === 'card' && key === 'enabled' ? 'frame-toggle' : advanced ? group + '-more' : group;
      el('composer-' + destination).append(field);
    }
  }

  function selectStyle(key: string) {
    for (const [id, button] of styleButtons) {
      button.setAttribute('aria-pressed', String(id === key));
    }
  }

  for (const [key, canvas, background, card] of styles) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'style-choice';
    button.dataset.style = key;
    button.setAttribute('aria-pressed', 'false');
    const sample = document.createElement('span');
    sample.className = 'style-sample';
    sample.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.dataset.t = key;
    name.textContent = t(key);
    button.append(sample, name);
    styleButtons.set(key, button);
    el('composer-styles').append(button);
    button.addEventListener('click', () => {
      apply({
        canvas,
        background: { ...defaultBackground, ...background },
        card: { ...defaultCard, ...card },
      });
      selectStyle(key);
      changed();
    });
  }

  function groupValues(group: string, fields: Field[]) {
    return Object.fromEntries(
      fields.map(([key]) => {
        const node = el<Control>('composer-' + group + '-' + key);
        const value =
          node instanceof HTMLInputElement && node.type === 'checkbox'
            ? node.checked
            : node instanceof HTMLInputElement && node.type === 'range'
              ? node.valueAsNumber
              : node.value;
        return [key, value];
      })
    );
  }

  function read(): Composer {
    if (!use.checked) return {};
    const canvas = groupValues('canvas', canvasFields) as Canvas;
    const { gradientFrom, gradientTo, angle, ...base } = groupValues(
      'background',
      backgroundFields
    );
    const background = {
      ...base,
      gradient: { from: gradientFrom, to: gradientTo, angle },
      imageAssetId: base.type === 'image' ? assets.value || null : null,
    } as Background;
    if (background.type === 'image' && !background.imageAssetId) background.type = 'transparent';
    const { borderWidth, borderColor, ...rest } = groupValues('card', cardFields);
    return {
      canvas,
      background,
      card: { ...rest, border: { width: borderWidth, color: borderColor } } as Card,
    };
  }

  function setAssets(id = assets.value) {
    assets.replaceChildren(
      new Option(t('chooseBackgroundImage'), ''),
      ...records.map((item) => new Option(item.name, item.id))
    );
    if (id && !records.some((item) => item.id === id)) {
      assets.add(new Option(t('selectedBackgroundImage'), id));
    }
    assets.value = id;
  }

  function refreshAssets() {
    loading ??= request('backgrounds')
      .then(async (response) => {
        records = (await response.json()) as Asset[];
        setAssets();
        sync();
      })
      .catch(error)
      .finally(() => {
        loading = undefined;
      });
  }

  function sync() {
    el('composer-canvas').hidden = !use.checked;
    const mode = el<HTMLSelectElement>('composer-background-type').value;
    const show = new Set([mode]);
    if (mode !== 'transparent') show.add('visible');
    const photo = mode === 'image' || mode === 'blurred_capture';
    if (photo) show.add('photo');
    const brightness = el('composer-background-brightness').parentElement!;
    const brightnessGroup = el(photo ? 'composer-background' : 'composer-background-more');
    if (brightness.parentElement !== brightnessGroup) brightnessGroup.append(brightness);
    el<HTMLInputElement>('composer-background-scale').min =
      mode === 'blurred_capture' ? '1' : '0.5';
    const framed = el<HTMLInputElement>('composer-card-enabled').checked;
    if (framed) show.add('card');
    el('composer-card').hidden = !framed;
    el('frame-more').hidden = !framed;
    el('background-more').hidden = mode === 'transparent';
    el('background-empty').hidden = mode !== 'image' || Boolean(assets.value);
    for (const field of Array.from(panel.querySelectorAll<HTMLElement>('[data-composer-mode]'))) {
      field.hidden = !show.has(field.dataset.composerMode!);
    }
    for (const output of Array.from(panel.querySelectorAll<HTMLOutputElement>('output[for]'))) {
      const field = el<HTMLInputElement>(output.getAttribute('for')!);
      const value = field.valueAsNumber;
      output.value =
        field.step === '1'
          ? value + (field.id.endsWith('-angle') ? '°' : ' px')
          : Math.round(value * 1000) / 10 + '%';
    }
    remove.disabled = !assets.value || !records.some((record) => record.id === assets.value);
  }

  function apply(value: Composer) {
    revision++;
    use.checked = Boolean(value.canvas || value.background || value.card);
    selectStyle('');
    const canvas = value.canvas ?? defaultCanvas;
    const { gradient, imageAssetId, ...background } = value.background ?? defaultBackground;
    const { border, ...card } = { ...defaultCard, enabled: false, ...value.card };
    const groups = {
      canvas,
      background: {
        ...background,
        gradientFrom: gradient.from,
        gradientTo: gradient.to,
        angle: gradient.angle,
      },
      card: { ...card, borderWidth: border.width, borderColor: border.color },
    };
    for (const [group, fields] of definitions) {
      const data = groups[group] as Record<string, string | number | boolean>;
      for (const [key] of fields) {
        const field = el<Control>('composer-' + group + '-' + key);
        if (field instanceof HTMLInputElement && field.type === 'checkbox') {
          field.checked = Boolean(data[key]);
        } else field.value = String(data[key]);
        if (field instanceof HTMLInputElement && field.type === 'color') colors.sync(field);
      }
    }
    setAssets(imageAssetId ?? '');
    syncCanvasRatio?.();
    sync();
  }

  function localize() {
    for (const [group, fields] of definitions) {
      for (const [key, , spec] of fields) {
        if (Array.isArray(spec) && typeof spec[0] === 'string') {
          options(el<HTMLSelectElement>('composer-' + group + '-' + key), [...spec] as string[]);
        }
      }
    }
    setAssets();
    syncCanvasRatio?.();
  }

  panel.addEventListener('input', (event) => {
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      (target !== use && target !== assets && !target.id.startsWith('composer-'))
    ) {
      return;
    }
    selectStyle('');
    if (target !== use) use.checked = true;
    const mode = el<HTMLSelectElement>('composer-background-type');
    const blur = el<HTMLInputElement>('composer-background-blur');
    if (target === mode && mode.value === 'blurred_capture' && blur.valueAsNumber === 0) {
      blur.value = '22';
    }
    if (target === mode && mode.value === 'image') refreshAssets();
    sync();
  });
  function openBackground() {
    if (el<HTMLSelectElement>('composer-background-type').value === 'image') refreshAssets();
  }
  file.addEventListener('change', async () => {
    const image = file.files?.[0];
    if (!image || uploading) return;
    uploading = true;
    file.disabled = true;
    const active = revision;
    try {
      const data = new FormData();
      data.set(
        'name',
        image.name
          .split('')
          .map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char))
          .join('')
          .slice(0, 80)
          .trim() || t('selectedBackgroundImage')
      );
      data.set('image', image);
      const asset = (await (await request('backgrounds', 'POST', data)).json()) as Asset;
      records = [asset, ...records.filter((item) => item.id !== asset.id)];
      if (revision === active) {
        use.checked = true;
        el<HTMLSelectElement>('composer-background-type').value = 'image';
        setAssets(asset.id);
        changed();
      } else {
        setAssets();
      }
      sync();
    } catch (problem) {
      error(problem);
    } finally {
      file.value = '';
      file.disabled = false;
      uploading = false;
    }
  });
  remove.addEventListener('click', () => {
    const id = assets.value;
    if (!id) return;
    confirmRemoval(async () => {
      await request('backgrounds/' + id, 'DELETE');
      records = records.filter((item) => item.id !== id);
      setAssets(assets.value === id ? '' : assets.value);
      sync();
      changed();
    });
  });

  apply({});
  return { apply, read, localize, openBackground };
}
