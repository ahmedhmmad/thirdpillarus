import { expect, test } from '@playwright/test';

test.use({ locale: 'ar-EG' });

test('arabic user gets dir=rtl and chevrons flip', async ({ page }) => {
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await page.goto('/');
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
