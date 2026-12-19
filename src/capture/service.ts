import { framePage } from './framing';
export { readmeClip, readmeSelectors } from './framing';
import type { Browser, BrowserContext, Page } from 'puppeteer';
import { EnhancedScreenshotService } from '../core/screenshot-enhanced';
import type { ScreenshotOptions } from '../types';
import { CaptureError, repositoryUrl, targetUrl, type Mode, type Theme } from './input';
import type { ReadmeOptions } from './schema';
import { controlNetwork } from './network';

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

    await framePage(page, options);
  }
  protected override async cleanupPage(page: Page) {
    const session = this.sessions.get(page);
    if (!session) return;
    clearTimeout(session.timer);
    session.controller.abort();
    await session.context.close().catch(() => undefined);
  }
}
