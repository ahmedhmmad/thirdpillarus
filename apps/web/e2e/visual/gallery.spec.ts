import { expect } from '@playwright/test';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, settle, snap } from './visual';

const CONTROL_LINE = 'rgb(149, 138, 118)';

forEachLook('gallery', async ({ page, lang, vp }) => {
  await page.goto('/__ui');
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(LONG_AR_NAME);
  await settle(page);

  // The long Arabic name sits in a cell, a badge, an input and the h1.
  await expect(page.locator('.table td', { hasText: LONG_AR_NAME })).toHaveCount(2); // the name cell and the tag badge cell
  await expect(page.locator('.badge', { hasText: LONG_AR_NAME })).toHaveCount(1);
  await expect(page.locator(`input[value="${LONG_AR_NAME}"]`)).toHaveCount(1);
  await expect(page.locator('.table td .ltr', { hasText: REF }).first()).toHaveCSS('direction', 'ltr');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.badge, .table td, .pill, [role="tab"], h1, input');
  await expectContrast(page);

  await expect(page.locator('button.primary').first()).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(page.locator('.card').first()).toHaveCSS('border-radius', '12px');
  const textInput = page.locator('.field input[type="text"]').first();
  await expect(textInput).toHaveCSS('block-size', '44px');
  await expect(textInput).toHaveCSS('border-top-color', CONTROL_LINE);
  const offPill = page.locator('.pill[aria-pressed="false"]').first();
  await expect(offPill).toHaveCSS('border-top-color', CONTROL_LINE);
  await expect(page.locator('.pill[aria-pressed="true"]').first()).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(page.locator('.required').first()).toHaveCSS('color', 'rgb(122, 36, 20)');
  await expect(page.locator('.label').first()).toHaveCSS('font-weight', '600');

  if (lang === 'ar') {
    await expect(page.locator('h1')).toHaveCSS('font-weight', '700');
    await expect(page.locator('.eyebrow').first()).toHaveCSS('text-transform', 'none');
  } else {
    await expect(page.locator('h1')).toHaveCSS('font-weight', '800');
    await expect(page.locator('.eyebrow').first()).toHaveCSS('text-transform', 'uppercase');
  }

  await expectFocusVisible(page, page.locator('button.primary').first());
  await expectFocusVisible(page, offPill);
  await expectFocusVisible(page, page.locator('[role="tab"][aria-selected="true"]').first());
  await expectFocusVisible(page, page.locator('main a').first());

  // The last focus check leaves a ring on the link; the baseline shows the page at rest.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `gallery-${lang}-${vp}`, { fullPage: true });
});
