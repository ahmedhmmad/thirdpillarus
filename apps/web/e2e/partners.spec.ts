import { expect, test } from '@playwright/test';
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import { adminMe, caseWorkerMe, EG, mockApi } from './helpers';
import { DETAIL_NOOR, P_NOOR, P_UMMAH, partnerRoutes } from './partners-fixtures';

const manager = { ...adminMe, countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'partners', 'distributions', 'records'] }] };

test('a Case Worker sees no Partners tab and /partners names the missing permission', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe, partnerRoutes);
  await page.goto('/countries');
  await expect(page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: 'Partners' })).toHaveCount(0);
  await page.goto('/partners');
  await expect(page.getByRole('alert')).toContainText('Partners (System Admin or Country Manager) permission');
  await expect(page.getByRole('alert')).toContainText('It usually comes with: System admin, Country manager.'); // which roles bring it, then who to ask
  await expect(page.getByRole('alert')).toContainText('Ask a System Admin');
  expect(seen.filter((r) => r.path.startsWith('/api/partners'))).toHaveLength(0);
});

test('a partner manager sees the Partners tab and the first partner; list and detail are the two load calls (the snapshot loads when its section is in view)', async ({ page }) => {
  const seen = await mockApi(page, manager, partnerRoutes);
  await page.goto('/partners');
  await expect(page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: 'Partners' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Partner organisation name')).toHaveValue('Masjid Al-Noor');
  await expect(page.locator('.pt-doc').first()).toContainText('MOU');
  await page.waitForLoadState('networkidle');
  const calls = seen.filter((r) => r.path.startsWith('/api/') && !['/api/me', '/api/notifications'].includes(r.path) && !r.path.startsWith('/api/countries') && !r.path.endsWith('/snapshot'));
  expect(calls.map((c) => c.path)).toHaveLength(2);
});

test('uploading a second MOU shows it Active and the first Previous', async ({ page }) => {
  let docs = [...DETAIL_NOOR.documents.filter((d) => d.docType === 'charity_status'), { ...DETAIL_NOOR.documents[0]! }];
  docs[1] = { ...docs[1]!, state: 'active' };
  const seen = await mockApi(page, manager, {
    ...partnerRoutes,
    [`GET /api/partners/${P_NOOR.id}`]: () => ({ ...DETAIL_NOOR, documents: docs }),
    [`POST /api/partners/${P_NOOR.id}/documents/upload`]: { documentId: 'e0000000-0000-4000-8000-0000000000aa', uploadUrl: 'http://localhost:4173/__storage/put' },
    [`POST /api/partners/${P_NOOR.id}/documents`]: () => {
      docs = [{ ...docs[1]!, id: 'd0000000-0000-4000-8000-0000000000bb', documentId: 'e0000000-0000-4000-8000-0000000000aa', signedOn: '2026-12-01', state: 'active' }, { ...docs[1]!, state: 'previous' }, docs[0]!];
      return { ok: true };
    },
  });
  await page.route('**/__storage/put', (route) => route.fulfill({ status: 200, body: '' }));
  await page.goto('/partners');
  await expect(page.locator('.pt-doc')).toHaveCount(2);
  await page.getByLabel('Document type').selectOption('mou');
  await page.getByLabel('Date signed / issued').fill('2026-12-01');
  await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'mou.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.locator('.pt-doc')).toHaveCount(3);
  await expect(page.locator('.pt-doc').first().locator('.badge')).toHaveText('Active');
  await expect(page.locator('.pt-doc').nth(1).locator('.badge')).toHaveText('Previous');
  const up = seen.find((r) => r.method === 'POST' && r.path.endsWith('/documents/upload'));
  expect(up?.body).toMatchObject({ documentTypeId: '10000000-0000-4000-8000-000000000001', contentType: 'application/pdf' });
  expect(seen.find((r) => r.method === 'POST' && r.path.endsWith(`${P_NOOR.id}/documents`))?.body).toEqual({ docType: 'mou', documentId: 'e0000000-0000-4000-8000-0000000000aa', signedOn: '2026-12-01' });
});

for (const [lang, T] of [['en', en], ['ar', ar]] as const) {
  test(`a 422 partner_incomplete names the missing fields in ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
    await mockApi(page, { ...manager, locale: lang }, partnerRoutes);
    await page.route(`**/api/partners/${P_UMMAH.id}`, (route) => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 422, json: { error: 'partner_incomplete', message: 'ENGLISH', params: { fields: 'address', missing: ['address'] } } }) : route.fallback());
    await page.goto('/partners');
    await page.getByRole('tab', { name: /Ummah/ }).click();
    await page.getByRole('button', { name: T.partners.save }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toHaveText(T.errors.partner_incomplete.replace('{fields}', T.partners.fieldNames.address));
  });
}

test('a Drive link check: the hint changes and Save is blocked for another host', async ({ page }) => {
  await mockApi(page, manager, partnerRoutes);
  await page.goto('/partners');
  await page.getByLabel('Media folder (Google Drive link)').fill('https://example.com/x');
  await expect(page.getByText('This doesn’t look like a Google Drive link')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save partner' })).toBeDisabled();
});

test('View opens the file through the partner route, not the household documents route', async ({ page }) => {
  const doc = 'e0000000-0000-4000-8000-000000000001';
  const seen = await mockApi(page, manager, { ...partnerRoutes, [`GET /api/partners/${P_NOOR.id}/documents/${doc}/url`]: { url: 'http://localhost:4173/__doc', expiresInSeconds: 60 } });
  await page.route('**/__doc', (route) => route.fulfill({ status: 200, body: 'x' }));
  await page.goto('/partners');
  const popup = page.waitForEvent('popup');
  await page.locator('.pt-doc').first().getByRole('button', { name: 'View' }).click();
  await popup;
  expect(seen.some((r) => r.path === `/api/partners/${P_NOOR.id}/documents/${doc}/url`)).toBe(true);
  expect(seen.some((r) => r.path.startsWith('/api/documents/'))).toBe(false);
});

test('emptying the registration id and media link sends null to clear them', async ({ page }) => {
  const seen = await mockApi(page, manager, partnerRoutes);
  await page.goto('/partners');
  await page.getByLabel('Non-profit / charity registration ID').fill('');
  await page.getByLabel('Media folder (Google Drive link)').fill('');
  await page.getByRole('button', { name: 'Save partner' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'PATCH')?.body).toMatchObject({ registrationId: null, mediaUrl: null, name: 'Masjid Al-Noor' });
});
