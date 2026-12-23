import { expect, test, type Page } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from './helpers';
import { distributionRoutes, HH_NOT, STAFF, LIST, manager, NEW_ID, PROG_ORPHAN, VIEW_CLOSED, VIEW_PENDING } from './distributions-fixtures';
import { LOC_A } from './partners-fixtures';

/** Fills the parts of the new form every create test needs. */
async function fillBasics(page: Page, status: 'Pending' | 'Scheduled' = 'Pending') {
  await page.getByLabel('Program (required)').selectOption(PROG_ORPHAN.id);
  await page.getByLabel('Date of distribution').fill('2026-12-20');
  await page.getByLabel('Status').selectOption({ label: status });
  await page.getByRole('button', { name: new RegExp(LOC_A.name) }).click();
  await page.getByLabel('Amount', { exact: true }).fill('٤٥٫٠٠');
}

test('the list shows counts per status, filters, and the red Missing note for a closed distribution without a sheet', async ({ page }) => {
  await mockApi(page, manager, distributionRoutes);
  await page.goto('/distributions');
  await expect(page.locator('.page-header h1')).toHaveText('Distributions');
  await expect(page.getByRole('button', { name: 'All · 5' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Live · 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Closed · 2' })).toBeVisible();
  await expect(page.locator('.dl-row')).toHaveCount(5);
  await expect(page.getByText('Missing · distribution closed without a signed sheet')).toHaveCSS('color', 'rgb(122, 36, 20)');
  await expect(page.locator('.dl-row').nth(4)).toContainText('Complete');
  await page.getByRole('button', { name: 'Closed · 2' }).click();
  await expect(page.locator('.dl-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'All · 5' }).click();
  await page.getByLabel('Search distributions').fill('orphan');
  await expect(page.locator('.dl-row')).toHaveCount(2);
  await expect(page.locator('.dl-row').first()).toContainText('0 of 88 people');
});

test('?filter=without_sheet opens the list showing only closed distributions without a signed sheet', async ({ page }) => {
  await mockApi(page, manager, distributionRoutes);
  await page.goto('/distributions?filter=without_sheet');
  const pill = page.getByRole('button', { name: new RegExp(en.distributions.list.filter.without_sheet) });
  await expect(pill).toHaveAttribute('aria-pressed', 'true');
  const rows = page.locator('.dl-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Missing · distribution closed without a signed sheet');
  await page.getByRole('button', { name: 'All · 5' }).click();
  await expect(rows).toHaveCount(5);
});

test('Attach signed sheet uploads, confirms and attaches, then shows the row as complete', async ({ page }) => {
  const id = LIST.items[3]!.id as string;
  const seen = await mockApi(page, manager, {
    ...distributionRoutes,
    [`POST /api/distributions/${id}/signed-sheets/upload`]: { documentId: 'e1000000-0000-4000-8000-000000000001', uploadUrl: 'http://localhost:4173/__storage/put' },
  });
  await page.route('**/__storage/put', (route) => route.fulfill({ status: 200, body: '' }));
  await page.goto('/distributions');
  await page.getByLabel(/Attach signed sheet · Emergency cash/).setInputFiles({ name: 'sheet.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(page.locator('.dl-row').nth(3)).toContainText('Attached by you · today');
  const posts = seen.filter((r) => r.method === 'POST').map((r) => r.path);
  expect(posts).toEqual([`/api/distributions/${id}/signed-sheets/upload`, '/api/documents/e1000000-0000-4000-8000-000000000001/confirm', `/api/distributions/${id}/signed-sheets`]);
  expect(seen.find((r) => r.path.endsWith('/signed-sheets') && r.method === 'POST')?.body).toEqual({ documentId: 'e1000000-0000-4000-8000-000000000001' });
});

test('choosing two kinds of aid shows two amount rows', async ({ page }) => {
  await mockApi(page, manager, distributionRoutes);
  await page.goto('/distributions/new');
  await expect(page.getByLabel('Amount', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Blankets' }).click();
  await expect(page.getByLabel('Amount: Cash')).toBeVisible();
  await expect(page.getByLabel('Amount: Blankets')).toBeVisible();
  await expect(page.getByText('On the day, staff will see: Cash Assistance Received · Blankets Received')).toBeVisible();
});

test('Scheduled with no families is refused with the mockup text and Create stays disabled', async ({ page }) => {
  await mockApi(page, manager, distributionRoutes);
  await page.goto('/distributions/new');
  await fillBasics(page, 'Scheduled');
  await expect(page.getByRole('alert').filter({ hasText: 'Add at least one family before setting it to Scheduled, or keep it Pending and add families later.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create distribution' })).toBeDisabled();
  await page.getByLabel('Status').selectOption({ label: 'Pending' });
  await expect(page.getByRole('button', { name: 'Create distribution' })).toBeEnabled();
});

test('Zakat only disables Add for a family that is not zakat-eligible and says why', async ({ page }) => {
  await mockApi(page, manager, distributionRoutes);
  await page.goto('/distributions/new');
  await page.getByLabel('Fund source').selectOption('zakat_only');
  await page.getByLabel('Search households to add').fill('a');
  await expect(page.getByRole('button', { name: 'Add · Aisha Farouk' })).toBeDisabled();
  await expect(page.getByText('Not zakat-eligible · choose “Zakat & Sadaqah” or “Sadaqah only” to add')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add · Mona Khalil' })).toBeEnabled();
});

test('Create sends one request with one Idempotency-Key even when double-clicked, Latin digits, then adds the family', async ({ page }) => {
  const seen = await mockApi(page, manager, {
    ...distributionRoutes,
    'POST /api/distributions': () => VIEW_PENDING,
    [`POST /api/distributions/${NEW_ID}/recipients`]: { added: 1, refused: [] },
  });
  await page.goto('/distributions/new');
  await fillBasics(page);
  await page.getByLabel('Search households to add').fill('mona');
  await page.getByRole('button', { name: 'Add · Aisha Farouk' }).click();
  await page.getByRole('button', { name: 'Create distribution' }).dblclick();
  await expect(page).toHaveURL(new RegExp(`/distributions/${NEW_ID}$`));
  const creates = seen.filter((r) => r.method === 'POST' && r.path === '/api/distributions');
  expect(creates).toHaveLength(1);
  expect(creates[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(creates[0]!.headers['x-country-id']).toBeTruthy();
  expect(creates[0]!.body).toMatchObject({
    programId: PROG_ORPHAN.id, status: 'pending', date: '2026-12-20', locationId: LOC_A.id, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household', currency: 'EGP',
    items: [{ kind: 'cash', money: { amount: '45.00', currency: 'EGP' } }],
  });
  const adds = seen.filter((r) => r.method === 'POST' && r.path.endsWith('/recipients'));
  expect(adds).toHaveLength(1);
  expect(adds[0]!.body).toEqual({ ids: [HH_NOT.id] });
});

for (const [lang, T] of [['en', en], ['ar', ar]] as const) {
  test(`a family the API refuses is named with the reason in ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
    await mockApi(page, { ...manager, locale: lang }, {
      ...distributionRoutes,
      'POST /api/distributions': () => VIEW_PENDING,
      [`POST /api/distributions/${NEW_ID}/recipients`]: { added: 0, refused: [{ id: HH_NOT.id, error: 'not_eligible_for_fund', message: 'ENGLISH LOGS', params: { names: ['Aisha Farouk'] } }] },
      [`GET /api/distributions/${NEW_ID}`]: VIEW_PENDING,
      [`GET /api/distributions/${NEW_ID}/recipients`]: { items: [], nextCursor: null },
    });
    await page.goto('/distributions/new');
    await page.getByLabel(T.distributions.form.programRequired).selectOption(PROG_ORPHAN.id);
    await page.getByLabel(T.distributions.form.date).fill('2026-12-20');
    await page.getByRole('button', { name: new RegExp(LOC_A.name) }).click();
    await page.locator('#dl-amount-cash').fill('50');
    await page.getByLabel(T.distributions.form.searchFamilies).fill('a');
    await page.getByRole('button', { name: new RegExp(`${T.distributions.form.add} · ${lang === 'ar' ? 'عائشة' : 'Aisha'}`) }).click();
    await page.getByRole('button', { name: T.distributions.form.create }).click();
    const alert = page.getByRole('alert').filter({ hasText: 'Aisha Farouk' });
    await expect(alert).toContainText(T.errors.not_eligible_for_fund.replace('{names}', 'Aisha Farouk'));
    await expect(alert).not.toContainText('ENGLISH LOGS');
    await expect(page).toHaveURL(new RegExp(`/distributions/${NEW_ID}/edit$`));
  });

  test(`a 422 not_eligible_for_fund on the request lists the names in ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
    await mockApi(page, { ...manager, locale: lang }, distributionRoutes);
    await page.route('**/api/distributions', (route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 422, json: { error: 'not_eligible_for_fund', message: 'ENGLISH LOGS', params: { names: ['Aisha Farouk', 'Hana Mansour'] } } }) : route.fallback());
    await page.goto('/distributions/new');
    await page.getByLabel(T.distributions.form.programRequired).selectOption(PROG_ORPHAN.id);
    await page.getByLabel(T.distributions.form.date).fill('2026-12-20');
    await page.getByRole('button', { name: new RegExp(LOC_A.name) }).click();
    await page.locator('#dl-amount-cash').fill('50');
    await page.getByRole('button', { name: T.distributions.form.create }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Aisha Farouk' })).toHaveText(T.errors.not_eligible_for_fund.replace('{names}', 'Aisha Farouk, Hana Mansour'));
  });
}

test('editing a closed distribution says it is closed and who can reopen it; the form is locked', async ({ page }) => {
  await mockApi(page, manager, {
    ...distributionRoutes,
    [`GET /api/distributions/${NEW_ID}`]: VIEW_CLOSED,
    [`GET /api/distributions/${NEW_ID}/recipients`]: { items: [], nextCursor: null },
  });
  await page.goto(`/distributions/${NEW_ID}/edit`);
  await expect(page.getByRole('alert')).toContainText('This distribution is closed, so it cannot be changed. Ask someone with the Approve overrides (Country Manager or System Admin) permission to reopen it.');
  await expect(page.getByLabel('Distribution title')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
});

test('Edit loads the distribution, its families and the staff list (one call each), and a 409 on save shows the API text', async ({ page }) => {
  const seen = await mockApi(page, manager, {
    ...distributionRoutes,
    [`GET /api/distributions/${NEW_ID}`]: VIEW_PENDING,
    [`GET /api/distributions/${NEW_ID}/recipients`]: { items: [{ id: 'r1', householdRef: 'TP-EG-00142', name: 'Mona Khalil', size: 4, status: 'waiting', fund: 'zakat' }], nextCursor: null },
  });
  await page.route(`**/api/distributions/${NEW_ID}`, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 409, json: { error: 'distribution_closed', message: 'ENGLISH', params: { needsPermission: 'approve_overrides' } } }) : route.fallback());
  await page.goto(`/distributions/${NEW_ID}/edit`);
  await expect(page.getByLabel('Distribution title')).toHaveValue(VIEW_PENDING.title);
  await expect(page.getByText('Mona Khalil')).toBeVisible();
  await page.waitForLoadState('networkidle');
  const calls = seen.filter((r) => r.path.startsWith('/api/') && !['/api/me', '/api/notifications'].includes(r.path) && !r.path.startsWith('/api/countries'));
  expect(calls.map((c) => c.path).sort()).toEqual([`/api/distributions/${NEW_ID}`, `/api/distributions/${NEW_ID}/recipients?limit=200`, '/api/distributions/staff']);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'closed' }).last()).toContainText('Ask someone with the Approve overrides (Country Manager or System Admin) permission');
});

test('a Case Worker without the distributions permission gets the permission page', async ({ page }) => {
  await mockApi(page, { ...manager, countries: [{ ...manager.countries[0]!, permissions: ['dashboard', 'beneficiaries'] }] }, distributionRoutes);
  await page.goto('/distributions');
  await expect(page.getByRole('alert')).toContainText('the View distributions permission');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Distributions' })).toHaveCount(0);
});

test('a holder of distributions sees Distributions in the sidebar', async ({ page }) => {
  await mockApi(page, manager, distributionRoutes);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Distributions' })).toBeVisible();
});

test('a new location is saved inline and chosen', async ({ page }) => {
  const created = { id: 'a0000000-0000-4000-8000-0000000000f1', countryId: LOC_A.countryId, name: 'Al-Salam hall', address: '5 Tahrir St', directions: null, mapUrl: 'https://maps.google.com/?q=1,2', active: true, usedBy: 0 };
  const seen = await mockApi(page, manager, { ...distributionRoutes, 'POST /api/locations': created });
  await page.goto('/distributions/new');
  await page.getByRole('button', { name: '＋ Add a new location' }).click();
  await page.getByLabel('Location name').fill(created.name);
  await page.getByLabel('Full address').fill(created.address);
  await page.getByLabel('Google Maps link').fill(created.mapUrl);
  await page.getByRole('button', { name: 'Save and use this location' }).click();
  await expect(page.locator('.dl-loc-card')).toContainText('Al-Salam hall');
  expect(seen.find((r) => r.method === 'POST' && r.path === '/api/locations')?.body).toMatchObject({ name: 'Al-Salam hall', mapUrl: created.mapUrl });
});

test('choosing Person sends unit person and says people are added from the distribution page', async ({ page }) => {
  const seen = await mockApi(page, manager, { ...distributionRoutes, 'POST /api/distributions': () => VIEW_PENDING });
  await page.goto('/distributions/new');
  await fillBasics(page);
  await page.getByLabel('Aid is given per').selectOption('person');
  await expect(page.getByText('This distribution lists people, not households. Add them from the distribution page.')).toBeVisible();
  await expect(page.getByLabel('Search households to add')).toHaveCount(0);
  await expect(page.getByText('Amount given per person (cash or value)')).toBeVisible();
  await page.getByRole('button', { name: 'Create distribution' }).click();
  await expect(page).toHaveURL(new RegExp(`/distributions/${NEW_ID}$`));
  expect(seen.find((r) => r.method === 'POST' && r.path === '/api/distributions')?.body).toMatchObject({ unit: 'person' });
});

for (const [lang, T] of [['en', en], ['ar', ar]] as const) {
  test(`held zakat needs assigned staff, in ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
    const seen = await mockApi(page, { ...manager, locale: lang }, { ...distributionRoutes, 'POST /api/distributions': () => VIEW_PENDING });
    await page.goto('/distributions/new');
    await page.getByLabel(T.distributions.form.programRequired).selectOption(PROG_ORPHAN.id);
    await page.getByLabel(T.distributions.form.date).fill('2026-12-20');
    await page.getByRole('button', { name: new RegExp(LOC_A.name) }).click();
    await page.locator('#dl-amount-cash').fill('50');
    await page.getByLabel(T.distributions.form.fund).selectOption('zakat_only');
    // the list is offered for every distribution, and nobody has to be chosen until held zakat is paid
    await expect(page.getByRole('group', { name: T.distributions.form.staff })).toContainText(T.distributions.form.staffHelpOnline);
    await expect(page.getByRole('button', { name: T.distributions.form.create })).toBeEnabled();
    await page.getByLabel(T.distributions.form.heldTrust).check();
    await expect(page.getByRole('group', { name: T.distributions.form.staff })).toContainText(T.distributions.form.staffHelpHeld);
    await expect(page.getByText(STAFF[0]!.name)).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: T.distributions.form.block.noStaff })).toBeVisible();
    await expect(page.getByRole('button', { name: T.distributions.form.create })).toBeDisabled();
    await page.getByLabel(STAFF[1]!.name).check();
    await expect(page.getByRole('button', { name: T.distributions.form.create })).toBeEnabled();
    await page.getByRole('button', { name: T.distributions.form.create }).click();
    await expect(page).toHaveURL(new RegExp(`/distributions/${NEW_ID}$`));
    expect(seen.find((r) => r.method === 'POST' && r.path === '/api/distributions')?.body).toMatchObject({ fundingSource: 'held_trust', fundRule: 'zakat_only', staffIds: [STAFF[1]!.id] });
  });
}

for (const [lang, T] of [['en', en], ['ar', ar]] as const) {
  test(`staff can be assigned to an ordinary distribution, in ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
    const seen = await mockApi(page, { ...manager, locale: lang }, { ...distributionRoutes, 'POST /api/distributions': () => VIEW_PENDING });
    await page.goto('/distributions/new');
    await page.getByLabel(T.distributions.form.programRequired).selectOption(PROG_ORPHAN.id);
    await page.getByLabel(T.distributions.form.date).fill('2026-12-20');
    await page.getByRole('button', { name: new RegExp(LOC_A.name) }).click();
    await page.locator('#dl-amount-cash').fill('50');
    await page.getByRole('group', { name: T.distributions.form.staff }).getByLabel(STAFF[0]!.name).check();
    await page.getByRole('button', { name: T.distributions.form.create }).click();
    await expect(page).toHaveURL(new RegExp(`/distributions/${NEW_ID}$`));
    expect(seen.find((r) => r.method === 'POST' && r.path === '/api/distributions')?.body).toMatchObject({ fundingSource: 'pool', staffIds: [STAFF[0]!.id] });
  });
}

test('Edit shows who is assigned, also a person who lost access, and saves the list when everyone is taken off', async ({ page }) => {
  const gone = { userId: 'f2000000-0000-4000-8000-000000000009', nameEn: 'Sami Left' };
  const seen = await mockApi(page, manager, {
    ...distributionRoutes,
    [`GET /api/distributions/${NEW_ID}`]: { ...VIEW_PENDING, staff: [{ userId: STAFF[0]!.id, nameEn: STAFF[0]!.name }, gone] },
    [`GET /api/distributions/${NEW_ID}/recipients`]: { items: [], nextCursor: null },
    [`PATCH /api/distributions/${NEW_ID}`]: () => VIEW_PENDING,
  });
  await page.goto(`/distributions/${NEW_ID}/edit`);
  const staff = page.getByRole('group', { name: en.distributions.form.staff });
  await expect(staff.getByLabel(STAFF[0]!.name)).toBeChecked();
  await expect(staff.getByLabel(gone.nameEn)).toBeChecked();
  await expect(staff.getByRole('status')).toContainText(`no longer have access to distributions in this country: ${gone.nameEn}`);
  await staff.getByLabel(gone.nameEn).uncheck();
  await staff.getByLabel(STAFF[0]!.name).uncheck();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'PATCH')?.body).toMatchObject({ staffIds: [] });
});

test('a view-only user with no distributions is told who creates them, not to use a button they do not have', async ({ page }) => {
  const viewer = { ...manager, countries: manager.countries.map((c) => ({ ...c, roles: ['system_admin'], permissions: ['distributions_view'] })) };
  await mockApi(page, viewer, { ...distributionRoutes, 'GET /api/distributions': { items: [], nextCursor: null } });
  await page.goto('/distributions');
  await expect(page.getByText(en.distributions.list.noneViewOnly)).toBeVisible();
  await expect(page.getByRole('link', { name: en.distributions.list.new })).toHaveCount(0);
});
