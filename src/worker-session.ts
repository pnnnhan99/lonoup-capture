import type { Browser } from '@cloudflare/puppeteer';
import puppeteer, { type BrowserWorker } from '@cloudflare/puppeteer';
import type { BrowserRun } from '@cloudflare/workers-types';
import { CaptureError, publicAddress, targetUrl } from './capture/input';
import { framePage } from './capture/framing';
import type { normalize } from './worker';

async function publicHost(host: string) {
  if (publicAddress(host.replace(/^\[|\]$/g, ''))) return true;
  if (
    !/^[a-z0-9.-]+$/.test(host) ||
    /(^|\.)(internal|local|localhost|home|lan|arpa|invalid|test|onion)$/.test(host)
  ) {
    return false;
  }
  const records = await Promise.all(
    ['A', 'AAAA'].map(async (type) => {
      const response = await fetch(
        'https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=' + type,
        {
          headers: { accept: 'application/dns-json' },
          // workerd supports manual or follow. Reject redirects via response.ok below.
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
        }
      );
      if (!response.ok) throw new CaptureError('blocked_target', 422);
      const data = (await response.json()) as {
        Status: number;
        Answer?: { type: number; data: string }[];
      };
      if (data.Status !== 0) throw new CaptureError('blocked_target', 422);
      return (data.Answer ?? []).filter((r) => r.type === 1 || r.type === 28);
    })
  );
  const answers = records.flat();
  return answers.length > 0 && answers.every((r) => publicAddress(r.data));
}

type Captured = Awaited<ReturnType<typeof capturePage>>;
type Finish = (browser: Browser, original: Captured) => Promise<Captured>;
export async function renderSession(
  binding: BrowserRun,
  o: ReturnType<typeof normalize>,
  signal: AbortSignal,
  finish?: Finish
) {
  let stage = 'dns';
  try {
    return await runSession(
      binding,
      o,
      signal,
      (next) => {
        stage = next;
      },
      finish
    );
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    const code = /429|quota|rate limit|browser time/i.test(String(error))
      ? 'cloud_quota'
      : /timeout/i.test(String(error))
        ? 'capture_timeout'
        : `browser_${stage}_failed`;
    console.warn({ event: 'capture_failed', stage, code });
    throw new CaptureError(code, code === 'cloud_quota' ? 429 : 502);
  }
}

