import {
  alignments,
  backgroundTypes,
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
};
type Field = readonly [
  key: string,
  label: string,
  spec: readonly string[] | 'color' | 'checkbox' | readonly [number, number, number],
  mode?: string,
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
  ['opacity', 'backgroundOpacity', [0, 1, 0.01], 'visible'],
  ['brightness', 'backgroundBrightness', [0.25, 2, 0.05], 'visible'],
  ['scale', 'backgroundScale', [0.5, 2, 0.05], 'photo'],
  ['x', 'backgroundX', [0, 1, 0.01], 'photo'],
  ['y', 'backgroundY', [0, 1, 0.01], 'photo'],
];
const cardFields: Field[] = [
  ['enabled', 'cardEnabled', 'checkbox'],
  ['color', 'cardColor', 'color', 'card'],
  ['radius', 'cardRadius', [0, 0.35, 0.005], 'card'],
  ['shadow', 'cardShadow', [0, 1, 0.05], 'card'],
  ['borderWidth', 'borderWidth', [0, 32, 1], 'card'],
  ['borderColor', 'borderColor', 'color', 'card'],
  ['padding', 'cardPadding', [0, 0.25, 0.01], 'card'],
  ['fit', 'imageFit', imageFits],
  ['align', 'cardAlign', alignments],
  ['offsetX', 'cardOffsetX', [-0.5, 0.5, 0.01]],
  ['offsetY', 'cardOffsetY', [-0.5, 0.5, 0.01]],
  ['scale', 'cardScale', [0.2, 1, 0.01]],
];

const styles = [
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

export function createBackgroundEditor({ t, request, changed, error, confirmRemoval }: Options) {
  const panel = document.querySelector<HTMLDetailsElement>('#background-editor')!;
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const use = el<HTMLInputElement>('composer-enabled');
  const style = el<HTMLSelectElement>('composer-style');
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
    const wrapper = el('composer-' + group);
    for (const [key, label, spec, mode] of fields) {
      const field = document.createElement('label');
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
      wrapper.append(field);
    }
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
    el('composer-controls').hidden = !use.checked;
    const mode = el<HTMLSelectElement>('composer-background-type').value;
    const show = new Set([mode]);
    if (mode !== 'transparent') show.add('visible');
    if (mode === 'image' || mode === 'blurred_capture') show.add('photo');
    el<HTMLInputElement>('composer-background-scale').min =
      mode === 'blurred_capture' ? '1' : '0.5';
    if (el<HTMLInputElement>('composer-card-enabled').checked) show.add('card');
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
    style.value = '';
    const canvas = value.canvas ?? defaultCanvas;
    const { gradient, imageAssetId, ...background } = value.background ?? defaultBackground;
    const { border, ...card } = value.card ?? { ...defaultCard, enabled: false };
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
      }
    }
    setAssets(imageAssetId ?? '');
    sync();
  }

  function localize() {
    const selected = style.value;
    style.replaceChildren(
      new Option(t('chooseBackgroundStyle'), ''),
      ...styles.map(([key]) => new Option(t(key), key))
    );
    style.value = selected;
    for (const [group, fields] of definitions) {
      for (const [key, , spec] of fields) {
        if (Array.isArray(spec) && typeof spec[0] === 'string') {
          options(el<HTMLSelectElement>('composer-' + group + '-' + key), [...spec] as string[]);
        }
      }
    }
    setAssets();
  }

  panel.addEventListener('input', (event) => {
    if (event.target === style) {
      const selected = styles.find(([key]) => key === style.value);
      if (selected) {
        const [key, canvas, background, card] = selected;
        apply({
          canvas,
          background: { ...defaultBackground, ...background },
          card: { ...defaultCard, ...card },
        });
        style.value = key;
      }
    } else {
      style.value = '';
      const mode = el<HTMLSelectElement>('composer-background-type');
      const blur = el<HTMLInputElement>('composer-background-blur');
      if (event.target === mode && mode.value === 'blurred_capture' && blur.valueAsNumber === 0) {
        blur.value = '22';
      }
      sync();
    }
  });
  panel.addEventListener('toggle', () => {
    if (panel.open) refreshAssets();
  });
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
  return { apply, read, localize };
}
