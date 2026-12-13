import { expect, test } from '@playwright/test';
import { financeMe, mockApi } from './helpers';

test.use({ locale: 'ar-EG' });

test('arabic user gets dir=rtl and chevrons flip', async ({ page }) => {
  await mockApi(page, { ...financeMe, locale: 'ar', countries: [{ ...financeMe.countries[0]!, permissions: [...financeMe.countries[0]!.permissions, 'beneficiaries', 'records'] }] }); // signed in, stored locale ar
  // The sidebar has no chevrons (Sidebar.dc.html); the household page's back link carries one.
  await page.goto('/beneficiaries/not-a-household');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('dir', 'rtl');
  await expect(html).toHaveAttribute('lang', 'ar');
  const chevron = page.locator('.chevron').first();
  const rtl = await chevron.evaluate((e) => getComputedStyle(e).transform);
  expect(rtl).toBe('matrix(-1, 0, 0, 1, 0, 0)');

  await page.getByTestId('lang-toggle').click();
  await expect(html).toHaveAttribute('dir', 'ltr');
  const ltr = await page.locator('.chevron').first().evaluate((e) => getComputedStyle(e).transform);
  expect(ltr).toBe('none');
});

test('signed-in user locale from /api/me wins over the browser/localStorage fallback', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bms.lang', 'ar'));
  await mockApi(page, { ...financeMe, locale: 'en' });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