async function runSession(
  binding: BrowserRun,
  o: ReturnType<typeof normalize>,
  signal: AbortSignal,
  onStage: (stage: string) => void,
  finish?: Finish
) {
  const hosts = new Map<string, Promise<boolean>>();
  function allowed(url: string) {
    const host = targetUrl(url).hostname;
    if (host === 'screenshot-worker.pnnn240299.workers.dev') return false;
    if (!hosts.has(host) && hosts.size < 16) hosts.set(host, publicHost(host));
    return hosts.get(host) ?? false;
  }
  if (!(await allowed(o.url))) throw new CaptureError('blocked_target', 422);
  onStage('limits');
  const limits = await puppeteer.limits(binding as unknown as BrowserWorker);
  if (
    limits.allowedBrowserAcquisitions < 1 ||
    limits.activeSessions.length >= limits.maxConcurrentSessions
  ) {
    throw Object.assign(new CaptureError('cloud_wait', 429), {
      retry: Math.max(21, Math.ceil(limits.timeUntilNextAllowedBrowserAcquisition / 1000)),
    });
  }
  signal.throwIfAborted();
  // Pin the session policy at acquisition, before any untrusted page loads.
  const hostname = new URL(o.url).hostname;
  const site = hostname;
  const guardrails = o.github
    ? {
        allowedDomains: [
          'github.com',
          'github.githubassets.com',
          '*.githubassets.com',
          '*.githubusercontent.com',
          'shields.io',
          '*.shields.io',
        ],
        allowedDomainSets: ['common-cdns'],
      }
    : {
        allowedDomains: publicAddress(site.replace(/^\[|\]$/g, ''))
          ? [site]
          : [site, '*.' + site, ...(site.startsWith('www.') ? [site.slice(4)] : [])],
        allowedDomainSets: ['common-cdns'],
      };
  onStage('launch');
  const browser = await puppeteer.launch(binding as unknown as BrowserWorker, { guardrails });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= browser.close().catch(() => undefined));
  const timer = setTimeout(close, 35000);
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    onStage('setup');
    const page = await browser.newPage();
    await page.setBypassServiceWorker(true);
    await page.setJavaScriptEnabled(false);
    await page.setViewport(o.viewport);
    if (o.userAgent) await page.setUserAgent(o.userAgent);
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: o.theme }]);
    await page.setRequestInterception(true);
    let count = 0,
      blocked = false;
    page.on('request', async (req) => {
      const main = req.isNavigationRequest() && req.frame() === page.mainFrame();
      const resource = req.resourceType();
      try {
        if (req.url().startsWith('data:') && ['font', 'image'].includes(resource)) {
          await req.continue();
          return;
        }
        if (
          ++count <= 120 &&
          req.method() === 'GET' &&
          req.redirectChain().length < 8 &&
          (main || ['stylesheet', 'font', 'image'].includes(resource)) &&
          (!o.github || !main || targetUrl(req.url()).hostname === 'github.com') &&
          (await allowed(req.url()))
        ) {
          const headers = req.headers();
          delete headers.cookie;
          delete headers.authorization;
          delete headers.referer;
          await req.continue({ headers });
          return;
        }
      } catch {
        /* Reject failed lookups and malformed redirects. */
      }
      if (main) blocked = true;
      await req.abort().catch(() => undefined);
    });
    onStage('navigation');
    const original = await capturePage(page, o, () => blocked, onStage);
    if (!finish) return original;
    onStage('composition');
    await page.close();
    signal.throwIfAborted();
    return await finish(browser, original);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', close);
    await close();
  }
}
export async function capturePage(
  page: import('@cloudflare/puppeteer').Page,
  o: ReturnType<typeof normalize>,
  blocked: () => boolean,
  onStage?: (stage: 'framing' | 'screenshot') => void
) {
  const response = await page
    .goto(o.url, { timeout: o.timeout, waitUntil: o.waitUntil })
    .catch((e) => {
      if (blocked()) throw new CaptureError('blocked_target', 422);
      throw e;
    });
  if (!response?.ok()) {
    throw new CaptureError(o.github ? 'repository_unavailable' : 'page_unavailable', 422);
  }
  if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers()['content-type'] ?? '')) {
    throw new CaptureError('page_unavailable', 422);
  }
  onStage?.('framing');
  if (o.selector) {
    const box = await page.evaluate((sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r
        ? { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }
        : null;
    }, o.selector);
    if (!box || box.width < 1 || box.height < 1) throw new CaptureError('invalid_fields', 422);
    o.clip = box;
  }
  await framePage(page as unknown as Parameters<typeof framePage>[0], o);
  if (o.fullPage) {
    o.clip = await page.evaluate(() => ({
      x: 0,
      y: 0,
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
    }));
  }
  const { width, height } = o.clip ?? o.viewport;
  const scale = o.viewport.deviceScaleFactor ?? 1;
  if (height * scale > 10000 || width * height * scale ** 2 > 16000000) {
    throw new CaptureError('page_too_large', 422);
  }
  const title = (await page.title()).slice(0, 200);
  onStage?.('screenshot');
  const bytes = await page.screenshot({
    type: o.type,
    ...(o.type === 'png' ? {} : { quality: o.quality }),
    clip: o.clip,
    captureBeyondViewport: true,
  });
  if (bytes.length > 24 * 1024 * 1024) throw new CaptureError('page_too_large', 422);
  return { bytes, title, width: Math.round(width * scale), height: Math.round(height * scale) };
}
