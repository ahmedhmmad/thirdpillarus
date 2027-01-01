import { expect, test, type Page, type Request } from '@playwright/test';
import { EG, GZ, mockApi, type Recorded } from './helpers';

const FOREIGN = '99999999-9999-4999-8999-999999999999';
const ME_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const H1 = 'a1111111-1111-4111-8111-111111111111';
const I1 = 'b1111111-1111-4111-8111-111111111111';
const B = 'f0000000-0000-4000-8000-000000000001';
const PERMS = ['dashboard', 'beneficiaries', 'records', 'approve_applications', 'intake'];
const KEY = `bms.workspace.${ME_ID}`;

const two = (id = ME_ID) => ({
  id, email: 'hq@example.org', name_ar: 'مقر', name_en: 'HQ', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: PERMS }, { countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: PERMS }],
});
const one = { ...two(), countries: [two().countries[0]!] };

const country = (r: Request) => r.headers()['x-country-id'];
const rowFor = (r: Request) => ({
  id: 'b2000000-0000-4000-8000-000000000000', refCode: country(r) === GZ ? 'TP-GZ-00001' : 'TP-EG-00001', head: { nameAr: null, nameEn: country(r) === GZ ? 'Gaza family' : 'Egypt family' },
  countryId: country(r), receivedYtdUsd: null, lastAssistanceOn: null, familyType: 'single_mother', dependents: 1, programs: [], zakat: 'needs_review', status: 'active', approvedAt: null, approvedOn: null,
});
const item = { id: I1, kind: 'application', status: 'open', household: { id: H1, refCode: null, status: 'pending_review', familyType: 'single_mother', head: { nameAr: null, nameEn: 'Fatima' } }, person: null, zakat: null, assignedTo: null, createdAt: '2026-12-01T10:00:00Z', decidedAt: null, decidedBy: null, decision: null };
const household = { id: H1, refCode: 'TP-EG-00418', status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: null, createdAt: '2026-11-01T00:00:00Z', members: [], links: [], notes: [], documents: [] };
const importView = { id: B, fileName: 'f.csv', status: 'uploaded', rowCount: 1, commitRequested: false, summary: null, progress: { total: 1, ok: 1, error: 0, duplicate: 0, skipped: 0, imported: 0 }, report: { ok: 1, errors: [], duplicates: [] }, createdAt: '2026-12-11T00:00:00Z' };

const API = {
  'GET /api/households': (r: Request) => ({ items: [rowFor(r)], nextCursor: null }),
  'GET /api/review': { items: [item], nextCursor: null },
  'POST /api/imports': importView,
  'POST /api/intake/drafts': { id: 'd0000000-0000-4000-8000-000000000001' },
};

const picker = (page: Page) => page.getByRole('combobox', { name: 'Country workspace' });
/** Every x-country-id the app sent, so a test can prove nothing outside the user's countries left the browser. */
const sentCountries = (seen: Recorded[]) => seen.map((r) => r.headers['x-country-id']).filter((c): c is string => Boolean(c));

test('a two-country user switches to Gaza: the list reloads under GZ, and the choice survives a reload', async ({ page }) => {
  const seen = await mockApi(page, two(), API);
  await page.goto('/beneficiaries');
  await expect(picker(page).locator('option')).toHaveText(['All countries', 'Egypt', 'Gaza']);
  await expect(picker(page)).toHaveValue('all'); // the HQ default for two or more countries
  await picker(page).selectOption(EG);
  await expect(page.getByRole('link', { name: 'Egypt family' })).toBeVisible();
  await expect(page.getByText('Showing Egypt only')).toBeVisible();
  // One country is the workspace: the list has no Country filter of its own.
  await expect(page.locator('#bn-country')).toHaveCount(0);

  await picker(page).selectOption(GZ);
  await expect(page.getByRole('link', { name: 'Gaza family' })).toBeVisible();
  const lists = seen.filter((r) => r.path.startsWith('/api/households?'));
  expect(lists.at(-1)!.headers['x-country-id']).toBe(GZ);

  await page.reload();
  await expect(picker(page)).toHaveValue(GZ);
  await expect(page.getByRole('link', { name: 'Gaza family' })).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe(GZ);
  expect(new Set(sentCountries(seen))).toEqual(new Set([EG, GZ]));
});

test('a different user in the same browser starts at their own default (All countries), not the first user\'s choice', async ({ page }) => {
  await mockApi(page, two(), API);
  await page.goto('/beneficiaries');
  await picker(page).selectOption(GZ);
  await expect(page.getByRole('link', { name: 'Gaza family' })).toBeVisible();

  const seen = await mockApi(page, two(OTHER_ID), API); // registered later, so it wins
  await page.reload();
  await expect(picker(page)).toHaveValue('all');
  await expect(page.getByRole('link', { name: 'Gaza family' })).toHaveCount(0);
  expect(sentCountries(seen)).not.toContain(GZ);
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe(GZ); // the first user's choice is untouched
});

