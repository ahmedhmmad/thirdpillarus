import { expect, test } from '@playwright/test';
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import { EG, financeMe, mockApi } from './helpers';
import { LOCATIONS } from './partners-fixtures';

const manager = { ...financeMe, name_en: 'Manager', countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'locations', 'distributions'] }] };

test('someone given only Locations gets there from the sidebar, and no link leads to a page they cannot open', async ({ page }) => {
  await mockApi(page, { ...manager, countries: [{ ...manager.countries[0]!, roles: ['finance'], permissions: ['dashboard', 'locations'] }] }, { 'GET /api/locations': LOCATIONS });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Distributions' }).click();
  await expect(page.getByRole('heading', { level: 1, name: en.locations.title })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New location' })).toBeVisible();
  await expect(page.getByRole('link', { name: en.locations.back })).toHaveCount(0);
});

test('an invalid map link shows the mockup note and disables Save; a valid one enables it', async ({ page }) => {
  await mockApi(page, manager, { 'GET /api/locations': LOCATIONS });
  await page.goto('/locations');
  await page.getByRole('button', { name: 'New location' }).click();
  await page.getByLabel('Location name').fill('Hall');
  await page.getByLabel('Full address').fill('22 King Faisal St');
  await page.getByLabel('Google Maps link').fill('https://example.com/place');
  await expect(page.getByText('This doesn’t look like a Google Maps link.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save location' })).toBeDisabled();
  await page.getByLabel('Google Maps link').fill('https://maps.app.goo.gl/abc');
  await expect(page.getByText('Looks like a valid Google Maps link.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save location' })).toBeEnabled();
});

for (const [lang, T] of [['en', en], ['ar', ar]] as const) {
  test(`a 422 map_url_invalid shows the ${lang} text from its code and params, not the English message`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
    await mockApi(page, { ...manager, locale: lang }, { 'GET /api/locations': LOCATIONS });
    await page.route('**/api/locations', (route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 422, json: { error: 'map_url_invalid', message: 'ENGLISH FOR LOGS', params: { allowedHosts: ['google.com/maps', 'maps.app.goo.gl'] } } }) : route.fallback());
    await page.goto('/locations');
    await page.getByRole('button', { name: T.locations.new }).click();
    await page.getByLabel(T.locations.name).fill('Hall');
    await page.getByLabel(T.locations.address).fill('22 King Faisal St');
    await page.getByLabel(T.locations.mapLink).fill('https://maps.app.goo.gl/abc');
    await page.getByRole('button', { name: T.locations.save }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toHaveText(T.errors.map_url_invalid.replace('{allowedHosts}', 'google.com/maps, maps.app.goo.gl'));
    await expect(alert).not.toContainText('ENGLISH FOR LOGS');
  });
}

test('the list shows how many distributions use each place; saving a new location sends the country header', async ({ page }) => {
  const seen = await mockApi(page, manager, { 'GET /api/locations': LOCATIONS });
  await page.goto('/locations');
  await expect(page.getByText('Used by 6 distributions')).toBeVisible();
  await expect(page.getByText('Used by 1 distribution', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New location' }).click();
  await page.getByLabel('Location name').fill('Hall');
  await page.getByLabel('Full address').fill('22 King Faisal St');
  await page.getByLabel('Google Maps link').fill('https://maps.app.goo.gl/abc');
  await page.getByRole('button', { name: 'Save location' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/locations')?.body).toEqual({ name: 'Hall', address: '22 King Faisal St', mapUrl: 'https://maps.app.goo.gl/abc' });
  expect(seen.find((r) => r.method === 'POST' && r.path === '/api/locations')?.headers['x-country-id']).toBe(EG);
});

test('emptying the directions of a location sends null to clear them', async ({ page }) => {
  const seen = await mockApi(page, manager, { 'GET /api/locations': LOCATIONS });
  await page.goto('/locations');
  await page.getByRole('button', { name: 'Edit' }).first().click();
  await page.getByLabel('Directions or landmark').fill('');
  await page.getByRole('button', { name: 'Save location' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'PATCH')?.body).toMatchObject({ directions: null });
});
