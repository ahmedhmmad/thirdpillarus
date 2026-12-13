import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectInlineOrder, expectNoPageOverflow, forEachLook, snap } from './visual';

const NAVY = 'rgb(2, 21, 90)';

forEachLook('login', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, null);
  await page.goto('/login');

  const brand = page.locator('.login-brand');
  const form = page.locator('.login-form');
  await expect(form.getByRole('heading', { level: 1 })).toHaveText(T.auth.title);

  // The brand pane is decorative: aria-hidden, the logo has an empty alt, and it is the first pane in inline order.
  await expect(brand).toHaveAttribute('aria-hidden', 'true');
  await expect(brand.locator('img')).toHaveAttribute('src', '/brand/logo-600.webp');
  await expect(brand.locator('img')).toHaveAttribute('alt', '');
  await expect(brand).toHaveCSS('background-color', NAVY);
  if (vp === 'desktop') await expectInlineOrder(page, brand, form);
  else {
    const b = (await brand.boundingBox())!;
    const f = (await form.boundingBox())!;
    expect(b.y + b.height, 'the brand pane wraps above the form').toBeLessThanOrEqual(f.y + 1);
  }

  // Heading and column.
  if (lang === 'en') await expect(form.locator('h1')).toHaveCSS('font-size', '34px');
  await expect(form.locator('.eyebrow')).toHaveText(T.auth.eyebrow);
  await expect(form.locator('h1')).toHaveCSS('color', NAVY);

  // One button, no fields.
  await expect(page.locator('button')).toHaveCount(1);
  await expect(page.locator('input, select, textarea')).toHaveCount(0);
  const button = page.getByRole('button', { name: T.auth.signIn, exact: true });
  await expect(button).toHaveCSS('background-color', NAVY);
  expect((await button.boundingBox())!.height).toBe(52);

  // The form is visible without scrolling sideways.
  await expectNoPageOverflow(page);
  const box = (await form.boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vw + 0.5);
  const col = (await button.boundingBox())!;
  expect(col.x).toBeGreaterThanOrEqual(0);
  expect(col.x + col.width).toBeLessThanOrEqual(vw + 0.5);

  await expectContrast(page, '.login-form, .login-form *');
  await expectFocusVisible(page, button);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `login-${lang}-${vp}`);
});
