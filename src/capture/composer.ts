import sharp, { type OverlayOptions } from 'sharp';
import { CaptureError } from './input';
import {
  defaultBackground,
  defaultCanvas,
  defaultCard,
  type Card,
  type Composer,
} from './composer-options';

export const MAX_BACKGROUND_UPLOAD = 8 * 1024 * 1024;
export const MAX_BACKGROUND_BYTES = 3 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const MAX_EDGE = 1920;
type Size = { width: number; height: number };
type Rect = Size & { left: number; top: number };

export async function normalizeBackground(bytes: Uint8Array) {
  if (bytes.length > MAX_BACKGROUND_UPLOAD) throw new CaptureError('upload_too_large', 413);
  const png = Buffer.from(bytes.subarray(0, 8)).equals(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  );
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp =
    Buffer.from(bytes.subarray(0, 4)).toString() === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString() === 'WEBP';
  if (!png && !jpeg && !webp) throw new CaptureError('invalid_background', 422);
  try {
    const input = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning' });
    const info = await input.metadata();
    if (!['png', 'jpeg', 'webp'].includes(info.format ?? '') || (info.pages ?? 1) !== 1) {
      throw new Error('Unsupported image');
    }
    const result = await input
      .rotate()
      .resize(MAX_EDGE, MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .webp({ quality: 90 })
      .toBuffer({ resolveWithObject: true });
    if (result.data.length > MAX_BACKGROUND_BYTES) throw new Error('Normalized image too large');
    return { bytes: result.data, width: result.info.width, height: result.info.height };
  } catch {
    throw new CaptureError('invalid_background', 422);
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const size = (value: number) => Math.max(1, Math.round(value));
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
const shorter = ({ width, height }: Size) => Math.min(width, height);
const rectangle = (width: number, height: number, left = 0, top = 0): Rect => ({
  width,
  height,
  left,
  top,
});

function document({ width, height }: Size, body: string) {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      width +
      '" height="' +
      height +
      '">' +
      body +
      '</svg>'
  );
}

function shape(rect: Rect, radius: number, attributes: string) {
  return (
    '<rect x="' +
    rect.left +
    '" y="' +
    rect.top +
    '" width="' +
    rect.width +
    '" height="' +
    rect.height +
    '" rx="' +
    radius +
    '" ' +
    attributes +
    '/>'
  );
}

function sheet(dimensions: Size) {
  return sharp({ create: { ...dimensions, channels: 4, background: transparent } });
}

function browserBar({ width, height }: Size, card: Card) {
  return card.enabled && card.style === 'browser'
    ? Math.min(Math.round(width * 0.046), Math.floor(height / 4), 64)
    : 0;
}

function browserHeader(rect: Rect) {
  const { left, top, width, height } = rect;
  const dots = ['#e65a55', '#edb641', '#50ae60'].map(
    (color, index) =>
      '<circle cx="' +
      (left + height * (0.52 + index * 0.4)) +
      '" cy="' +
      (top + height / 2) +
      '" r="' +
      height * 0.14 +
      '" fill="' +
      color +
      '"/>'
  );
  return (
    shape(rect, 0, 'fill="#f2f4f3"') +
    dots.join('') +
    shape(rectangle(width, 1, left, top + height - 1), 0, 'fill="#d1d8d4"')
  );
}

function canvasGeometry(crop: Size, config: NonNullable<Composer['canvas']>, card: Card) {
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

/** Crop in source coordinates first so an unusually tall source cannot create a huge intermediate. */
async function placeImage(
  bytes: Buffer,
  source: Size,
  box: Size,
  fit: Card['fit'],
  zoom: number,
  x: number,
  y: number,
  effects?: { blur: number; brightness: number; opacity: number; saturation: number }
): Promise<OverlayOptions> {
  const scaleX = box.width / source.width;
  const scaleY = box.height / source.height;
  const fitScale = fit === 'contain' ? Math.min(scaleX, scaleY) : Math.max(scaleX, scaleY);
  const wide = source.width * (fit === 'fill' ? scaleX : fitScale) * zoom;
  const high = source.height * (fit === 'fill' ? scaleY : fitScale) * zoom;
  const axis = (length: number, viewport: number, pixels: number, align: number) => {
    const start = (viewport - length) * align;
    const shownStart = Math.max(0, start);
    const shownEnd = Math.min(viewport, start + length);
    const outputStart = clamp(Math.round(shownStart), 0, viewport - 1);
    const outputEnd = clamp(Math.round(shownEnd), outputStart + 1, viewport);
    const inputStart = clamp(Math.floor(((shownStart - start) * pixels) / length), 0, pixels - 1);
    const inputEnd = clamp(
      Math.ceil(((shownEnd - start) * pixels) / length),
      inputStart + 1,
      pixels
    );
    return {
      outputStart,
      outputLength: outputEnd - outputStart,
      inputStart,
      inputLength: inputEnd - inputStart,
    };
  };
  const h = axis(wide, box.width, source.width, x);
  const v = axis(high, box.height, source.height, y);
  const pipeline = sharp(bytes, { limitInputPixels: MAX_PIXELS })
    .extract(rectangle(h.inputLength, v.inputLength, h.inputStart, v.inputStart))
    .resize(h.outputLength, v.outputLength, { fit: 'fill' })
    .ensureAlpha();
  if (effects) {
    if (effects.blur >= 0.3) pipeline.blur(effects.blur);
    pipeline.modulate({ brightness: effects.brightness, saturation: effects.saturation });
  }
  const { data, info } = await pipeline
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (effects && effects.opacity < 1) {
    for (let offset = 3; offset < data.length; offset += 4) {
      data[offset] = Math.round(data[offset]! * effects.opacity);
    }
  }
  return {
    input: data,
    raw: { width: info.width, height: info.height, channels: 4 },
    left: h.outputStart,
    top: v.outputStart,
  };
}

function frameGeometry(canvas: Size, crop: Size, padding: number, card: Card) {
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

export async function composeFrame(original: Buffer, crop: Rect, config: Composer, asset?: Buffer) {
  const canvas = config.canvas ?? defaultCanvas;
  const background = config.background ?? defaultBackground;
  const card = config.card ?? { ...defaultCard, enabled: false };
  const dims = canvasGeometry(crop, canvas, card);
  const layers: OverlayOptions[] = [];
  const full = rectangle(dims.width, dims.height);
  const cropped = await sharp(original, { limitInputPixels: MAX_PIXELS })
    .extract(crop)
    .png()
    .toBuffer();

  if (background.type === 'solid' || background.type === 'gradient') {
    const { gradient } = background;
    const angle = (gradient.angle * Math.PI) / 180;
    const dx = Math.sin(angle),
      dy = -Math.cos(angle);
    const reach = (Math.abs(dx) * dims.width + Math.abs(dy) * dims.height) / 2;
    const stops =
      '<defs><linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="' +
      (dims.width / 2 - dx * reach) +
      '" y1="' +
      (dims.height / 2 - dy * reach) +
      '" x2="' +
      (dims.width / 2 + dx * reach) +
      '" y2="' +
      (dims.height / 2 + dy * reach) +
      '"><stop stop-color="' +
      gradient.from +
      '"/><stop offset="1" stop-color="' +
      gradient.to +
      '"/></linearGradient></defs>';
    const gradientMode = background.type === 'gradient';
    layers.push({
      input: document(
        dims,
        (gradientMode ? stops : '') +
          shape(
            full,
            0,
            'fill="' +
              (gradientMode ? 'url(#bg)' : background.color) +
              '" fill-opacity="' +
              background.opacity +
              '"'
          )
      ),
    });
    if (background.brightness !== 1) {
      const layer = layers[0]!;
      layer.input = await sharp(layer.input as Buffer)
        .modulate({ brightness: background.brightness })
        .png()
        .toBuffer();
    }
  } else if (background.type === 'image' || background.type === 'blurred_capture') {
    const blurred = background.type === 'blurred_capture';
    const image = blurred ? cropped : asset;
    if (!image) throw new CaptureError('background_missing', 404);
    const source = blurred ? crop : await sharp(image).metadata();
    layers.push(
      await placeImage(
        image,
        source,
        dims,
        blurred ? 'cover' : background.fit,
        blurred ? Math.max(1, background.scale) : background.scale,
        background.x,
        background.y,
        {
          blur: background.blur,
          brightness: background.brightness * (blurred ? 0.78 : 1),
          opacity: background.opacity,
          saturation: blurred ? 0.76 : 1,
        }
      )
    );
  }

  const { rect, content, margin, border, bar, radius } = frameGeometry(
    dims,
    crop,
    canvas.padding,
    card
  );
  const foreground = await placeImage(cropped, crop, content, card.fit, 1, 0.5, 0.5);
  if (card.enabled) {
    if (card.shadow > 0) {
      const offset = Math.max(1, Math.round(14 * card.shadow));
      const mask = document(
        dims,
        shape(
          { ...rect, top: rect.top + offset },
          radius,
          'fill="#000000" fill-opacity="' + card.shadow * 0.6 + '"'
        )
      );
      layers.push({
        input: await sharp(mask)
          .blur(3 + 16 * card.shadow)
          .png()
          .toBuffer(),
      });
    }
    const local = rectangle(rect.width, rect.height);
    const cardLayers: OverlayOptions[] = [
      { input: document(rect, shape(local, radius, 'fill="' + card.color + '"')) },
      {
        ...foreground,
        left: margin + (foreground.left ?? 0),
        top: margin + bar + (foreground.top ?? 0),
      },
    ];
    if (bar) {
      cardLayers.push({
        input: document(
          rect,
          browserHeader(rectangle(rect.width - 2 * border, bar, border, border))
        ),
      });
    }
    if (border) {
      const borderBox = rectangle(
        rect.width - border,
        rect.height - border,
        border / 2,
        border / 2
      );
      cardLayers.push({
        input: document(
          rect,
          shape(
            borderBox,
            Math.max(0, radius - border / 2),
            'fill="none" stroke="' + card.border.color + '" stroke-width="' + border + '"'
          )
        ),
      });
    }
    cardLayers.push({
      input: document(rect, shape(local, radius, 'fill="#ffffff"')),
      blend: 'dest-in',
    });
    layers.push({
      input: await sheet(rect).composite(cardLayers).png().toBuffer(),
      left: rect.left,
      top: rect.top,
    });
  } else {
    layers.push({
      ...foreground,
      left: rect.left + (foreground.left ?? 0),
      top: rect.top + (foreground.top ?? 0),
    });
  }
  return { image: await sheet(dims).composite(layers).png().toBuffer(), ...dims };
}
