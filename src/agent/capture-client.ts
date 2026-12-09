import { CaptureError } from '../capture/input';
import { formats } from '../capture/schema';

const port = Number(process.env.CAPTURE_MCP_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('CAPTURE_MCP_PORT must be a valid loopback port.');
}
const base = 'http://127.0.0.1:' + port + '/api/v1/';
async function request(path: string, body?: object) {
  let response: Response;
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(80000),
    });
  } catch {
    throw new CaptureError('api_unavailable', 503);
  }
  if (!response.ok) {
    const details = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const code =
      typeof details?.error === 'string' && /^[a-z_]+$/.test(details.error)
        ? details.error
        : 'http_' + response.status;
    throw new CaptureError(code, response.status);
  }
  return response;
}

export async function json(path: string, body?: object) {
  return (await request(path, body)).json();
}

export async function exportImage(captureId: string, overrides: object, limit = 70 * 1024 * 1024) {
  const response = await request('captures/' + captureId + '/export', {
    fromSaved: true,
    ...overrides,
  });
  const mimeType = response.headers.get('content-type');
  const format = formats.find((item) => mimeType === 'image/' + item);
  const name = response.headers
    .get('content-disposition')
    ?.match(/^attachment; filename="([a-z0-9._-]+)"$/)?.[1];
  const extension = format === 'jpeg' ? 'jpg' : format;
  if (
    !mimeType ||
    !format ||
    !extension ||
    !name ||
    name.length > 150 ||
    !name.endsWith('.' + extension) ||
    !response.body
  ) {
    await response.body?.cancel();
    throw new CaptureError('invalid_response', 502);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new CaptureError('image_too_large', 422);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!length) throw new CaptureError('invalid_response', 502);
  return { mimeType, format, name, extension, bytes: Buffer.concat(chunks, length) };
}
