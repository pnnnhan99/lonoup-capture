import { CaptureError } from './input';
import type { Edit } from './schema';
import type { Composer, Card } from './composer-options';
export function cropGeometry(width: number, height: number, config: Edit) {
  let cropWidth = Math.max(1, Math.floor(width / config.zoom));
  let cropHeight = Math.max(1, Math.floor(height / config.zoom));
  if (config.ratio !== 'original') {
    const [rw, rh] = config.ratio.split(':').map(Number) as [number, number];
    const factor = Math.floor(Math.min(cropWidth / rw, cropHeight / rh));
    if (factor < 1) throw new CaptureError('crop_too_small', 422);
    cropWidth = rw * factor;
    cropHeight = rh * factor;
  }
  return {
    width: cropWidth,
    height: cropHeight,
    left: Math.round((width - cropWidth) * config.x),
    top: Math.round((height - cropHeight) * config.y),
  };
}

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const size = (value: number) => Math.max(1, Math.round(value));
const shorter = ({ width, height }: Size) => Math.min(width, height);
function browserBar({ width, height }: Size, card: Card) {
  return card.enabled && card.style === 'browser'
    ? Math.min(Math.round(width * 0.046), Math.floor(height / 4), 64)
    : 0;
}

export function canvasGeometry(crop: Size, config: NonNullable<Composer['canvas']>, card: Card) {
  const framedHeight = crop.height + browserBar(crop, card);
  const [w, h] =
    config.ratio === 'original' ? [crop.width, framedHeight] : config.ratio.split(':').map(Number);
  const ratio = w! / h!;
  const border = card.enabled ? Math.round(card.border.width) : 0;
  const inset = card.enabled ? card.padding : 0;
  const pad = 1 - 2 * (config.padding + inset - 2 * config.padding * inset);
  const width = Math.max(crop.width + 2 * border, (framedHeight + 2 * border) * ratio) / pad;
  const height = width / ratio;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  if (config.ratio !== 'original') {
    const multiple = Math.max(1, Math.floor(Math.min((width * scale) / w!, (height * scale) / h!)));
    return { width: w! * multiple, height: h! * multiple };
  }
  return { width: size(width * scale), height: size(height * scale) };
}

export function frameGeometry(canvas: Size, crop: Size, padding: number, card: Card) {
  const inset = Math.floor(shorter(canvas) * padding);
  const availableW = size((canvas.width - inset * 2) * card.scale);
  const availableH = size((canvas.height - inset * 2) * card.scale);
  const border = card.enabled
    ? Math.min(
        Math.round(card.border.width),
        Math.floor((Math.min(availableW, availableH) - 1) / 2)
      )
    : 0;
  const inner = card.enabled
    ? Math.min(
        Math.floor(shorter(canvas) * card.padding),
        Math.floor((Math.min(availableW, availableH) - 1) / 2) - border
      )
    : 0;
  const margin = inner + border;
  const room = { width: availableW - 2 * margin, height: availableH - 2 * margin };
  const contain = card.fit === 'contain';
  const naturalBar = browserBar(crop, card);
  const scale = Math.min(1, room.width / crop.width, room.height / (crop.height + naturalBar));
  const bar = contain
    ? Math.min(Math.floor(naturalBar * scale), room.height - 1)
    : browserBar(room, card);
  const content = contain
    ? {
        width: size(crop.width * scale),
        height: Math.min(room.height - bar, size(crop.height * scale)),
      }
    : { ...room, height: room.height - bar };
  const width = content.width + 2 * margin;
  const height = content.height + bar + 2 * margin;
  const along = (space: number, fraction: number, offset: number) => {
    const aligned = inset + (space - 2 * inset) * fraction;
    return clamp(Math.round(aligned + offset * shorter(canvas)), 0, space);
  };
  const x = card.align.endsWith('left') ? 0 : card.align.endsWith('right') ? 1 : 0.5;
  const y = card.align.startsWith('top') ? 0 : card.align.startsWith('bottom') ? 1 : 0.5;
  const rect = rectangle(
    width,
    height,
    along(canvas.width - width, x, card.offsetX),
    along(canvas.height - height, y, card.offsetY)
  );
  return { rect, content, margin, border, bar, radius: Math.round(shorter(rect) * card.radius) };
}

const MAX_EDGE = 1920;
type Size = { width: number; height: number };
type Rect = Size & { left: number; top: number };

const rectangle = (width: number, height: number, left = 0, top = 0): Rect => ({
  width,
  height,
  left,
  top,
});
