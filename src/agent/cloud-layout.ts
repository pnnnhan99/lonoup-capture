import { z } from 'zod';
import { overlaySchema } from './tool-schema';
import { CaptureError } from '../capture/input';

const presets = {
  'facebook-portrait': [1080, 1350],
  'facebook-square': [1080, 1080],
  'facebook-landscape': [1200, 630],
} as const;

const dimension = z.number().int().min(64).max(4096).optional();
export const layoutFields = {
  width: dimension.describe('Output image width in pixels, independent of browser viewport.'),
  height: dimension.describe(
    'Output image height in pixels. Use readme.height to limit source content.'
  ),
  preset: z
    .enum(['facebook-portrait', 'facebook-square', 'facebook-landscape'])
    .optional()
    .describe('Facebook sizes: portrait 1080x1350, square 1080x1080, landscape 1200x630.'),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe('Solid canvas color #RRGGBB.'),
  padding: z
    .number()
    .min(0)
    .max(0.3)
    .optional()
    .describe('Canvas inset as fraction of shorter edge.'),
  fit: z
    .enum(['contain', 'cover'])
    .optional()
    .describe(
      'Contain keeps the whole screenshot. Cover fills the canvas and crops tall pages from the top.'
    ),
  logo: z.enum(['dev-lang-thang']).optional().describe('Dev Lang Thang logo. Omit for no logo.'),
  overlay: overlaySchema.describe('Logo placement, default bottom-left. Requires logo.'),
};
export type Layout = z.infer<z.ZodObject<typeof layoutFields>>;
export function layoutFor(input: Layout) {
  if (!Object.values(input).some((v) => v !== undefined)) return;
  if (input.overlay && !input.logo) throw new CaptureError('logo_required', 400);
  const preset = input.preset && presets[input.preset];
  const width = input.width ?? preset?.[0],
    height = input.height ?? preset?.[1];
  if (preset && (width !== preset[0] || height !== preset[1])) {
    throw new CaptureError('preset_size_conflict', 400);
  }
  if (width && height && width * height > 16000000) throw new CaptureError('page_too_large', 422);
  return { ...input, width, height };
}
export function outputSize(source: { width: number; height: number }, layout: Layout) {
  const width =
    layout.width ??
    (layout.height ? Math.round((source.width * layout.height) / source.height) : source.width);
  const height =
    layout.height ??
    (layout.width ? Math.round((source.height * layout.width) / source.width) : source.height);
  if (width < 1 || height < 1 || width > 10000 || height > 10000 || width * height > 16000000) {
    throw new CaptureError('page_too_large', 422);
  }
  return { width, height };
}
