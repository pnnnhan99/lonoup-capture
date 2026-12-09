import { z } from 'zod';
import { modes, themes } from '../capture/input';
import { positions } from '../capture/schema';

export const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]+$/);
export const selection = {
  brandId: id.nullable().optional(),
  presetId: id.nullable().optional(),
};
export const unit = z.number().min(0).max(1).optional();
export const overlaySchema = z
  .object({
    position: z.enum(positions).optional(),
    size: z.number().min(0.05).max(0.6).optional(),
    opacity: unit,
    padding: z.number().min(0).max(0.2).optional(),
    x: unit,
    y: unit,
  })
  .strict()
  .optional();
export const captureSchema = z
  .object({
    url: z.string().url().max(2048),
    mode: z.enum(modes).optional(),
    theme: z.enum(themes).optional(),
    ...selection,
    readme: z
      .object({
        height: z.number().int().min(64).max(10000).optional(),
        top: z.number().int().min(-512).max(512).optional(),
        bottom: z.number().int().min(-512).max(512).optional(),
        section: z.boolean().optional(),
        header: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
