import { expect, test, type Locator, type Page } from '@playwright/test';

export type Lang = 'en' | 'ar';
export type Vp = 'desktop' | 'mobile';

export const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 360, height: 780 } } as const;

const LANGS: readonly Lang[] = ['en', 'ar'];
const VPS: readonly Vp[] = ['desktop', 'mobile'];

/**
 * The visual specs' clock: every look runs at this instant in UTC, so screens that show or compute from today
 * (the Rates date, ages, validity, decided-today Undo) draw the same pixels on any day and any machine.
 */
export const FIXED_NOW = '2026-12-12T10:00:00Z';

/**
 * Registers one test per look (en/ar × desktop/mobile), tagged @visual, at the fixed clock (FIXED_NOW, UTC).
 * Signed out, the language comes from localStorage (set here); signed in, mock /api/me with `withLang(me, lang)`.
 */
export function forEachLook(title: string, body: (ctx: { page: Page; lang: Lang; vp: Vp }) => Promise<void>): void {
  for (const lang of LANGS) {
    for (const vp of VPS) {
      test.describe(`${title} ${lang} ${vp}`, () => {
        test.use({ viewport: VIEWPORTS[vp], locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
        test(`${title} ${lang} ${vp} @visual`, async ({ page }) => {
          // Date is fixed; timers still run, so debounces and polling behave as usual.
          await page.clock.setFixedTime(new Date(FIXED_NOW));
          await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
          await body({ page, lang, vp });
        });
      });
    }
  }
}

/** The same user, with the stored locale that the shell applies after sign-in. */
export function withLang<T extends { locale: string }>(me: T, lang: Lang): T {
  return { ...me, locale: lang };
}

/** Waits for fonts and the network, then freezes animations and hides the caret. */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.addStyleTag({
    content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }',
  });
}

/** A screenshot assertion. Baselines are Linux-only (made in the Playwright container), so other OSes skip it. */
export async function snap(page: Page, name: string, opts: { mask?: Locator[]; fullPage?: boolean } = {}): Promise<void> {
  if (process.platform !== 'linux') return;
  await settle(page);
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: opts.fullPage ?? false, ...(opts.mask ? { mask: opts.mask } : {}) });
}

/** The page never scrolls sideways. */
export async function expectNoPageOverflow(page: Page): Promise<void> {
  const { scroll, client } = await page.evaluate(() => {
    const el = document.scrollingElement ?? document.documentElement;
    return { scroll: el.scrollWidth, client: el.clientWidth };
  });
  expect(scroll, `page scrollWidth ${scroll} > clientWidth ${client}`).toBeLessThanOrEqual(client);
}

/**
 * Each match's text fits inside every ancestor that clips it (overflow hidden or clip), with 1 px tolerance.
 * Scroll containers are not counted: their content is reachable.
 * Text inputs: the value, measured in the input's font, must fit the content box.
 */