test('a foreign country id in storage or in ?country= is ignored and never sent', async ({ page }) => {
  const seen = await mockApi(page, two(), API);
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [KEY, FOREIGN]);
  await page.goto(`/beneficiaries?country=${FOREIGN}`);
  await expect(picker(page)).toHaveValue('all');
  await picker(page).selectOption(EG);
  await expect(page.getByRole('link', { name: 'Egypt family' })).toBeVisible();
  await page.goto(`/review?country=${FOREIGN}`);
  await expect(picker(page)).toHaveValue('all'); // the foreign id (re-seeded on every load) falls back to the default
  await picker(page).selectOption(EG);
  await expect(page.getByTestId('review-item')).toBeVisible();
  await page.goto(`/beneficiaries/${H1}?country=${FOREIGN}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const sent = sentCountries(seen);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((c) => c === EG || c === GZ)).toBe(true);
});

test('a household link with a foreign ?country= never sends it and finds the record by the probe', async ({ page }) => {
  const seen = await mockApi(page, two(), API);
  await page.route(`**/api/households/${H1}`, (route) => (country(route.request()) === GZ ? route.fulfill({ json: household }) : route.fulfill({ status: 404, json: { error: 'household not found' } })));
  await page.goto(`/beneficiaries/${H1}?country=${FOREIGN}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('No head recorded');
  expect(sentCountries(seen)).not.toContain(FOREIGN);
  expect(sentCountries(seen).every((c) => c === EG || c === GZ)).toBe(true);
});

test('"All countries" on the review queue asks for a country and reads only the counts', async ({ page }) => {
  const seen = await mockApi(page, two(), API);
  await page.goto('/review');
  await picker(page).selectOption(EG);
  await expect(page.getByTestId('review-item')).toBeVisible();
  await picker(page).selectOption('all');
  await expect(page.getByText('Choose a country in the sidebar to see this page.')).toBeVisible();
  await page.reload();
  await expect(picker(page)).toHaveValue('all');
  await expect(page.getByText('Choose a country in the sidebar to see this page.')).toBeVisible();
  await page.waitForLoadState('networkidle');
  const reviewsAfterReload = seen.filter((r) => r.path.startsWith('/api/review?'));
  expect(reviewsAfterReload).toHaveLength(1); // only the first load, under Egypt
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe('all');
});

test('switching the workspace closes an open review decision panel', async ({ page }) => {
  await mockApi(page, two(), API);
  await page.goto('/review');
  await picker(page).selectOption(EG);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirm approval' })).toBeVisible();
  await picker(page).selectOption(GZ);
  await expect(page.getByTestId('review-item')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm approval' })).toHaveCount(0);
});

test('review, import and intake requests carry the workspace country', async ({ page }) => {
  const seen = await mockApi(page, two(), API);
  await page.goto('/review');
  await picker(page).selectOption(GZ);
  await expect.poll(() => seen.filter((r) => r.path.startsWith('/api/review')).at(-1)?.headers['x-country-id']).toBe(GZ);
  const switched = seen.length; // before this, the queue loaded once under Egypt (the default)

  await page.goto('/import');
  await expect(page.locator('#im-country')).toHaveCount(0);
  await page.getByLabel(/CSV file/).setInputFiles({ name: 'f.csv', mimeType: 'text/csv', buffer: Buffer.from('household,name_en,dob,head\nH1,Sara,2000-01-01,yes\n') });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path.startsWith('/api/imports?'))?.headers['x-country-id']).toBe(GZ);

  await page.goto('/intake');
  await expect(page.locator('#in-country')).toHaveCount(0);
  await page.getByLabel('Single mother with children').check();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/intake/drafts')?.headers['x-country-id'], { timeout: 10_000 }).toBe(GZ);
  expect(sentCountries(seen.slice(switched)).filter((c) => c !== GZ)).toEqual([]);
});

test('a one-country user sees the lock line and no select', async ({ page }) => {
  await mockApi(page, one, API);
  await page.goto('/beneficiaries');
  await expect(page.getByText('You only see Egypt records')).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Country workspace' })).toHaveCount(0);
});

test('opening a notification link with ?country=EG switches the workspace to Egypt', async ({ page }) => {
  await mockApi(page, two(), {
    ...API,
    'GET /api/notifications': { items: [{ id: 'nn1', countryId: EG, kind: 'zakat_changes', payload: { householdId: H1 }, readAt: null, createdAt: '2026-12-10T00:00:00Z' }], unread: 1 },
  });
  await page.route(`**/api/households/${H1}`, (route) => route.fulfill({ json: household }));
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [KEY, GZ]);
  await page.goto('/');
  await expect(picker(page)).toHaveValue(GZ);
  await page.getByTestId('bell').click();
  await page.getByRole('link', { name: 'Zakat status changes need a look' }).click();
  await expect(page).toHaveURL(new RegExp(`/beneficiaries/${H1}\\?country=${EG}$`));
  await expect(picker(page)).toHaveValue(EG);
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), KEY)).toBe(EG);
});

test('ruling A: Rates and Zakat settings scopes start at the workspace country for a two-country user, else global', async ({ page }) => {
  const admin = ['dashboard', 'rates', 'zakat_settings'];
  const hq = { ...two(), countries: two().countries.map((c) => ({ ...c, permissions: admin })) };
  await mockApi(page, hq, { 'GET /api/zakat/settings': { current: null, versions: [] } });
  await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [KEY, GZ]);
  await page.goto('/rates');
  await page.getByText('Enter a price by hand', { exact: true }).click();
  await expect(page.getByLabel('Applies to')).toHaveValue(GZ);
  await page.goto('/zakat-settings');
  await expect(page.getByLabel('Applies to')).toHaveValue(GZ);

  await page.addInitScript(([k]) => localStorage.setItem(k!, 'all'), [KEY]);
  await page.goto('/rates');
  await page.getByText('Enter a price by hand', { exact: true }).click();
  await expect(page.getByLabel('Applies to')).toHaveValue('global');
});
