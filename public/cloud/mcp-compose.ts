import { render } from './canvas';
import { defaultBackground, defaultCard } from '../../src/capture/composer-options';
import { defaultOverlay } from '../../src/capture/schema';
import type { Layout } from '../../src/agent/cloud-layout';

export type ComposeInput = {
  source: string;
  logo?: string;
  format: 'png' | 'jpeg';
  layout: Layout;
  size: { width: number; height: number };
};
function png(data: string) {
  return new Blob([Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))], { type: 'image/png' });
}
export async function compose({ source, logo, format, layout, size }: ComposeInput) {
  const blob = await render(
    'capture',
    {
      brandId: layout.logo ? 'logo' : null,
      ratio: 'original',
      zoom: 1,
      x: 0.5,
      y: 0,
      format,
      overlay: {
        ...defaultOverlay,
        position: 'bottom-left',
        padding: layout.preset ? 0.022 : defaultOverlay.padding,
        ...layout.overlay,
      },
      canvas: {
        ratio: 'original',
        padding:
          layout.padding ??
          (layout.logo && layout.preset ? 0.09 : layout.background || layout.preset ? 0.05 : 0),
      },
      background: { ...defaultBackground, type: 'solid', color: layout.background ?? '#ffffff' },
      card: { ...defaultCard, enabled: false, fit: layout.fit ?? 'contain' },
    },
    false,
    async (key) => png(key === 'capture' ? source : logo!),
    size
  );
  if (blob.size > 3 * 1024 * 1024) return '';
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
Object.assign(globalThis, { compose });
