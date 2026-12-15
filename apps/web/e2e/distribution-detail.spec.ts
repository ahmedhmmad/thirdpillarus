import { expect, test } from '@playwright/test';
import { mockApi } from './helpers';
import { DET_ID, DET_SHEET, detailRoutes, DET_RECIPIENTS, manager, R3 } from './distributions-fixtures';

const caseWorker = { ...manager, countries: [{ ...manager.countries[0]!, roles: ['case_worker'], permissions: ['dashboard', 'distributions'] }] };
const fresh = () => ({ closed: false, recipients: DET_RECIPIENTS.items.map((r) => ({ ...r })) as Record<string, unknown>[], sheets: [] as unknown[] });
const url = `/distributions/${DET_ID}`;
const row = (page: import('@playwright/test').Page, name: string) => page.getByRole('listitem').filter({ hasText: name });

test('the hero shows the four tiles and the funding table', async ({ page }) => {
  await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  await expect(page.locator('h1')).toHaveText('Winter food parcels – Nasr City');
  await expect(page.locator('.dd-kpi').nth(0)).toContainText('1 / 4');
  await expect(page.locator('.dd-kpi').nth(1)).toContainText('Food Parcels');
  await expect(page.locator('.dd-kpi').nth(2)).toContainText('45.00');
  await expect(page.locator('.dd-kpi').nth(3)).toContainText('1 not on list');
  await expect(page.getByRole('columnheader', { name: 'Funder' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /^Budget/ })).toBeVisible();
  await expect(page.getByText('Third Pillar Charity')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open scan screen' })).toHaveAttribute('href', `/distributions/${DET_ID}/scan`);
});

test('marking Received posts one collection with identityChecked and updates the counters', async ({ page }) => {
  const state = fresh();
  const seen = await mockApi(page, manager, {
    ...detailRoutes(state),
    [`POST /api/distributions/${DET_ID}/collections`]: (req: import('@playwright/test').Request) => {
      const b = req.postDataJSON() as { recipientId: string };
      state.recipients = state.recipients.map((r) => (r.id === b.recipientId ? { ...r, status: 'collected', collection: { receivedAt: '2026-12-12T09:50:00.000Z', late: false, collectedByName: 'Aisha Farouk' } } : r));
      return { collection: {}, events: [], replay: false };
    },
  });
  await page.goto(url);
  const r2 = row(page, 'Aisha Farouk');
  await r2.getByRole('button', { name: 'Food Parcel Received' }).click();
  await expect(page.locator('.dd-kpi').nth(0)).toContainText('2 / 4');
  const posts = seen.filter((r) => r.method === 'POST' && r.path.endsWith('/collections'));
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({ recipientId: state.recipients[1]!.id, method: 'manual', mode: 'online', identityChecked: true, collectedByPersonId: 'a3000000-0000-4000-8000-000000000002' });
  expect((posts[0]!.body as { id: string }).id).toMatch(/^[0-9a-f-]{36}$/);
  await expect(r2).toContainText('Received');
});

test('collected by another adult posts that person', async ({ page }) => {
  const seen = await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  const r1 = row(page, 'Mona Khalil');
  await r1.getByLabel('Collected by').selectOption({ label: 'Khaled Nasser (spouse)' });
  await expect(r1).toContainText('Collecting on behalf of Mona Khalil');
  await r1.getByRole('button', { name: 'Food Parcel Received' }).click();
  await expect.poll(() => seen.filter((r) => r.path.endsWith('/collections') && r.method === 'POST').length).toBe(1);
  expect(seen.find((r) => r.path.endsWith('/collections'))!.body).toMatchObject({ collectedByPersonId: 'a3000000-0000-4000-8000-000000000009' });
});

test('a 409 already_collected shows the time, the station and the staff name', async ({ page }) => {
  await mockApi(page, manager, detailRoutes(fresh()));
  await page.route(`**/api/distributions/${DET_ID}/collections`, (route) => route.fulfill({
    status: 409, json: { error: 'already_collected', message: 'x', params: { at: '2026-12-12T09:42:00.000Z', stationName: 'Main table', staffName: 'Amina R.' } },
  }));
  await page.goto(url);
  await row(page, 'Aisha Farouk').getByRole('button', { name: 'Food Parcel Received' }).click();
  const alert = row(page, 'Aisha Farouk').getByRole('alert');
  await expect(alert).toContainText('Main table');
  await expect(alert).toContainText('Amina R.');
  await expect(alert).toContainText(/Dec 12, 2026/);
  await expect(alert).toContainText(/\b(09|11):42\b/);
});

test('Aid Denied cannot be confirmed without a reason, then posts it', async ({ page }) => {
  const seen = await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  const r2 = row(page, 'Aisha Farouk');
  await r2.getByRole('button', { name: 'Aid Denied' }).click();
  const confirm = r2.getByRole('button', { name: 'Confirm denial' });
  await expect(confirm).toBeDisabled();
  await r2.getByLabel('Reason for denial (required)').selectOption('outside_area');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect.poll(() => seen.filter((r) => r.path.endsWith('/marks') && r.method === 'POST').length).toBe(1);
  expect(seen.find((r) => r.path.endsWith('/marks'))!.body).toEqual({ recipientId: 'd6000000-0000-4000-8000-000000000002', status: 'denied', reason: 'outside_area' });
});

test('Undo of Denied is immediate; Undo of Received is a reversal request on the record', async ({ page }) => {
  const seen = await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  await row(page, 'Dalia Nasser').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'DELETE').length).toBe(1);
  expect(seen.find((r) => r.method === 'DELETE')!.path).toBe(`/api/distributions/${DET_ID}/marks/${'d6000000-0000-4000-8000-000000000004'}`);
  const link = row(page, 'Hala Saleh').getByRole('link', { name: 'Request reversal' });
  await expect(link).toHaveAttribute('href', `/beneficiaries/${R3.householdId}`);
  await expect(row(page, 'Hala Saleh').getByRole('button', { name: 'Undo' })).toHaveCount(0);
});

