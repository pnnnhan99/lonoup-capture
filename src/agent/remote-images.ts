import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { CaptureError } from '../capture/input';

export const inlineLimit = 512 * 1024;
export const exportLimit = 32 * 1024 * 1024;
const storedLimit = 64 * 1024 * 1024;
const ttlMs = 5 * 60_000;

type Download = { bytes: Buffer; name: string; mimeType: string };

export class ImageLinks {
  private readonly items = new Map<string, Download & { expires: number }>();
  private stored = 0;
  private downloads = 0;
  private readonly timer = setInterval(() => this.sweep(), 30_000).unref();

  constructor(private readonly origin: string) {}

  private remove(key: string) {
    const item = this.items.get(key);
    if (!item) return;
    this.stored -= item.bytes.length;
    this.items.delete(key);
  }

  private sweep(now = Date.now()) {
    for (const [key, item] of this.items) {
      if (item.expires <= now) this.remove(key);
    }
  }

  add(image: Download) {
    if (image.bytes.length > exportLimit) throw new CaptureError('image_too_large', 422);
    this.sweep();
    if (this.items.size >= 16 || this.stored + image.bytes.length > storedLimit) {
      throw new CaptureError('download_capacity', 429);
    }
    const key = randomBytes(32).toString('base64url');
    const expires = Date.now() + ttlMs;
    this.items.set(key, { ...image, expires });
    this.stored += image.bytes.length;
    const viewUrl = this.origin + '/mcp/image/' + key;
    return {
      viewUrl,
      downloadUrl: viewUrl + '?download=1',
      expiresAt: new Date(expires).toISOString(),
    };
  }

  respond(key: string, attachment: boolean, head: boolean) {
    this.sweep();
    const image = this.items.get(key);
    if (!image) return new Response(null, { status: 404 });
    if (!head && this.downloads >= 4) return new Response(null, { status: 429 });
    let body: ReadableStream<Uint8Array> | null = null;
    if (!head) {
      this.downloads++;
      let offset = 0;
      body = new ReadableStream({
        pull: (controller) => {
          const end = Math.min(offset + 64 * 1024, image.bytes.length);
          controller.enqueue(image.bytes.subarray(offset, end));
          offset = end;
          if (offset === image.bytes.length) {
            this.downloads--;
            controller.close();
          }
        },
        cancel: () => {
          this.downloads--;
        },
      });
    }
    return new Response(body, {
      headers: {
        'Content-Type': image.mimeType,
        'Content-Length': String(image.bytes.length),
        'Content-Disposition':
          (attachment ? 'attachment' : 'inline') + '; filename="' + image.name + '"',
      },
    });
  }

  close() {
    clearInterval(this.timer);
    this.items.clear();
    this.stored = 0;
  }
}

export async function inlineImage(output: Download) {
  const source = sharp(output.bytes, { limitInputPixels: 16_000_000 });
  const { width, height } = await source.metadata();
  if (output.bytes.length <= inlineLimit && output.mimeType !== 'image/webp') {
    return {
      width,
      height,
      preview: {
        type: 'image' as const,
        data: output.bytes.toString('base64'),
        mimeType: output.mimeType,
      },
      reduced: false,
    };
  }
  // Keep the exported WebP or large image as-is for the download. JPEG previews
  // have broad host support and stay within the inline response budget.
  const preview = await source
    .resize(960, 960, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 74 })
    .toBuffer();
  return {
    width,
    height,
    preview:
      preview.length <= inlineLimit
        ? { type: 'image' as const, data: preview.toString('base64'), mimeType: 'image/jpeg' }
        : undefined,
    reduced: true,
  };
}
