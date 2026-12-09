import sharp from 'sharp';
import { CaptureError } from './input';
import { composeFrame } from './composer';
import type { Edit } from './schema';

sharp.cache({ memory: 32, items: 32, files: 0 });
sharp.concurrency(2);

export const MAX_UPLOAD = 4 * 1024 * 1024;
export const MAX_ORIGINAL = 24 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;

export async function normalizeLogo(bytes: Uint8Array) {
  if (bytes.length > MAX_UPLOAD) throw new CaptureError('upload_too_large', 413);
  const png = Buffer.from(bytes.subarray(0, 8)).equals(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  );
  const webp =
    Buffer.from(bytes.subarray(0, 4)).toString() === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString() === 'WEBP';
  if (!png && !webp) throw new CaptureError('invalid_logo', 422);
  try {
    const image = sharp(bytes, { limitInputPixels: 4_000_000, failOn: 'warning' });
    const info = await image.metadata();
    if (
      !info.hasAlpha ||
      (info.pages ?? 1) !== 1 ||
      (info.format !== 'png' && info.format !== 'webp')
    ) {
      throw new Error('Logo requires one frame and an alpha channel');
    }
    const logo = await image
      .rotate()
      .resize(768, 768, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    if (logo.length > MAX_UPLOAD) throw new Error('Logo exceeds the normalized size limit');
    const alpha = (await sharp(logo).stats()).channels[3];
    if (!alpha || alpha.min === 255 || alpha.max === 0) {
      throw new Error('Logo requires visible and transparent pixels');
    }
    return logo;
  } catch {
    throw new CaptureError('invalid_logo', 422);
  }
}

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

export async function renderImage(
  original: Buffer,
  logo: Buffer | null,
  config: Edit,
  preview: boolean,
  backgroundAsset?: Buffer
) {
  let image = sharp(original, { limitInputPixels: MAX_PIXELS });
  const source = await image.metadata();
  const crop = cropGeometry(source.width, source.height, config);
  const composing = config.canvas || config.background || config.card;
  let { width, height } = crop;
  if (composing) {
    const composed = await composeFrame(original, crop, config, backgroundAsset);
    image = sharp(composed.image);
    ({ width, height } = composed);
  }
  const full = crop.width === source.width && crop.height === source.height;
  if (
    !composing &&
    full &&
    (!logo || config.overlay.opacity === 0) &&
    (preview || config.format === 'png')
  ) {
    return original;
  }
  if (!composing && !full) image.extract(crop);

  if (logo && config.overlay.opacity > 0) {
    const { position, opacity, size, padding } = config.overlay;
    const shorter = Math.min(width, height);
    const inset = Math.round(shorter * padding);
    const logoWidth = Math.max(1, Math.min(width - 2 * inset, Math.round(width * size)));
    const logoHeight = Math.max(1, Math.min(height - 2 * inset, Math.round(height * size)));
    const resized = await sharp(logo)
      .resize(logoWidth, logoHeight, { fit: 'inside' })
      .toColourspace('srgb')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let i = 3; i < resized.data.length; i += 4) {
      resized.data[i] = Math.round(resized.data[i]! * opacity);
    }
    const raw = { width: resized.info.width, height: resized.info.height, channels: 4 as const };
    const left =
      position === 'custom'
        ? inset + Math.round((width - 2 * inset - raw.width) * (config.overlay.x ?? 0.5))
        : position === 'center'
          ? Math.floor((width - raw.width) / 2)
          : position.endsWith('left')
            ? inset
            : width - inset - raw.width;
    const top =
      position === 'custom'
        ? inset + Math.round((height - 2 * inset - raw.height) * (config.overlay.y ?? 0.5))
        : position === 'center'
          ? Math.floor((height - raw.height) / 2)
          : position.startsWith('top')
            ? inset
            : height - inset - raw.height;
    image.composite([{ input: resized.data, raw, left, top }]);
  }

  if (preview && composing && config.format === 'jpeg') {
    const composite = await image.png().toBuffer();
    return sharp(composite).flatten({ background: '#ffffff' }).png().toBuffer();
  }
  if (preview || config.format === 'png') return image.png().toBuffer();
  if (config.format === 'webp') return image.webp({ quality: 92 }).toBuffer();
  if (!logo || config.overlay.opacity === 0) {
    return image.flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
  }
  // Flatten after compositing so alpha in either layer has a predictable background.
  const composite = await image.png().toBuffer();
  return sharp(composite).flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
}
