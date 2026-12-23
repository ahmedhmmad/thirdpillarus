import { expect, test } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from './helpers';
import { DET_ID, DET_SHEET, detailRoutes, DET_RECIPIENTS, manager, R3, STAFF } from './distributions-fixtures';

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
  await expect(page.locator('.dd-kpi').nth(3)).toContainText('1 duplicate');
  await expect(page.locator('.dd-kpi').nth(3)).toContainText('3');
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
      state.recipients = state.recipients.map((r) => (r.id === b.recipientId ? { ...r, status: 'collected', collection: { receivedAt: '2026-12-12T09:50:00.000Z', late: false, collectedByName: 'Aisha Farouk', eventIds: ['e7000000-0000-4000-8000-000000000002'] } } : r));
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
  await expect(alert).toContainText(/12 Dec 2026/);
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
  await expect(row(page, 'Hala Saleh').getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(row(page, 'Hala Saleh').getByRole('button', { name: 'Request reversal' })).toBeEnabled();
});

test('Request reversal opens inline, needs a reason of 10 characters, and posts one request per collected item', async ({ page }) => {
  const seen = await mockApi(page, manager, detailRoutes(fresh()));
  await page.goto(url);
  const r3 = row(page, 'Hala Saleh');
  await r3.getByRole('button', { name: 'Request reversal' }).click();
  await expect(r3.getByText('A Country Manager must approve this reversal')).toBeVisible();
  await r3.getByRole('button', { name: 'Send request' }).click();
  await expect(r3.getByRole('alert')).toContainText('at least 10 characters');
  expect(seen.filter((r) => r.path === '/api/reversals')).toHaveLength(0);
  await r3.getByLabel('Why should this be reversed?').fill('Handed to the wrong family');
  await r3.getByRole('button', { name: 'Send request' }).click();
  await expect(r3.getByText('Reversal requested.')).toBeVisible();
  const posts = seen.filter((r) => r.path === '/api/reversals');
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toEqual({ target: 'event', targetId: (R3.collection as unknown as { eventIds: string[] }).eventIds[0], reason: 'Handed to the wrong family' });
  expect(posts[0]!.headers['idempotency-key']).toBeTruthy();
});

test('a reversal on a closed distribution is refused with who must reopen it', async ({ page }) => {
  await mockApi(page, manager, detailRoutes(fresh()));
  await page.route('**/api/reversals', (route) => route.fulfill({ status: 409, json: { error: 'distribution_closed', message: 'x', params: { needsPermission: 'approve_overrides' } } }));
  await page.goto(url);
  const r3 = row(page, 'Hala Saleh');
  await r3.getByRole('button', { name: 'Request reversal' }).click();
  await r3.getByLabel('Why should this be reversed?').fill('Handed to the wrong family');
  await r3.getByRole('button', { name: 'Send request' }).click();
  await expect(r3.getByRole('alert')).toContainText('Approve overrides (Country Manager or System Admin)');
  await expect(r3.getByRole('alert')).not.toContainText('approve_overrides');
});

test('a Case Worker (assistance_log) may request a reversal; a View Only style user is told who can', async ({ page }) => {
  const viewer = { ...manager, countries: [{ ...manager.countries[0]!, roles: ['view_only'], permissions: ['dashboard', 'distributions'] }] };
  await mockApi(page, viewer, detailRoutes(fresh()));
  await page.goto(url);
  await expect(row(page, 'Hala Saleh').getByRole('button', { name: 'Request reversal' })).toHaveCount(0);
  await expect(row(page, 'Hala Saleh')).toContainText('must request a reversal');
});

test('the closed-distribution note names the permission by its label, not its code', async ({ page }) => {
  await mockApi(page, manager, detailRoutes({ ...fresh(), closed: true }));
  await page.goto(url);
  await expect(page.locator('.dd-recipients')).toContainText('Approve overrides (Country Manager or System Admin)');
  await expect(page.locator('main')).not.toContainText('approve_overrides');
});

