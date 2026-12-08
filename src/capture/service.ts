import type { Browser, BrowserContext, Page } from 'puppeteer';
import { EnhancedScreenshotService } from '../core/screenshot-enhanced';
import type { ScreenshotOptions } from '../types';
import { CaptureError, repositoryUrl, targetUrl, type Mode, type Theme } from './input';
import type { ReadmeOptions } from './schema';
import { controlNetwork } from './network';

export const readmeSelectors = [
  '#readme article.markdown-body',
  '[data-testid="readme"] article.markdown-body',
  'article.markdown-body.entry-content',
  '#readme .plain pre',
  '.js-snippet-clipboard-copy-unpositioned[data-hpc] > .plain > pre',
];
const MAX_HEIGHT = 10000;
const MAX_PIXELS = 16_000_000;
const README_LEFT_MARGIN = 32;
const README_RIGHT_MARGIN = 8;

export function readmeClip(
  bounds: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  pageWidth: number
) {
  const x = Math.max(0, Math.floor(bounds.left) - README_LEFT_MARGIN);
  const y = Math.max(0, Math.floor(bounds.top));
  const right = Math.ceil(bounds.right);
  const rightMargin = Math.min(README_RIGHT_MARGIN, Math.max(0, pageWidth - right));
  return {
    x,
    y,
    width: right + rightMargin - x,
    height: Math.ceil(bounds.bottom) - y,
  };
}

type AppOptions = ScreenshotOptions & {
  mode: Exclude<Mode, 'auto'>;
  github: boolean;
  theme: Theme;
  readme?: ReadmeOptions;
};
type Session = {
  context: BrowserContext;
  timer: ReturnType<typeof setTimeout>;
  controller: AbortController;
  network?: Awaited<ReturnType<typeof controlNetwork>>;
};

export class CaptureService extends EnhancedScreenshotService {
  private sessions = new WeakMap<Page, Session>();
  private busy = false;
  private idle?: Promise<unknown>;

