import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { HTTPRequest, Page } from 'puppeteer';
import { CaptureError, publicAddress, targetUrl } from './input';

const MAX_RESPONSE = 12 * 1024 * 1024;
const MAX_TOTAL = 64 * 1024 * 1024;
const MAX_REQUESTS = 220;
const MAX_PENDING = 32;

export async function resolvePublic(host: string): Promise<string[]> {
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true })).map((item) => item.address);
  if (!addresses.length || addresses.some((address) => !publicAddress(address))) {
    throw new CaptureError('blocked_target', 422);
  }
  return addresses;
}

export function pinPublicAddresses(resolve = resolvePublic) {
  const dns = new Map<string, Promise<string[]>>();
  return (host: string) => {
    let resolution = dns.get(host);
    if (!resolution) {
      resolution = resolve(host);
      dns.set(host, resolution);
    }
    return resolution;
  };
}

export async function controlNetwork(page: Page, lifetime: AbortSignal) {
  let bytes = 0;
  let requests = 0;
  let pending = 0;
  let navigationError: CaptureError | undefined;
  let navigationStatus = 0;
  const pinnedAddress = pinPublicAddresses();

  const handle = async (request: HTTPRequest) => {
    const isMain = request.isNavigationRequest() && request.frame() === page.mainFrame();
    const resource = request.resourceType();
    if (request.url().startsWith('data:') && ['image', 'font'].includes(resource)) {
      await request.continue();
      return;
    }
    if (
      request.method() !== 'GET' ||
      request.redirectChain().length >= 8 ||
      !['document', 'stylesheet', 'image', 'font', 'other'].includes(resource) ||
      (resource === 'document' && !isMain) ||
      ++requests > MAX_REQUESTS ||
      pending >= MAX_PENDING
    ) {
      await request.abort('blockedbyclient');
      return;
    }

    pending++;
    try {
      const url = targetUrl(request.url());
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const timeout = AbortSignal.any([lifetime, AbortSignal.timeout(isMain ? 18000 : 5000)]);
      const addresses = await pinnedAddress(host);
      timeout.throwIfAborted();

      // Connect to the validated numeric address. Keep the origin hostname for HTTP and TLS.
      const address = addresses.find((value) => isIP(value) === 4) ?? addresses[0];
      const response = await new Promise<{
        status: number;
        headers: Record<string, string>;
        body: Buffer;
      }>((resolve, reject) => {
        const secure = url.protocol === 'https:';
        const send = secure ? httpsRequest : httpRequest;
        const accept = request.headers().accept;
        const outgoing = send(
          {
            hostname: address,
            port: secure ? 443 : 80,
            ...(secure && !isIP(host) ? { servername: host } : {}),
            ...(secure ? { rejectUnauthorized: true } : {}),
            path: url.pathname + url.search,
            agent: false,
            signal: timeout,
            headers: {
              Host: url.host,
              'User-Agent': request.headers()['user-agent'] ?? 'LonoUp Capture',
              'Accept-Encoding': 'identity',
              ...(accept ? { Accept: accept } : {}),
            },
          },
          (incoming) => {
            const chunks: Buffer[] = [];
            let size = 0;
            incoming.on('error', reject);
            incoming.on('data', (chunk: Buffer) => {
              size += chunk.length;
              bytes += chunk.length;
              if (size > MAX_RESPONSE || bytes > MAX_TOTAL) {
                incoming.destroy(new CaptureError('page_too_large', 422));
              } else {
                chunks.push(chunk);
              }
            });
            incoming.on('end', () => {
              const headers: Record<string, string> = {};
              for (const name of [
                'content-type',
                'content-encoding',
                'location',
                'access-control-allow-origin',
              ]) {
                const value = incoming.headers[name];
                if (typeof value === 'string') headers[name] = value;
              }
              const status = incoming.statusCode ?? 502;
              // Do not let remote sites trigger downloads in the capture profile.
              if (
                isMain &&
                status >= 200 &&
                status < 300 &&
                !/^text\/html\b|^application\/xhtml\+xml\b/i.test(headers['content-type'] ?? '')
              ) {
                reject(new CaptureError('page_unavailable', 422));
                return;
              }
              resolve({ status, headers, body: Buffer.concat(chunks, size) });
            });
          }
        );
        outgoing.on('error', reject);
        outgoing.end();
      });
      if (isMain) navigationStatus = response.status;
      if (!request.isInterceptResolutionHandled()) await request.respond(response);
    } catch (error) {
      if (isMain) {
        navigationError =
          error instanceof CaptureError
            ? error
            : new CaptureError(
                error instanceof Error && error.name === 'AbortError'
                  ? 'capture_timeout'
                  : 'page_unavailable',
                422
              );
      }
      if (!request.isInterceptResolutionHandled()) await request.abort('blockedbyclient');
    } finally {
      pending--;
    }
  };

  page.on('request', (request) => {
    void handle(request).catch(() => undefined);
  });
  await page.setBypassServiceWorker(true);
  await page.setRequestInterception(true);
  return {
    error: () => navigationError,
    status: () => navigationStatus,
  };
}
