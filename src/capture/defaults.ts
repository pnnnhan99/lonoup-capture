import type { Theme, Mode } from './input';
import { type Edit, type Overlay, type RatioOverlays, edit, defaultOverlay } from './schema';
export const MAX_CAPTURES = 60;
export const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;
export const MAX_BRANDS = 25;
export const MAX_BACKGROUNDS = 24;
export const MAX_BACKGROUND_STORAGE = 48 * 1024 * 1024;

export const initialSettings = {
  language: 'en' as 'en' | 'vi',
  appearance: 'system' as 'system' | Theme,
  theme: 'light' as Theme,
  captureMode: 'auto' as Mode,
  defaultBrandId: null as string | null,
  defaultEdit: null as Edit | null,
  defaultPresetId: null as string | null,
};

export function resolveEdit(
  settings: typeof initialSettings,
  findPreset: (id: string) => { edit: Edit; overlays: RatioOverlays },
  brandOverlay: (id: string) => Overlay,
  brandChoice?: string | null,
  presetChoice?: string | null,
  ratioChoice?: Edit['ratio']
): Edit {
  const { defaultBrandId, defaultEdit, defaultPresetId } = settings;
  const presetId = presetChoice === undefined ? defaultPresetId : presetChoice;
  const preset = presetId ? findPreset(presetId) : null;
  const base = preset?.edit ?? defaultEdit ?? edit({});
  const brandId =
    brandChoice === undefined ? (preset?.edit.brandId ?? defaultBrandId) : brandChoice;
  const rules = brandId ? brandOverlay(brandId) : defaultOverlay;
  const sameBrand = base.brandId === brandId;
  const ratio = ratioChoice ?? base.ratio;
  return {
    ...base,
    brandId,
    ratio,
    logoId: sameBrand ? base.logoId : undefined,
    overlay: sameBrand ? (preset?.overlays[ratio] ?? base.overlay) : rules,
  };
}
