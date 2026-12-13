import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { financeMe, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, FIXED_NOW, forEachLook, snap, withLang } from './visual';

forEachLook('rates', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(financeMe, lang));
  await page.goto('/rates');
  await expect(page.locator('.page-header h1')).toHaveText(T.rates.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);
  // The date starts at today: the fixed clock's day, so the baseline does not change from day to day.
  await expect(page.getByLabel(T.rates.date, { exact: true })).toHaveValue(FIXED_NOW.slice(0, 10));

  // The entry form is one card with an auto-fit grid of fields.
  const form = page.locator('form.card');
  await expect(form.locator('.grid').first()).toHaveCSS('grid-template-columns', /px/);

  // Amounts read left to right and align to the inline end, in Arabic too.
  const price = page.getByLabel(/^(Price per|السعر)/);
  await price.fill('3500');
  await expect(page.getByTestId('usd-per-gram')).toHaveText('80.00');
  for (const cell of [price, page.getByTestId('usd-per-gram').locator('bdi')]) {
    await expect(cell).toHaveCSS('direction', 'ltr');
    await expect(cell).toHaveCSS('text-align', 'end');
  }
  await expect(page.locator('.rt-preview')).toBeVisible();

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, 'form.card *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByLabel(T.rates.type, { exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `rates-${lang}-${vp}`);
});
