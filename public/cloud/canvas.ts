import { CaptureError } from '../../src/capture/input';
import { canvasGeometry, cropGeometry, frameGeometry } from '../../src/capture/geometry';
import { defaultCanvas, defaultBackground, defaultCard } from '../../src/capture/composer-options';
import type { Edit } from '../../src/capture/schema';

function surface(width: number, height: number) {
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  const ctx = el.getContext('2d');
  if (!ctx) throw new CaptureError('page_too_large', 422);
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}
function encode(ctx: CanvasRenderingContext2D, format: string, quality = 0.92) {
  const mime = 'image/' + format;
  return new Promise<Blob>((resolve, reject) =>
    ctx.canvas.toBlob(
      (blob) =>
        blob?.type === mime && blob.size
          ? resolve(blob)
          : reject(new CaptureError('internal_error', 500)),
      mime,
      quality
    )
  );
}

export async function upload(file: File, logo: boolean) {
  if (file.size > (logo ? 4 : 8) * 1024 ** 2) throw new CaptureError('upload_too_large', 413);
  const error = new CaptureError(logo ? 'invalid_logo' : 'invalid_background', 422);
  let source: ImageBitmap | undefined;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const png = view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a;
    const webp = view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250;
    const jpeg = !logo && view.getUint16(0) === 0xffd8 && bytes[2] === 255;
    if (!png && !webp && !jpeg) throw error;
    let measured = false;
    function dimensions(w: number, h: number) {
      if (!w || !h || w * h > (logo ? 4 : 16) * 1e6) throw error;
      measured = true;
    }
    if (png) dimensions(view.getUint32(16), view.getUint32(20));
    if (jpeg) {
      // Bound the frame before allocating a decoded bitmap. Skip length-prefixed
      // metadata until the baseline, extended or progressive Start Of Frame.
      for (let i = 2; i + 4 <= bytes.length; ) {
        if (bytes[i++] !== 255) throw error;
        while (bytes[i] === 255) i++;
        const marker = bytes[i++]!;
        if (marker >= 0xc0 && marker <= 0xc2) {
          dimensions(view.getUint16(i + 5), view.getUint16(i + 3));
          break;
        }
        const length = view.getUint16(i);
        if (length < 2 || marker === 0xda || marker === 0xd9) throw error;
        i += length;
      }
    }
    if (png || webp) {
      for (let i = png ? 8 : 12; i + 8 <= bytes.length; ) {
        const type = view.getUint32(i + (png ? 4 : 0));
        if (type === 0x6163544c || type === 0x414e494d || type === 0x414e4d46) throw error;
        if (webp) {
          // VP8X canvas, VP8L packed 14-bit dimensions and lossy VP8 frame.
          const p = i + 8;
          if (type === 0x56503858) {
            if (view.getUint8(p) & 2) throw error;
            const uint24 = (n: number) => view.getUint16(n, true) + 65536 * view.getUint8(n + 2);
            dimensions(1 + uint24(p + 4), 1 + uint24(p + 7));
          } else if (type === 0x5650384c) {
            const bits = view.getUint32(p + 1, true);
            dimensions(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
          } else if (type === 0x56503820) {
            dimensions(view.getUint16(p + 6, true) & 16383, view.getUint16(p + 8, true) & 16383);
          }
        }
        const length = view.getUint32(i + (png ? 0 : 4), webp);
        i += length + (png ? 12 : 8 + (length % 2));
        if (i > bytes.length) throw error;
      }
    }
    if (!measured) throw error;
    source = await createImageBitmap(file);
    if (source.width * source.height > (logo ? 4 : 16) * 1e6) throw error;
    const scale = Math.min(1, (logo ? 768 : 1920) / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale)),
      height = Math.max(1, Math.round(source.height * scale));
    const ctx = surface(width, height);
    ctx.drawImage(source, 0, 0, width, height);
    if (logo) {
      const pixels = ctx.getImageData(0, 0, width, height).data;
      let transparent = false,
        visible = false;
      for (let i = 3; i < pixels.length; i += 4) {
        transparent ||= pixels[i]! < 255;
        visible ||= pixels[i]! > 0;
      }
      if (!transparent || !visible) throw error;
    }
    const blob = await encode(ctx, logo ? 'png' : 'webp', 0.9);
    if (blob.size > (logo ? 4 : 3) * 1024 ** 2) throw error;
    return { blob, width, height };
  } catch {
    throw error;
  } finally {
    source?.close();
  }
}
type Rect = { width: number; height: number; left: number; top: number };
function place(
  ctx: CanvasRenderingContext2D,
  src: ImageBitmap,
  box: Rect,
  fit: string,
  zoom = 1,
  x = 0.5,
  y = 0.5,
  crop: Rect = { ...box, left: 0, top: 0, width: src.width, height: src.height }
) {
  const sx = box.width / crop.width,
    sy = box.height / crop.height;
  const scale = fit === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy);
  const w = crop.width * (fit === 'fill' ? sx : scale) * zoom,
    h = crop.height * (fit === 'fill' ? sy : scale) * zoom;
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.left, box.top, box.width, box.height);
  ctx.clip();
  ctx.drawImage(
    src,
    crop.left,
    crop.top,
    crop.width,
    crop.height,
    box.left + (box.width - w) * x,
    box.top + (box.height - h) * y,
    w,
    h
  );
  ctx.restore();
}
export async function thumbnail(original: Blob) {
  const bitmap = await createImageBitmap(original);
  try {
    const ctx = surface(160, 100);
    place(ctx, bitmap, { left: 0, top: 0, width: 160, height: 100 }, 'cover');
    return await encode(ctx, 'webp', 0.75);
  } finally {
    bitmap.close();
  }
}
let cached: { id: string; bitmap: ImageBitmap } | undefined;
export async function render(
  id: string,
  config: Edit,
  preview: boolean,
  get: (key: string) => Promise<Blob>,
  outputSize?: { width: number; height: number }
) {
  if (cached?.id !== id) {
    const bitmap = await createImageBitmap(await get(id));
    cached?.bitmap.close();
    cached = { id, bitmap };
  }
  const source = cached.bitmap;
  const crop = cropGeometry(source.width, source.height, config);
  const canvas = config.canvas ?? defaultCanvas;
  const card = config.card ?? { ...defaultCard, enabled: false };
  const bg = config.background ?? defaultBackground;
  const compose = config.canvas || config.card || config.background;
  const { width, height } = outputSize ?? (compose ? canvasGeometry(crop, canvas, card) : crop);
  const ctx = surface(width, height);
  if (config.format === 'jpeg') {
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
  }
  if (!compose) ctx.drawImage(source, crop.left, crop.top, width, height, 0, 0, width, height);
  else {
    ctx.save();
    ctx.globalAlpha = bg.opacity;
    ctx.filter = 'brightness(' + bg.brightness + ')';
    if (bg.type === 'solid' || bg.type === 'gradient') {
      const angle = (bg.gradient.angle * Math.PI) / 180,
        dx = Math.sin(angle),
        dy = -Math.cos(angle),
        reach = (Math.abs(dx) * width + Math.abs(dy) * height) / 2;
      const gradient = ctx.createLinearGradient(
        width / 2 - dx * reach,
        height / 2 - dy * reach,
        width / 2 + dx * reach,
        height / 2 + dy * reach
      );
      gradient.addColorStop(0, bg.gradient.from);
      gradient.addColorStop(1, bg.gradient.to);
      ctx.fillStyle = bg.type === 'gradient' ? gradient : bg.color;
      ctx.fillRect(0, 0, width, height);
    } else if (bg.type === 'image' || bg.type === 'blurred_capture') {
      const blur = bg.type === 'blurred_capture';
      const image = blur ? source : await createImageBitmap(await get(bg.imageAssetId!));
      ctx.filter =
        'blur(' +
        bg.blur +
        'px) brightness(' +
        bg.brightness * (blur ? 0.78 : 1) +
        ') saturate(' +
        (blur ? 0.76 : 1) +
        ')';
      place(
        ctx,
        image,
        { left: 0, top: 0, width, height },
        blur ? 'cover' : bg.fit,
        blur ? Math.max(1, bg.scale) : bg.scale,
        bg.x,
        bg.y,
        blur ? crop : undefined
      );
      if (!blur) image.close();
    }
    ctx.restore();
    const { rect, margin, bar, radius, border, content } = frameGeometry(
      { width, height },
      crop,
      canvas.padding,
      card
    );
    ctx.save();
    ctx.translate(rect.left, rect.top);
    if (card.enabled) {
      ctx.beginPath();
      ctx.roundRect(0, 0, rect.width, rect.height, radius);
      ctx.save();
      if (card.shadow) {
        ctx.shadowBlur = 6 + 32 * card.shadow;
        ctx.shadowOffsetY = Math.max(1, Math.round(14 * card.shadow));
        ctx.shadowColor = 'rgba(0,0,0,' + card.shadow * 0.6 + ')';
      }
      ctx.fillStyle = card.color;
      ctx.fill();
      ctx.restore();
      ctx.clip();
    }
    place(
      ctx,
      source,
      { ...content, left: margin, top: margin + bar },
      card.fit,
      1,
      0.5,
      outputSize && card.fit === 'cover' ? config.y : 0.5,
      crop
    );
    if (bar) {
      ctx.fillStyle = '#f2f4f3';
      ctx.fillRect(border, border, rect.width - border * 2, bar);
      ctx.fillStyle = '#d1d8d4';
      ctx.fillRect(border, border + bar - 1, rect.width - border * 2, 1);
      ['#e65a55', '#edb641', '#50ae60'].forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(border + bar * (0.52 + i * 0.4), border + bar / 2, bar * 0.14, 0, 2 * Math.PI);
        ctx.fill();
      });
    }
    if (border) {
      ctx.lineWidth = border;
      ctx.strokeStyle = card.border.color;
      ctx.beginPath();
      ctx.roundRect(
        border / 2,
        border / 2,
        rect.width - border,
        rect.height - border,
        Math.max(0, radius - border / 2)
      );
      ctx.stroke();
    }
    ctx.restore();
  }
  const { opacity, position, padding, size, x, y } = config.overlay;
  if (config.brandId && opacity) {
    const logo = await createImageBitmap(await get(config.logoId ?? config.brandId));
    const inset = Math.round(Math.min(width, height) * padding);
    const scale = Math.min(
      Math.max(1, Math.min(width - 2 * inset, Math.round(width * size))) / logo.width,
      Math.max(1, Math.min(height - 2 * inset, Math.round(height * size))) / logo.height
    );
    const w = Math.max(1, Math.round(logo.width * scale)),
      h = Math.max(1, Math.round(logo.height * scale));
    const coord = (span: number, start: boolean, v = 0.5) =>
      position === 'custom'
        ? inset + Math.round((span - 2 * inset) * v)
        : position === 'center'
          ? Math.floor(span / 2)
          : start
            ? inset
            : span - inset;
    ctx.globalAlpha = opacity;
    ctx.drawImage(
      logo,
      coord(width - w, position.endsWith('left'), x),
      coord(height - h, position.startsWith('top'), y),
      w,
      h
    );
    logo.close();
  }
  return encode(ctx, preview ? 'png' : config.format);
}