export async function expectNoClippedText(page: Page, selector: string): Promise<void> {
  const clipped = await page.evaluate((sel) => {
    const out: string[] = [];
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
    for (const el of Array.from(document.querySelectorAll(sel))) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (el instanceof HTMLInputElement) {
        if (!el.value || ['checkbox', 'radio', 'hidden', 'range', 'color', 'file'].includes(el.type)) continue;
        // An input's scrollWidth does not report overflowing text reliably: measure the value in the input's font.
        const probe = document.createElement('span');
        probe.style.font = style.font;
        probe.style.letterSpacing = style.letterSpacing;
        probe.style.whiteSpace = 'pre';
        probe.style.position = 'absolute';
        probe.style.visibility = 'hidden';
        probe.textContent = el.value;
        document.body.append(probe);
        const need = probe.getBoundingClientRect().width;
        probe.remove();
        // The content box from the border box: Chromium's clientWidth of a text input already leaves out the padding.
        const room = el.getBoundingClientRect().width
          - parseFloat(style.borderInlineStartWidth) - parseFloat(style.borderInlineEndWidth)
          - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
        if (need > room + 1) out.push(`${describe(el)} value "${el.value.slice(0, 30)}" needs ${need.toFixed(1)}px, has ${room.toFixed(1)}px`);
        continue;
      }
      if (!el.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      if (text.width === 0 && text.height === 0) continue;
      // The element itself counts as a clipping box too (e.g. a badge with overflow: hidden).
      for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
        const s = getComputedStyle(a);
        // A scroll container (auto/scroll) does not hide text: it is reachable by scrolling (e.g. .table-wrap on phones).
        const clipX = s.overflowX === 'hidden' || s.overflowX === 'clip';
        const clipY = s.overflowY === 'hidden' || s.overflowY === 'clip';
        if (!clipX && !clipY) continue;
        const box = a.getBoundingClientRect();
        const bad =
          (clipX && (text.left < box.left - 1 || text.right > box.right + 1)) ||
          (clipY && (text.top < box.top - 1 || text.bottom > box.bottom + 1));
        if (bad) {
          out.push(`${describe(el)} "${el.textContent.trim().slice(0, 30)}" clipped by ${describe(a)}`);
          break;
        }
      }
    }
    return out;
  }, selector);
  expect(clipped, `clipped text:\n${clipped.join('\n')}`).toEqual([]);
}

/**
 * The element's text has `parts` in this logical order, and they are drawn in reading order: left to right in LTR,
 * right to left in RTL (the page's direction). This catches a localized string forced into the wrong direction,
 * which keeps the text but scrambles where its words land (e.g. an Arabic date wrapped in dir="ltr").
 */
export async function expectReadsInOrder(page: Page, el: Locator, parts: string[]): Promise<void> {
  const rtl = (await page.locator('html').getAttribute('dir')) === 'rtl';
  const found = await el.evaluate((root, wanted) => {
    const nodes: Text[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text);
    const text = nodes.map((n) => n.data).join('');
    // A text offset to (node, offset in that node).
    const at = (i: number): [Text, number] => {
      let rest = i;
      for (const n of nodes) {
        if (rest <= n.data.length) return [n, rest];
        rest -= n.data.length;
      }
      const last = nodes[nodes.length - 1]!;
      return [last, last.data.length];
    };
    const out: Array<{ part: string; index: number; center: number }> = [];
    let from = 0;
    for (const part of wanted) {
      const index = text.indexOf(part, from);
      if (index < 0) {
        out.push({ part, index, center: Number.NaN });
        continue;
      }
      from = index + part.length;
      const range = document.createRange();
      range.setStart(...at(index));
      range.setEnd(...at(index + part.length));
      const box = range.getBoundingClientRect();
      out.push({ part, index, center: box.left + box.width / 2 });
    }
    return { text, out };
  }, parts);
  for (const f of found.out) expect(f.index, `"${f.part}" appears, in order, in "${found.text}"`).toBeGreaterThanOrEqual(0);
  for (let i = 1; i < found.out.length; i += 1) {
    const [a, b] = [found.out[i - 1]!, found.out[i]!];
    if (rtl) expect(a.center, `RTL: "${a.part}" is drawn right of "${b.part}" in "${found.text}"`).toBeGreaterThan(b.center);
    else expect(a.center, `LTR: "${a.part}" is drawn left of "${b.part}" in "${found.text}"`).toBeLessThan(b.center);
  }
}

/** In LTR `first` is left of `second`; in RTL it is right of it. */
export async function expectInlineOrder(page: Page, first: Locator, second: Locator): Promise<void> {
  const rtl = (await page.locator('html').getAttribute('dir')) === 'rtl';
  const a = await first.boundingBox();
  const b = await second.boundingBox();
  expect(a, 'first is laid out').not.toBeNull();
  expect(b, 'second is laid out').not.toBeNull();
  if (rtl) expect(a!.x, 'RTL: first starts right of second').toBeGreaterThan(b!.x);
  else expect(a!.x, 'LTR: first starts left of second').toBeLessThan(b!.x);
}