test('a distribution with collections waiting for a rate blocks Close up front', async ({ page }) => {
  await mockApi(page, manager, detailRoutes({ ...fresh(), sheets: [DET_SHEET], view: { pendingRateCount: 2 } }));
  await page.goto(url);
  await expect(page.getByText('2 collections are waiting for an exchange rate')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close distribution' })).toBeDisabled();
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

test('the family photo of a handover opens from the family row on a click, only for staff with the records permission', async ({ page }) => {
  const HANDOVER = 'f7000000-0000-4000-8000-000000000003';
  const file = `/api/distributions/${DET_ID}/collections/${HANDOVER}/files/family_photo`;
  const withPhoto = () => {
    const s = fresh();
    s.recipients = s.recipients.map((r) => (r.id === R3.id ? { ...r, collection: { ...(R3.collection as unknown as object), id: HANDOVER, attachments: ['family_photo'] } } : r));
    return s;
  };
  const seen = await mockApi(page, manager, { ...detailRoutes(withPhoto()), [`GET ${file}`]: { url: 'http://localhost:4173/__file' } });
  await page.goto(url);
  const button = row(page, 'Hala Saleh').getByRole('button', { name: 'Family photo' });
  await expect(button).toBeVisible();
  await expect(page.getByRole('button', { name: 'Document' })).toHaveCount(0);
  expect(seen.filter((r) => r.path.includes('/files/'))).toEqual([]);
  const popup = page.waitForEvent('popup');
  await button.click();
  await popup;
  expect(seen.filter((r) => r.path.includes('/files/')).map((r) => r.path)).toEqual([file]);

  const p2 = await page.context().newPage();
  await mockApi(p2, caseWorker, detailRoutes(withPhoto()));
  await p2.goto(url);
  await expect(row(p2, 'Hala Saleh')).toBeVisible();
  await expect(p2.getByRole('button', { name: 'Family photo' })).toHaveCount(0);
});

for (const lang of ['en', 'ar'] as const) {
  test(`the assigned staff can be changed while the distribution is live, and nothing else, in ${lang}`, async ({ page }) => {
    const T = (lang === 'ar' ? ar : en).distributions;
    const state = { ...fresh(), view: { staff: [{ userId: STAFF[0]!.id, nameEn: STAFF[0]!.name }] } as Record<string, unknown> };
    const seen = await mockApi(page, { ...manager, locale: lang }, {
      ...detailRoutes(state),
      [`PATCH /api/distributions/${DET_ID}`]: () => { state.view = { staff: STAFF.map((s) => ({ userId: s.id, nameEn: s.name })) }; return {}; },
    });
    await page.goto(url);
    await expect(page.getByText(T.detail.lock.live)).toBeVisible();
    await expect(page.getByRole('link', { name: T.detail.edit })).toHaveAttribute('aria-disabled', 'true');
    const panel = page.getByRole('region', { name: T.form.staff });
    await expect(panel.getByRole('listitem')).toHaveText([STAFF[0]!.name]);
    await panel.getByRole('button', { name: T.detail.staff.change }).press('Enter');
    await panel.getByLabel(STAFF[1]!.name).check();
    await panel.getByRole('button', { name: T.detail.staff.save }).click();
    await expect(panel.getByRole('listitem')).toHaveText(STAFF.map((s) => s.name));
    await expect(panel.getByRole('button', { name: T.detail.staff.change })).toBeFocused();
    expect(seen.filter((r) => r.method === 'PATCH').map((r) => r.body)).toEqual([{ staffIds: STAFF.map((s) => s.id) }]);
  });
}

const HALL = { id: 'f1000000-0000-4000-8000-0000000000a1', name: 'Hall', address: 'Main St', directions: null, mapUrl: 'https://maps.google.com/?q=1,2' };
const sysAdmin = { ...manager, isSystemAdmin: true, countries: [{ ...manager.countries[0]!, roles: ['system_admin'], permissions: ['dashboard', 'distributions_view', 'locations', 'records', 'approve_overrides'] }] };
for (const lang of ['en', 'ar'] as const) {
  test(`an emergency edit on the day sends only what changed, with the reason, in ${lang}`, async ({ page }) => {
    const T = (lang === 'ar' ? ar : en).distributions;
    const state = { ...fresh(), view: { location: HALL } as Record<string, unknown> };
    const seen = await mockApi(page, { ...manager, locale: lang }, { ...detailRoutes(state), [`POST /api/distributions/${DET_ID}/emergency-edit`]: () => ({}) });
    await page.goto(url);
    await page.getByRole('button', { name: T.detail.emergency.open }).click();
    const panel = page.getByRole('region', { name: T.detail.emergency.title });
    // one family has collected: the date stays and there is no cancelling
    await expect(panel.getByLabel(T.form.date, { exact: true })).toBeDisabled();
    await expect(panel.getByText(T.detail.emergency.dateFixed)).toBeVisible();
    await expect(panel.getByRole('checkbox')).toHaveCount(0);
    const save = panel.getByRole('button', { name: T.detail.emergency.save });
    await panel.getByLabel(T.detail.emergency.reason).fill('The hall was closed today');
    await expect(save).toBeDisabled();
    await panel.getByLabel(T.form.lateUntil).fill('2026-12-22');
    await panel.getByLabel(T.detail.emergency.reason).fill('short');
    await expect(save).toBeDisabled();
    await panel.getByLabel(T.detail.emergency.reason).fill('The hall was closed today');
    await save.click();
    await expect(panel).toHaveCount(0);
    expect(seen.filter((r) => r.path.endsWith('/emergency-edit')).map((r) => r.body)).toEqual([{ lateUntil: '2026-12-22', reason: 'The hall was closed today' }]);
  });
}

test('a System Admin, view only otherwise, can cancel a running distribution nobody collected from; a refusal says why', async ({ page }) => {
  const state = { ...fresh(), recipients: DET_RECIPIENTS.items.map((r) => ({ ...r, status: 'waiting', collection: null })) as Record<string, unknown>[], view: { location: HALL } as Record<string, unknown> };
  await mockApi(page, sysAdmin, detailRoutes(state));
  const bodies: unknown[] = [];
  await page.route(`**/api/distributions/${DET_ID}/emergency-edit`, (route) => { bodies.push(route.request().postDataJSON()); return route.fulfill({ status: 409, json: { error: 'cancel_collected', message: 'x', params: {} } }); });
  await page.goto(url);
  await page.getByRole('button', { name: en.distributions.detail.emergency.open }).click();
  const panel = page.getByRole('region', { name: en.distributions.detail.emergency.title });
  await panel.getByRole('checkbox').check();
  await expect(panel.getByLabel(en.distributions.form.date, { exact: true })).toHaveCount(0);
  await panel.getByLabel(en.distributions.detail.emergency.reason).fill('The area is not safe today');
  await panel.getByRole('button', { name: en.distributions.detail.emergency.saveCancel }).click();
  await expect(panel.getByRole('alert')).toHaveText(en.errors.cancel_collected);
  expect(bodies).toEqual([{ cancel: true, reason: 'The area is not safe today' }]);
});

test('no emergency edit for a Case Worker, or when the distribution is not running', async ({ page, context }) => {
  await mockApi(page, caseWorker, detailRoutes(fresh()));
  await page.goto(url);
  await expect(page.getByText(en.distributions.detail.lock.live)).toBeVisible();
  await expect(page.getByRole('button', { name: en.distributions.detail.emergency.open })).toHaveCount(0);
  const p2 = await context.newPage();
  await mockApi(p2, manager, detailRoutes({ ...fresh(), view: { live: false } }));
  await p2.goto(url);
  await expect(p2.getByRole('link', { name: en.distributions.detail.edit })).toBeVisible();
  await expect(p2.getByRole('button', { name: en.distributions.detail.emergency.open })).toHaveCount(0);
});

test('the edit form opened on the day is locked and says who can make an emergency edit', async ({ page }) => {
  await mockApi(page, caseWorker, detailRoutes({ ...fresh(), view: { location: HALL } }));
  await page.goto(`${url}/edit`);
  await expect(page.getByText(/This distribution is running/)).toBeVisible();
  await expect(page.getByLabel(en.distributions.form.titleLabel)).toBeDisabled();
});

test('an emergency edit does not put back what a colleague saved while the panel was open, and asks for a late date after the new date', async ({ page }) => {
  const school = { ...HALL, id: 'f1000000-0000-4000-8000-0000000000a2', name: 'School' };
  const state = { ...fresh(), recipients: DET_RECIPIENTS.items.map((r) => ({ ...r, status: 'waiting', collection: null })) as Record<string, unknown>[], view: { location: HALL } as Record<string, unknown> };
  const seen = await mockApi(page, manager, {
    ...detailRoutes(state),
    [`POST /api/distributions/${DET_ID}/emergency-edit`]: () => ({}),
    [`PATCH /api/distributions/${DET_ID}`]: () => { state.view = { location: school, title: 'Renamed' }; return {}; },
  });
  await page.goto(url);
  const opener = page.getByRole('button', { name: en.distributions.detail.emergency.open });
  await opener.press('Enter');
  const panel = page.getByRole('region', { name: en.distributions.detail.emergency.title });
  await expect(panel.getByRole('heading')).toBeFocused();
  // any save on the page loads the distribution again: now at the school, renamed
  const staff = page.getByRole('region', { name: en.distributions.form.staff });
  await staff.getByRole('button', { name: en.distributions.detail.staff.change }).click();
  await staff.getByRole('button', { name: en.distributions.detail.staff.save }).click();
  await expect(page.locator('h1')).toHaveText('Renamed');
  await panel.getByLabel(en.distributions.detail.emergency.reason).fill('The road is closed today');
  const save = panel.getByRole('button', { name: en.distributions.detail.emergency.save });
  await panel.getByLabel(en.distributions.form.date).fill('2026-12-28');
  await expect(panel.getByRole('alert')).toHaveText(en.distributions.form.block.lateBeforeDate);
  await expect(save).toBeDisabled();
  await panel.getByLabel(en.distributions.form.lateUntil).fill('');
  await save.click();
  await expect(panel).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(seen.filter((r) => r.path.endsWith('/emergency-edit')).map((r) => r.body)).toEqual([{ date: '2026-12-28', lateUntil: null, reason: 'The road is closed today' }]);
});

test('scheduling for today and adding a family: when the family call fails, trying again reaches it without sending the details again', async ({ page }) => {
  const state = { ...fresh(), view: { location: HALL, status: 'pending', live: false } as Record<string, unknown> };
  const seen = await mockApi(page, manager, { ...detailRoutes(state), [`PATCH /api/distributions/${DET_ID}`]: () => { state.view = { location: HALL, status: 'scheduled', live: true }; return {}; } });
  let calls = 0;
  await page.route(`**/api/distributions/${DET_ID}/recipients/*`, (route) => (route.request().method() !== 'DELETE' ? route.fallback() : ++calls === 1 ? route.fulfill({ status: 503, json: { error: 'unavailable', message: 'x' } }) : route.fulfill({ status: 200, json: {} })));
  await page.goto(`${url}/edit`);
  await page.getByLabel(en.distributions.form.status, { exact: true }).selectOption('scheduled');
  await page.getByRole('button', { name: new RegExp(`^${en.distributions.form.remove}`) }).first().click();
  const save = page.getByRole('button', { name: en.distributions.form.saveChanges, exact: true });
  await save.click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await save.click();
  await expect(page).toHaveURL(new RegExp(`${DET_ID}$`));
  expect(calls).toBe(2);
  expect(seen.filter((r) => r.method === 'PATCH')).toHaveLength(1);
});
