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
  // Typing a price is the exception: its form opens from the title.
  await expect(page.getByLabel(T.rates.date, { exact: true })).toHaveCount(0);
  await page.getByText(T.rates.byHand, { exact: true }).click();
  // The date starts at today: the fixed clock's day, so the baseline does not change from day to day.
  await expect(page.getByLabel(T.rates.date, { exact: true })).toHaveValue(FIXED_NOW.slice(0, 10));

  // The entry form is one card with an auto-fit grid of fields.
  const form = page.locator('.rt-form form');
  await expect(form.locator('.grid').first()).toHaveCSS('grid-template-columns', /px/);

  // Amounts read left to right and align to the inline end, in Arabic too.
  const price = page.getByLabel(/^(Price per|السعر)/);
  await price.fill('3500');
  await expect(page.getByTestId('usd-per-gram')).toHaveText('80.00');
  for (const cell of [price, page.getByTestId('usd-per-gram').locator('bdi')]) {
    await expect(cell).toHaveCSS('direction', 'ltr');
    await expect(cell).toHaveCSS('text-align', 'end');
  }
  await expect(page.locator('.rt-form .rt-preview')).toBeVisible();

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rt-form *, .rt-fetch *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByLabel(T.rates.type, { exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `rates-${lang}-${vp}`);
});

forEachLook('rates as it opens, with no zakat settings', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(financeMe, lang), { 'GET /api/rates/nisab': { countries: [{ countryId: financeMe.countries[0]!.countryId, nisab: null }] } });
  await page.goto('/rates');
  await expect(page.getByTestId('nisab-now')).toContainText(T.rates.nisabNotSet);
  await expect(page.getByRole('button', { name: T.rates.confirmDay })).toBeVisible();
  await expect(page.locator('.rt-form form')).toHaveCount(0);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rt-fetch *');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `rates-opened-${lang}-${vp}`);
});

forEachLook('rates with fetched prices and an open distribution', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const day = FIXED_NOW.slice(0, 10);
  const rate = (currency: string, usdPerUnit: string, inUse: string | null, status = 'proposed') => ({ currency, usdPerUnit, inUse, status });
  await mockApi(page, withLang(financeMe, lang), {
    'POST /api/rates/fetch': { date: day, missing: [], rates: [
      rate('EGP', '0.0200000000', '0.0200000000', 'confirmed'), rate('ILS', '0.2777777778', '0.2702702703'), rate('JOD', '1.4104372355', '1.4104372355', 'confirmed'),
      rate('XAU', '130.5500000000', '129.1000000000'), rate('XAG', '1.9000000000', null),
    ] },
  });
  await page.route('**/api/rates/confirm-day', (r) => r.fulfill({ status: 422, json: { error: 'open_distributions', message: '', params: { refs: 'DST-GZ-0012, DST-WB-0003', currencies: 'ILS', handovers: '42' } } }));
  await page.goto('/rates');
  await page.getByRole('button', { name: T.rates.fetch.button }).click();
  await expect(page.locator('.rt-fetch tbody tr')).toHaveCount(5);
  await page.getByRole('button', { name: T.rates.confirmDay }).click();
  await expect(page.getByRole('checkbox')).toBeVisible();
  await expect(page.getByRole('button', { name: T.rates.confirmDay })).toBeDisabled();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rt-fetch *');
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `rates-fetched-${lang}-${vp}`);
});
