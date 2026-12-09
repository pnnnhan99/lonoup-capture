import { z } from 'zod';
import { CaptureError } from './input';
import {
  alignments,
  backgroundTypes,
  cardStyles,
  defaultBackground,
  defaultCanvas,
  defaultCard,
  imageFits,
  ratios,
  type Composer,
} from './composer-options';

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const fraction = z.number().min(0).max(1);
const canvasSchema = z
  .object({
    ratio: z.enum(ratios).default(defaultCanvas.ratio),
    padding: z.number().min(0).max(0.35).default(defaultCanvas.padding),
  })
  .strict();
const gradientSchema = z
  .object({
    from: color.default(defaultBackground.gradient.from),
    to: color.default(defaultBackground.gradient.to),
    angle: z.number().min(0).max(360).default(defaultBackground.gradient.angle),
  })
  .strict();
const backgroundSchema = z
  .object({
    type: z.enum(backgroundTypes).default(defaultBackground.type),
    color: color.default(defaultBackground.color),
    gradient: gradientSchema.default(defaultBackground.gradient),
    imageAssetId: z
      .string()
      .uuid()
      .regex(/^[a-f0-9-]+$/)
      .nullable()
      .default(null),
    fit: z.enum(imageFits).default(defaultBackground.fit),
    blur: z.number().min(0).max(80).default(defaultBackground.blur),
    opacity: fraction.default(defaultBackground.opacity),
    brightness: z.number().min(0.25).max(2).default(defaultBackground.brightness),
    scale: z.number().min(0.5).max(2).default(defaultBackground.scale),
    x: fraction.default(defaultBackground.x),
    y: fraction.default(defaultBackground.y),
  })
  .strict();
const borderSchema = z
  .object({
    width: z.number().min(0).max(32).default(defaultCard.border.width),
    color: color.default(defaultCard.border.color),
  })
  .strict();
const cardSchema = z
  .object({
    enabled: z.boolean().default(defaultCard.enabled),
    style: z.enum(cardStyles).default(defaultCard.style),
    color: color.default(defaultCard.color),
    radius: z.number().min(0).max(0.35).default(defaultCard.radius),
    shadow: fraction.default(defaultCard.shadow),
    border: borderSchema.default(defaultCard.border),
    padding: z.number().min(0).max(0.25).default(defaultCard.padding),
    fit: z.enum(imageFits).default(defaultCard.fit),
    align: z.enum(alignments).default(defaultCard.align),
    offsetX: z.number().min(-0.5).max(0.5).default(defaultCard.offsetX),
    offsetY: z.number().min(-0.5).max(0.5).default(defaultCard.offsetY),
    scale: z.number().min(0.2).max(1).default(defaultCard.scale),
  })
  .strict();

export const composerKeys = ['canvas', 'background', 'card'] as const;

// Use these definitions for MCP input as well as the local REST edit parser.
export const composerInput = {
  canvas: canvasSchema.partial().nullable().optional(),
  background: backgroundSchema
    .partial()
    .extend({ gradient: gradientSchema.partial().optional() })
    .nullable()
    .optional(),
  card: cardSchema
    .partial()
    .extend({ border: borderSchema.partial().optional() })
    .nullable()
    .optional(),
};

const composerSchema = z.object(composerInput).strict();

export function parseComposer(input: Record<string, unknown>, defaults: Composer = {}): Composer {
  const result = composerSchema.safeParse(
    Object.fromEntries(composerKeys.map((key) => [key, input[key]]))
  );
  if (!result.success) throw new CaptureError('invalid_fields', 400);
  const { canvas, background, card } = result.data;
  return {
    ...(canvas === undefined
      ? defaults.canvas && { canvas: defaults.canvas }
      : canvas && {
          canvas: canvasSchema.parse({ ...defaults.canvas, ...canvas }),
        }),
    ...(background === undefined
      ? defaults.background && { background: defaults.background }
      : background && {
          background: backgroundSchema.parse({
            ...defaults.background,
            ...background,
            blur:
              background.blur ??
              (background.type === 'blurred_capture' &&
              defaults.background?.type !== 'blurred_capture'
                ? 22
                : defaults.background?.blur),
            gradient: { ...defaults.background?.gradient, ...background.gradient },
          }),
        }),
    ...(card === undefined
      ? defaults.card && { card: defaults.card }
      : card && {
          card: cardSchema.parse({
            ...defaults.card,
            ...card,
            border: { ...defaults.card?.border, ...card.border },
          }),
        }),
  };
}
