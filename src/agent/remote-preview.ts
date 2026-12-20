import { App } from '@modelcontextprotocol/ext-apps';

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const app = new App({ name: 'LonoUp Capture preview', version: '1.0.0' });
const status = el('status');
const image = el<HTMLImageElement>('image');
const download = el<HTMLAnchorElement>('download');
const preview = el('preview');

function imageLink(value: unknown, download: boolean) {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      /^[/]mcp[/]image[/][A-Za-z0-9_-]{43}$/.test(url.pathname) &&
      url.search === (download ? '?download=1' : '')
    ) {
      return url.href;
    }
  } catch {
    // A tool result may omit the link.
  }
}

app.ontoolresult = (result) => {
  const output = result.structuredContent ?? {};
  const viewUrl = imageLink(result._meta?.viewUrl, false);
  const downloadUrl = imageLink(result._meta?.downloadUrl, true);
  preview.hidden = true;
  image.removeAttribute('src');
  image.onload = null;
  image.onerror = null;
  download.removeAttribute('href');
  download.removeAttribute('download');
  download.target = '_blank';
  const validImage = (value: unknown): value is { mimeType: string; data: string } => {
    if (!value || typeof value !== 'object') return false;
    const { mimeType, data } = value as Record<string, unknown>;
    return (
      (mimeType === 'image/png' || mimeType === 'image/jpeg') &&
      typeof data === 'string' &&
      data.length <= 4194304 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(data)
    );
  };
  const supplied = result._meta?.previewImage;
  const embedded = validImage(supplied)
    ? supplied
    : !viewUrl && result.content?.find((block) => block.type === 'image' && validImage(block));
  if (result.isError || (!embedded && (!viewUrl || !downloadUrl))) {
    status.textContent = result.isError
      ? 'Capture failed.'
      : 'No image data received. Refresh the plugin and try again.';
    return;
  }
  el('source').textContent = typeof output.sourceUrl === 'string' ? output.sourceUrl : '';
  el('dimensions').textContent =
    String(output.width) +
    ' × ' +
    String(output.height) +
    ' · ' +
    String(output.format).toUpperCase();
  if (validImage(embedded)) {
    const data = 'data:' + embedded.mimeType + ';base64,' + embedded.data;
    download.href = data;
    download.download = embedded.mimeType === 'image/png' ? 'lonoup.png' : 'lonoup.jpg';
    download.removeAttribute('target');
    image.onerror = () => {
      status.textContent = 'Could not display the image. Try Download.';
    };
    image.src = data;
    status.textContent = '';
    preview.hidden = false;
    return;
  }
  if (!downloadUrl || !viewUrl) return;
  download.href = downloadUrl;
  status.textContent = 'Loading image…';
  image.onload = () => {
    status.textContent = '';
  };
  image.onerror = () => {
    if (image.src !== viewUrl) {
      image.src = viewUrl;
      return;
    }
    status.textContent = 'Image unavailable or the link has expired.';
  };
  const inline = result.content?.find(
    (block) =>
      block.type === 'image' &&
      ['image/png', 'image/jpeg'].includes(block.mimeType) &&
      block.data.length <= 700_000 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(block.data)
  );
  image.src =
    inline?.type === 'image' ? 'data:' + inline.mimeType + ';base64,' + inline.data : viewUrl;
  preview.hidden = false;
};
download.addEventListener('click', (event) => {
  if (download.hasAttribute('download')) return;
  if (!app.getHostCapabilities()?.openLinks) return;
  event.preventDefault();
  void app.openLink({ url: download.href }).catch(() => {
    status.textContent = 'Could not open the download.';
  });
});
void app.connect().catch(() => {
  status.textContent = 'Could not connect to the MCP Apps host.';
});
