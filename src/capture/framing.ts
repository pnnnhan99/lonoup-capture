import type { Page } from 'puppeteer';
import type { Mode, Theme } from './input';
import { CaptureError } from './input';
import type { ReadmeOptions } from './schema';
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

export async function framePage(
  page: Page,
  options: {
    github: boolean;
    theme: Theme;
    mode: Mode;
    readme?: ReadmeOptions;
    clip?: { x: number; y: number; width: number; height: number };
    fullPage?: boolean;
  }
) {
  const selector = await page.evaluate(
    (github, theme, mode, candidates) => {
      if (github) {
        const root = document.documentElement;
        root.setAttribute('data-color-mode', theme);
        root.setAttribute('data-light-theme', 'light');
        root.setAttribute('data-dark-theme', 'dark');
        root.style.colorScheme = theme;
      }
      // Keep this predicate inline. Wrangler adds a Worker-only __name helper to named callbacks.
      const element =
        mode === 'readme'
          ? candidates
              .flatMap((candidate) => Array.from(document.querySelectorAll(candidate)))
              .find((node: Element) => {
                const bounds = node.getBoundingClientRect();
                const style = getComputedStyle(node);
                return (
                  bounds.width > 0 &&
                  bounds.height > 0 &&
                  style.visibility !== 'hidden' &&
                  style.display !== 'none'
                );
              })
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
        await Promise.allSettled([document.fonts.ready, ...images.map((image) => image.decode())]);
      }, selector),
      new Promise((resolve) => setTimeout(resolve, 1800)),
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
              heading.getClientRects().length && getComputedStyle(heading).visibility === 'visible'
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