test('closing without a signed sheet asks first, then shows the red alert', async ({ page }) => {
  const state = fresh();
  const seen = await mockApi(page, manager, { ...detailRoutes(state), [`POST /api/distributions/${DET_ID}/close`]: () => { state.closed = true; return {}; } });
  await page.goto(url);
  await expect(page.getByText('Signed sheet not attached yet. You can still close the distribution.')).toBeVisible();
  await page.getByRole('button', { name: 'Close distribution' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('No signed sheet is attached');
  expect(seen.filter((r) => r.path.endsWith('/close'))).toHaveLength(0);
  await page.getByRole('button', { name: 'Close without a sheet' }).click();
  const alert = page.locator('.dd-alert');
  await expect(alert).toContainText('closed without a signed distribution list');
  await expect(alert).toHaveCSS('color', 'rgb(122, 36, 20)');
  await expect(page.getByRole('button', { name: 'Closed' })).toBeDisabled();
  expect(seen.filter((r) => r.path.endsWith('/close'))).toHaveLength(1);
});

test('closing with a sheet attached closes at once', async ({ page }) => {
  const state = { ...fresh(), sheets: [DET_SHEET] };
  const seen = await mockApi(page, manager, { ...detailRoutes(state), [`POST /api/distributions/${DET_ID}/close`]: () => { state.closed = true; return {}; } });
  await page.goto(url);
  await expect(page.getByText('Signed sheet attached.')).toBeVisible();
  await page.getByRole('button', { name: 'Close distribution' }).click();
  await expect(page.getByRole('button', { name: 'Closed' })).toBeDisabled();
  expect(seen.filter((r) => r.path.endsWith('/close'))).toHaveLength(1);
  await expect(page.locator('.dd-alert')).toHaveCount(0);
});

test('a close refused for waiting exchange rates says how many and who is needed', async ({ page }) => {
  await mockApi(page, manager, detailRoutes({ ...fresh(), sheets: [DET_SHEET] }));
  await page.route(`**/api/distributions/${DET_ID}/close`, (route) => route.fulfill({ status: 409, json: { error: 'pending_rate_events', message: 'x', params: { count: 3 } } }));
  await page.goto(url);
  await page.getByRole('button', { name: 'Close distribution' }).click();
  await expect(page.getByText('3 collections are waiting for an exchange rate, so the distribution cannot close. Ask Finance to enter the rate, then close again.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close distribution' })).toBeDisabled();
});

test('Reopen is offered to a Country Manager, with a reason and an optional new date', async ({ page }) => {
  const closed = { ...fresh(), closed: true, sheets: [DET_SHEET] };
  const seen = await mockApi(page, manager, detailRoutes(closed));
  await page.goto(url);
  await page.getByRole('button', { name: 'Reopen' }).click();
  await page.getByLabel(/Reason for reopening/).fill('A family was missed on the day');
  await page.getByLabel(/New last collection date/).fill('2026-12-30');
  await page.getByRole('button', { name: 'Reopen distribution' }).click();
  await expect.poll(() => seen.filter((r) => r.path.endsWith('/reopen')).length).toBe(1);
  expect(seen.find((r) => r.path.endsWith('/reopen'))!.body).toEqual({ reason: 'A family was missed on the day', lateUntil: '2026-12-30' });
});

test('Reopen is hidden from a Case Worker', async ({ page }) => {
  await mockApi(page, caseWorker, detailRoutes({ ...fresh(), closed: true, sheets: [DET_SHEET] }));
  await page.goto(url);
  await expect(page.getByRole('button', { name: 'Closed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen' })).toHaveCount(0);
});

test('a per-person distribution shows the guardian note and neutral wording', async ({ page }) => {
  const state = fresh();
  await mockApi(page, manager, { ...detailRoutes({ ...state, view: { unit: 'person', recipientsTotal: 4 } }) });
  await page.goto(url);
  await expect(page.locator('.dd-kpi').nth(1)).toContainText('Per person');
  await expect(page.getByText(/The guardian collects and signs for each person as their agent/).first()).toBeVisible();
  const text = await page.locator('.dd-recipients').innerText();
  expect(text).not.toMatch(/\b(her|his|mother|orphan)\b/i);
  await expect(row(page, 'Aisha Farouk')).toContainText('Sadaqah');
});

test('the tabs filter the recipients and search narrows them', async ({ page }) => {
  await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  await expect(page.getByRole('button', { name: 'Received · 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Still to collect · 2' }).click();
  await expect(page.locator('.dd-recipient-list').getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'All · 4' }).click();
  await page.getByLabel('Search recipients').fill('tp-eg-00143');
  await expect(page.locator('.dd-recipient-list').getByRole('listitem')).toHaveCount(1);
});

test('Add a partner from this program lists only linked partners not yet funding, and saves the set', async ({ page }) => {
  const seen = await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  const add = page.getByLabel('Add partner');
  await expect(add.locator('option')).toHaveCount(2);
  await add.selectOption({ label: 'Ummah Community Center' });
  await page.getByRole('button', { name: 'Save funding' }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT').length).toBe(1);
  expect(seen.find((r) => r.method === 'PUT')!.body).toEqual({ rows: [
    { partnerId: 'b0000000-0000-4000-8000-000000000001', budget: { amount: '100.00', currency: 'EGP' }, fund: 'sadaqah' },
    { partnerId: 'b0000000-0000-4000-8000-000000000009', budget: { amount: '0', currency: 'EGP' }, fund: 'sadaqah' },
  ] });
});
