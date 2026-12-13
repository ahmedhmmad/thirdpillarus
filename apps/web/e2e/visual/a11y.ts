import { expect, type Locator, type Page } from '@playwright/test';
import { contrastRatio } from '../../src/styles/contrast';

interface Sample { selector: string; fg: string; bg: string; large: boolean }

/**
 * Every visible element with its own text meets WCAG contrast against the nearest opaque background
 * (4.5:1, or 3:1 for text ≥ 24 px or ≥ 18.66 px bold). Disabled controls are exempt (WCAG 1.4.3).
 * Fails with one line per element: `selector fg bg ratio`.
 */
export async function expectContrast(page: Page, selector = 'body *'): Promise<void> {
  const samples: Sample[] = await page.evaluate((sel) => {
    type Rgba = [number, number, number, number];
    const parse = (c: string): Rgba => {
      if (c === 'transparent') return [0, 0, 0, 0];
      const m = /^rgba?\(([^)]+)\)$/.exec(c);
      // A format this helper cannot read (color(), oklch(), …) must not pass as transparent.
      if (!m) throw new Error(`expectContrast: cannot parse colour "${c}"`);
      const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
      return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
    };
    const over = (top: Rgba, under: Rgba): Rgba => {
      const a = top[3];
      return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
    };
    const hex = (c: Rgba) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    const path = (el: Element) => {
      const parts: string[] = [];
      for (let e: Element | null = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
        const cls = typeof e.className === 'string' && e.className.trim() ? `.${e.className.trim().split(/\s+/).join('.')}` : '';
        parts.unshift(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${cls}`);
      }
      return parts.join(' > ');
    };
    /** The background under an element: semi-transparent layers composited down to the first opaque one (white if none). */
    const background = (el: Element): Rgba => {
      const layers: Rgba[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
      }
      let acc: Rgba = [255, 255, 255, 1];
      for (const l of layers.reverse()) acc = over(l, acc);
      return acc;
    };
    const out: Array<{ selector: string; fg: string; bg: string; large: boolean }> = [];
    for (const el of Array.from(document.querySelectorAll(sel))) {
      const own = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
      const isField = (el instanceof HTMLInputElement && !['checkbox', 'radio', 'hidden', 'range', 'color'].includes(el.type) && el.value) || (el instanceof HTMLTextAreaElement && el.value) || el instanceof HTMLSelectElement;
      if (!own && !isField) continue;
      if (el.closest(':disabled, [aria-disabled="true"]')) continue;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (s.visibility !== 'visible' || r.width === 0 || r.height === 0 || el.closest('[hidden], [aria-hidden="true"]')) continue;
      const bg = background(el);
      const fg = over(parse(s.color), bg);
      const size = parseFloat(s.fontSize);
      const bold = Number(s.fontWeight) >= 700;
      out.push({ selector: path(el), fg: hex(fg), bg: hex(bg), large: size >= 24 || (bold && size >= 18.66) });
    }
    return out;
  }, selector);

  const failures = samples
    .map((s) => ({ ...s, ratio: contrastRatio(s.fg, s.bg) }))
    .filter((s) => s.ratio < (s.large ? 3 : 4.5))
    .map((s) => `${s.selector} ${s.fg} ${s.bg} ${s.ratio.toFixed(2)}`);
  expect(samples.length, 'contrast check found text to measure').toBeGreaterThan(0);
  expect(failures, `low contrast:\n${failures.join('\n')}`).toEqual([]);
}

/** Reaches the target with the keyboard (Shift+Tab then Tab) and checks a visible focus outline (style not none, ≥ 2 px). */
export async function expectFocusVisible(page: Page, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(target, 'keyboard focus is on the target').toBeFocused();
  const { style, width } = await target.evaluate((el) => {
    const s = getComputedStyle(el);
    return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
  });
  expect(style, 'outline-style').not.toBe('none');
  expect(width, 'outline-width').toBeGreaterThanOrEqual(2);
}
