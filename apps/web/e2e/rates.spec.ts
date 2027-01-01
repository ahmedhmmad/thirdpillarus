import { expect, test } from '@playwright/test';
import { caseWorkerMe, EG, financeMe, mockApi } from './helpers';

test('Finance enters a 21k EGP gold price and sees USD/gram and nisab preview before saving', async ({ page }) => {
  const seen = await mockApi(page, financeMe);
  await page.goto('/rates');
  await page.getByText('Enter a price by hand', { exact: true }).click();
  await page.getByLabel('Rate type').selectOption('metal');
  await expect(page.getByTestId('nisab-now')).toHaveText('Nisab now: 8,748.00 USD (87.48 g of Gold)');
  await page.getByLabel('Price per gram (21k)').fill('3500');
  // 3500 EGP * 0.02 USD/EGP = 70 USD per gram of 21k; * 24/21 = 80 USD per gram of 24k.
  await expect(page.getByTestId('usd-per-gram')).toHaveText('80.00');
  await expect(page.getByTestId('nisab-preview')).toContainText('Nisab with this price: 6,998.40 USD');
  expect(seen.some((r) => r.method === 'POST' && r.path === '/api/rates')).toBe(false); // nothing saved yet
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/rates')?.body).toMatchObject({
    currency: 'XAU', metal: { price: '3500', priceCurrency: 'EGP', unit: 'gram', karat: 21 },
  });
  expect(seen.find((r) => r.method === 'POST' && r.path === '/api/rates')?.headers['x-country-id']).toBe(EG);
});

test('entering ٣٫٥ in a rate field saves 3.5', async ({ page }) => {
  const seen = await mockApi(page, financeMe);
  await page.goto('/rates');
  await page.getByText('Enter a price by hand', { exact: true }).click();
  await page.getByLabel('Rate type').selectOption('currency');
  await page.getByLabel('Currency', { exact: true }).selectOption('ILS');
  await page.getByLabel('USD per unit').pressSequentially('٣٫٥');
  await expect(page.getByLabel('USD per unit')).toHaveValue('3.5');
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/rates')?.body).toMatchObject({ currency: 'ILS', usdPerUnit: '3.5' });
});

test('non-finance user does not see the rates entry form', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe);
  await page.goto('/rates');
  await expect(page.getByRole('heading', { level: 1, name: 'Rates' })).toBeVisible();
  await expect(page.getByText('You do not have permission to enter rates')).toBeVisible();
  await expect(page.getByText('Enter a price by hand')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save rate' })).toHaveCount(0);
  await expect(page.getByLabel('Rate type')).toHaveCount(0);
  expect(seen.filter((r) => r.path.startsWith('/api/rates'))).toHaveLength(0);
});

test('Finance can store a gold price for one country; silver has no karat', async ({ page }) => {
  const seen = await mockApi(page, financeMe);
  await page.goto('/rates');
  await page.getByText('Enter a price by hand', { exact: true }).click();
  await page.getByLabel('Applies to').selectOption(EG);
  await page.getByLabel('Price per gram (21k)').fill('3500');
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/rates')?.body).toMatchObject({ countryId: EG, currency: 'XAU' });
  expect(seen.find((r) => r.method === 'POST' && r.path === '/api/rates')?.headers['x-country-id']).toBe(EG);

  await page.getByLabel('Metal').selectOption('XAG');
  await expect(page.getByLabel('Karat')).toHaveCount(0);
  await page.getByLabel('Price per gram', { exact: true }).fill('40');
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'POST' && r.path === '/api/rates').at(-1)?.body).toMatchObject({ currency: 'XAG', metal: { karat: 24 } });
});