  constructor() {
    super({
      args: [
        '--proxy-server=http://127.0.0.1:9',
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-quic',
        '--disable-background-networking',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
      defaultTimeout: 25000,
      keepAliveMillis: 30000,
    });
  }

  private browserMs = 0;

  protected override async getBrowser(options?: ScreenshotOptions) {
    const start = performance.now();
    try {
      return await super.getBrowser(options);
    } finally {
      this.browserMs = performance.now() - start;
    }
  }

  async take(
    value: unknown,
    requestedMode: Mode,
    theme: Theme,
    legacy?: ScreenshotOptions,
    readme?: ReadmeOptions
  ) {
    const input = targetUrl(value);
    const repo = repositoryUrl(input);
    const mode = requestedMode === 'auto' ? (repo ? 'readme' : 'viewport') : requestedMode;
    if ((mode === 'readme' || mode === 'overview') && !repo) {
      throw new CaptureError('repository_required', 400);
    }
    const url =
      repo && (mode === 'readme' || mode === 'overview' || requestedMode === 'auto') ? repo : input;
    if (this.busy) throw new CaptureError('capture_busy', 429);
    this.busy = true;
    const start = performance.now();
    this.browserMs = 0;
    const task = this.capture({
      ...legacy,
      url: url.href,
      width: legacy?.width ?? 1280,
      height: legacy?.height ?? 900,
      type: legacy?.type ?? 'png',
      waitUntil: 'domcontentloaded',
      javascript: false,
      darkMode: theme === 'dark',
      fullPage: mode === 'full',
      mode,
      github: url.hostname === 'github.com',
      theme,
      readme,
    } as AppOptions);
    this.idle = task;
    try {
      const result = await task;
      if (!result.success || !result.screenshot) {
        const codes: Record<string, number> = {
          readme_missing: 422,
          repository_unavailable: 422,
          blocked_target: 422,
          page_too_large: 422,
          page_unavailable: 422,
          capture_timeout: 504,
        };
        const error = result.error ?? '';
        if (Object.hasOwn(codes, error)) throw new CaptureError(error, codes[error]!);
        if (/timeout|timed out/i.test(error)) throw new CaptureError('capture_timeout', 504);
        if (/failed to launch|could not find chrome|browser was not found/i.test(error)) {
          throw new CaptureError('browser_unavailable', 503);
        }
        throw new CaptureError('page_unavailable', 422);
      }
      return {
        ...result,
        screenshot: result.screenshot,
        mode,
        url: url.href,
        theme,
        timing: { browser: this.browserMs, capture: performance.now() - start },
      };
    } finally {
      this.busy = false;
    }
  }

  async waitForIdle() {
    await this.idle;
  }

  override async close() {
    await this.waitForIdle();
    await super.close();
  }

  protected override async createPage(browser: Browser): Promise<Page> {
    const context = await browser.createBrowserContext();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      void context.close().catch(() => undefined);
    }, 35000);
    try {
      const page = await context.newPage();
      this.sessions.set(page, { context, timer, controller });
      return page;
    } catch (error) {
      clearTimeout(timer);
      await context.close().catch(() => undefined);
      throw error;
    }
  }

  protected override async beforeNavigate(page: Page) {
    const session = this.sessions.get(page)!;
    session.network = await controlNetwork(page, session.controller.signal);
  }

  protected override async navigate(page: Page, options: ScreenshotOptions) {
    try {
      await super.navigate(page, options);
    } catch (error) {
      throw this.sessions.get(page)?.network?.error() ?? error;
    }
  }

  protected override async afterNavigate(page: Page, options: AppOptions) {
    const session = this.sessions.get(page)!;
    const network = session.network!;
    if (network.error()) throw network.error();
    if (options.github && [401, 403, 404, 410].includes(network.status())) {
      throw new CaptureError('repository_unavailable', 422);
    }
    if (network.status() >= 400 || network.status() < 200) {
      throw new CaptureError('page_unavailable', 422);
    }
    if (options.github && new URL(page.url()).hostname !== 'github.com') {
      throw new CaptureError('page_unavailable', 422);
    }

    const selector = await page.evaluate(
      (github, theme, mode, candidates) => {
        if (github) {
          const root = document.documentElement;
          root.setAttribute('data-color-mode', theme);
          root.setAttribute('data-light-theme', 'light');
          root.setAttribute('data-dark-theme', 'dark');
          root.style.colorScheme = theme;
        }
        const visible = (node: Element) => {
          const bounds = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return (
            bounds.width > 0 &&
            bounds.height > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none'
          );
        };
        const element =
          mode === 'readme'
            ? candidates
                .flatMap((candidate) => Array.from(document.querySelectorAll(candidate)))
                .find(visible)
            : undefined;
        if (mode === 'readme' && !element) return null;
        if (element) element.setAttribute('data-lonoup-readme', '');
        return element ? '[data-lonoup-readme]' : '';
      },
      options.github,
      options.theme,
      options.mode,
      readmeSelectors
    );
    if (selector === null) throw new CaptureError('readme_missing', 422);

    // Keep the deadline outside the renderer. Chromium can suspend page timers
    // while JavaScript is disabled, and media decoding can wait on slow hosts.
    await Promise.all([
      page.waitForNetworkIdle({ idleTime: 150, timeout: 1800 }).catch(() => undefined),
      Promise.race([
        page.evaluate(async (selection) => {
          const scope = (selection && document.querySelector(selection)) || document.body;
          const images = Array.from(scope.querySelectorAll('img')).slice(0, 100);
          for (const image of images) image.loading = 'eager';
          await Promise.allSettled([
            document.fonts.ready,
            ...images.map((image) => image.decode()),
          ]);
        }, selector),
        Bun.sleep(1800),
      ]),
    ]);

    if (selector) {
      const bounds = await page.$eval(
        selector,
        (element, readme) => {
          const rect = element.getBoundingClientRect();
          const container = element.closest('#readme, [data-testid="readme"]');
          const start =
            readme?.header && container ? container.getBoundingClientRect().top : rect.top;
          let end = rect.bottom;
          if (readme?.section) {
            const headings = Array.from(element.querySelectorAll('h1,h2,h3,h4,h5,h6')).filter(
              (heading) =>
                heading.getClientRects().length &&
                getComputedStyle(heading).visibility === 'visible'
            );
            const first = headings[0];
            const boundary =
              first &&
              headings
                .slice(1)
                .find(
                  (heading) =>
                    (heading.textContent ?? '').trim() &&
                    (first.tagName === 'H1' || heading.tagName <= first.tagName)
                );
            end = Math.min(
              end,
              boundary?.getBoundingClientRect().top ?? Infinity,
              start + window.innerHeight
            );
          }
          return {
            left: rect.left + window.scrollX,
            right: rect.right + window.scrollX,
            top: start + window.scrollY + (readme?.top ?? 0),
            bottom: Math.min(
              document.documentElement.scrollHeight,
              end + window.scrollY + (readme?.bottom ?? 0)
            ),
            pageWidth: document.documentElement.scrollWidth,
          };
        },
        options.readme
      );
      const clip = readmeClip(bounds, bounds.pageWidth);
      clip.height = Math.min(
        clip.height,
        options.readme?.height ?? MAX_HEIGHT,
        MAX_HEIGHT,
        Math.floor(MAX_PIXELS / clip.width)
      );
      if (clip.height < 1) throw new CaptureError('invalid_readme_crop', 422);
      options.clip = clip;
    }

    if (options.clip || options.fullPage) {
      const size =
        options.clip ??
        (await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        })));
      const scale = page.viewport()?.deviceScaleFactor ?? 1;
      if (size.height * scale > MAX_HEIGHT || size.width * size.height * scale ** 2 > MAX_PIXELS) {
        throw new CaptureError('page_too_large', 422);
      }
    }
  }

  protected override async cleanupPage(page: Page) {
    const session = this.sessions.get(page);
    if (!session) return;
    clearTimeout(session.timer);
    session.controller.abort();
    await session.context.close().catch(() => undefined);
  }
}
