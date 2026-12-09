import { CaptureError } from './input';
import { composerKeys, parseComposer } from './composer-schema';
import { ratios, type Composer } from './composer-options';
export { ratios } from './composer-options';

export type Fields = Record<string, unknown>;
export function fields(value: unknown, keys: readonly string[]): Fields {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  ) {
    throw new CaptureError('invalid_fields', 400);
  }
  return value as Fields;
}

export function choice<T extends string>(value: unknown, values: readonly T[], fallback: T): T {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new CaptureError('invalid_fields', 400);
  }
  return value as T;
}

export function number(value: unknown, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new CaptureError('invalid_fields', 400);
  }
  return value;
}

export const positions = [
  'top-left',
  'top-right',
  'center',
  'bottom-left',
  'bottom-right',
  'custom',
] as const;
export function overlay(value: unknown, defaults = defaultOverlay) {
  const input =
    value === undefined ? {} : fields(value, ['position', 'size', 'opacity', 'padding', 'x', 'y']);
  return {
    position: choice(input.position, positions, defaults.position),
    size: number(input.size, 0.05, 0.6, defaults.size),
    opacity: number(input.opacity, 0, 1, defaults.opacity),
    padding: number(input.padding, 0, 0.2, defaults.padding),
    ...(input.x !== undefined || defaults.x !== undefined
      ? { x: number(input.x, 0, 1, defaults.x ?? 0.5) }
      : {}),
    ...(input.y !== undefined || defaults.y !== undefined
      ? { y: number(input.y, 0, 1, defaults.y ?? 0.5) }
      : {}),
  };
}

export type Overlay = {
  position: (typeof positions)[number];
  size: number;
  opacity: number;
  padding: number;
  x?: number;
  y?: number;
};
export const defaultOverlay: Overlay = {
  position: 'bottom-right',
  size: 0.18,
  opacity: 1,
  padding: 0.04,
};

export const formats = ['png', 'jpeg', 'webp'] as const;
export const editKeys = [
  'ratio',
  'zoom',
  'x',
  'y',
  'overlay',
  'brandId',
  'logoId',
  'format',
  ...composerKeys,
] as const;

export function optionalId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !isId(value)) throw new CaptureError('invalid_fields', 400);
  return value;
}

export function edit(value: unknown, defaults = defaultOverlay, composerDefaults?: Composer): Edit {
  const input = fields(value, editKeys);
  const brandId = optionalId(input.brandId);
  const logoId = optionalId(input.logoId);
  if (logoId && !brandId) throw new CaptureError('invalid_fields', 400);
  return {
    brandId,
    ...(logoId ? { logoId } : {}),
    ratio: choice(input.ratio, ratios, 'original'),
    zoom: number(input.zoom, 1, 4, 1),
    x: number(input.x, 0, 1, 0.5),
    y: number(input.y, 0, 1, 0.5),
    overlay: overlay(input.overlay, defaults),
    format: choice(input.format, formats, 'png'),
    ...parseComposer(input, composerDefaults),
  };
}

export function isId(value: string) {
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

export type Edit = Composer & {
  brandId: string | null;
  logoId?: string;
  ratio: (typeof ratios)[number];
  zoom: number;
  x: number;
  y: number;
  overlay: Overlay;
  format: (typeof formats)[number];
};

export type RatioOverlays = Partial<Record<Edit['ratio'], Overlay>>;

export function ratioOverlays(value: unknown): RatioOverlays {
  return Object.fromEntries(
    Object.entries(fields(value, ratios)).map(([ratio, rule]) => [ratio, overlay(rule)])
  );
}

export function readmeOptions(value: unknown) {
  const input =
    value === undefined ? {} : fields(value, ['height', 'top', 'bottom', 'section', 'header']);
  const integer = (value: unknown, min: number, max: number, fallback: number) => {
    const result = number(value, min, max, fallback);
    if (!Number.isInteger(result)) throw new CaptureError('invalid_fields', 400);
    return result;
  };
  for (const key of ['header', 'section']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') {
      throw new CaptureError('invalid_fields', 400);
    }
  }
  return {
    height: integer(input.height, 64, 10000, 10000),
    top: integer(input.top, -512, 512, 0),
    bottom: integer(input.bottom, -512, 512, 0),
    section: input.section === true,
    header: input.header === true,
  };
}

export type ReadmeOptions = ReturnType<typeof readmeOptions>;
