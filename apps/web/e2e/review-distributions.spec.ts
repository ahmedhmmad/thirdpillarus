import { expect, test, type Page } from '@playwright/test';
import { COL2, D_WAIT, DIST_NOSHEET, ITEM_DUP, ITEM_OVR, ITEM_SHEET, managerMe, PAIR, REC_OVR, workerMe } from './distribution-review-fixtures';
import { mockApi } from './helpers';

/** The Distributions tab opened for `me`; the list answers from `state`, so a decided or acknowledged item leaves it. */
async function open(page: Page, me: unknown = managerMe, state = { gone: new Set<string>() }, extra: Record<string, unknown> = {}) {
  const seen = await mockApi(page, me, {
    'GET /api/distribution-review': () => ({ items: [ITEM_SHEET, ITEM_OVR, ITEM_DUP].filter((i) => !state.gone.has(i.id)), nextCursor: null }),
    [`GET /api/distribution-review/duplicates/${COL2}`]: PAIR,
    [`POST /api/distribution-review/duplicates/${COL2}/decision`]: () => { state.gone.add(COL2); return { id: 'x', collectionId: COL2 }; },
    [`POST /api/distribution-review/overrides/${REC_OVR}/ack`]: () => { state.gone.add(REC_OVR); return { recipientId: REC_OVR }; },
    'GET /api/review': { items: [], nextCursor: null },
    ...extra,
  });
  await page.goto('/review?view=distributions');
  return seen;
}
const kinds = (page: Page) => page.getByRole('group', { name: 'Type' });

test('the Distributions pill is hidden for a Case Worker and shown for a Country Manager', async ({ page }) => {
  await open(page, workerMe);
  // The address alone does not open it: the review queue shows instead.
  await expect(page.getByRole('heading', { name: 'Collected twice' })).toHaveCount(0);
  await expect(kinds(page).getByRole('button', { name: 'Distributions' })).toHaveCount(0);

  const p2 = await page.context().newPage();
  await open(p2, managerMe);
  await expect(kinds(p2).getByRole('button', { name: 'Distributions' })).toHaveAttribute('aria-pressed', 'true');
  for (const h of ['Collected twice', 'Families added at the table', 'Closed without a signed sheet']) await expect(p2.getByRole('heading', { name: h })).toBeVisible();
});

test('lists the three kinds: a pair to decide, a family to acknowledge, and a distribution closed without a signed sheet with a link', async ({ page }) => {
  await open(page);
  const dup = page.getByTestId('distribution-duplicate').getByTestId('distribution-review-item');
  await expect(dup).toContainText('Fatima Abu Hasan');
  await expect(dup).toContainText('Winter food parcels – Deir al-Balah');
  await expect(dup).toContainText('Scanner was offline');
  const ovr = page.getByTestId('distribution-override').getByTestId('distribution-review-item');
  await expect(ovr).toContainText('Dalia Nasser');
  await expect(ovr).toContainText('Emergency need');
  const sheet = page.getByTestId('distribution-missing_sheet').getByTestId('distribution-review-item');
  await expect(sheet).toContainText('Emergency cash – Khan Younis');
  await expect(sheet).toContainText('without a signed distribution list');
  await expect(sheet.getByRole('link', { name: 'Attach sheet' })).toHaveAttribute('href', `/distributions/${DIST_NOSHEET}`);
});

test('Decide shows the two handovers side by side and offers the three outcomes with a separate reason', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Decide' }).click();
  const first = page.getByTestId('handover-first');
  const second = page.getByTestId('handover-second');
  await expect(first).toContainText('Main table');
  await expect(first).toContainText('Amal Saleh');
  await expect(second).toContainText('Second table');
  await expect(second).toContainText('Karim Adel');
  await expect(second).toContainText('165.00');
  const a = (await first.boundingBox())!;
  const b = (await second.boundingBox())!;
  expect(Math.abs(a.y - b.y)).toBeLessThan(4);
  expect(a.x).toBeLessThan(b.x);

  const outcome = page.getByRole('group', { name: 'Outcome' });
  for (const o of ['Keep as recorded', 'Move to sadaqah', 'Reverse']) await expect(outcome.getByLabel(o)).toBeVisible();
  const reason = page.getByRole('group', { name: 'Reason' });
  for (const r of ['Staff error', 'Fraud', 'Other']) await expect(reason.getByLabel(r)).toBeVisible();
  await expect(page.getByTestId('decide-panel')).not.toContainText(/ruling|scholar/i);
});

const cases: Array<{ name: string; outcome: string; reason?: string; note?: string; body: Record<string, unknown> }> = [
  { name: 'Keep as recorded', outcome: 'Keep as recorded', body: { outcome: 'keep_as_recorded' } },
  { name: 'Move to sadaqah', outcome: 'Move to sadaqah', reason: 'Staff error', body: { outcome: 'move_to_sadaqah', reason: 'staff_error' } },
  { name: 'Reverse', outcome: 'Reverse', reason: 'Other', note: 'Gave it twice by mistake', body: { outcome: 'reverse', reason: 'other', note: 'Gave it twice by mistake' } },
];
for (const c of cases) {
  test(`${c.name} sends the outcome and its reason separately, and the pair leaves the list after success`, async ({ page }) => {
    const seen = await open(page);
    await page.getByRole('button', { name: 'Decide' }).click();
    // Nothing is sent while the decision is incomplete (Move and Reverse need a reason; Other needs a note).
    await page.getByRole('button', { name: 'Confirm decision' }).click();
    expect(seen.filter((r) => r.method === 'POST')).toHaveLength(0);
    await page.getByRole('group', { name: 'Outcome' }).getByLabel(c.outcome).check();
    if (c.reason) await page.getByRole('group', { name: 'Reason' }).getByLabel(c.reason).check();
    if (c.reason === 'Other') {
      await page.getByRole('button', { name: 'Confirm decision' }).click();
      expect(seen.filter((r) => r.method === 'POST')).toHaveLength(0);
      await expect(page.getByText('Add a note of at least 5 characters when the reason is Other.').first()).toBeVisible();
      await page.getByLabel('Note').fill(c.note!);
    }
    await page.getByRole('button', { name: 'Confirm decision' }).click();
    await expect(page.getByTestId('distribution-duplicate').getByTestId('distribution-review-item')).toHaveCount(0);
    const posts = seen.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe(`/api/distribution-review/duplicates/${COL2}/decision`);
    expect(posts[0]!.body).toEqual(c.body);
    expect(posts[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByTestId('distribution-duplicate')).toContainText('No second collections are waiting for a decision.');
  });
}

const refusals: Array<{ code: string; status: number; params: Record<string, unknown>; en: RegExp; ar: RegExp }> = [
  { code: 'own_entry', status: 403, params: { needsRole: 'Country Manager' }, en: /Ask another Country manager\./, ar: /اطلب من مدير المكتب آخر|مدير المكتب/ },
  { code: 'already_decided', status: 409, params: { previousAt: '2026-12-14T09:00:00.000Z' }, en: /already decided at 14 Dec 2026/, ar: /2026/ },
  { code: 'duplicate_already_reversed', status: 409, params: {}, en: /Choose Keep as recorded/, ar: /الإبقاء/ },
  { code: 'decision_needs_reopen', status: 409, params: { distributionRef: 'DST-GZ-0031', needsPermission: 'approve_overrides' }, en: /DST-GZ-0031 is closed.*Approve overrides \(Country Manager or System Admin\) permission to reopen/, ar: /DST-GZ-0031/ },
];
for (const r of refusals) {
  for (const lang of ['en', 'ar'] as const) {
    test(`the refusal ${r.code} says why and who is needed in ${lang}, with no raw code`, async ({ page }) => {
      await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
      await open(page, { ...managerMe, locale: lang });
      await page.route(`**/api/distribution-review/duplicates/${COL2}/decision`, (route) => route.fulfill({ status: r.status, json: { error: r.code, message: 'English API text', params: r.params } }));
      await page.getByRole('button', { name: lang === 'ar' ? 'اتخاذ قرار' : 'Decide' }).click();
      await page.getByTestId('decide-panel').getByLabel(lang === 'ar' ? 'الإبقاء كما سُجّل' : 'Keep as recorded').check();
      await page.getByRole('button', { name: lang === 'ar' ? 'تأكيد القرار' : 'Confirm decision' }).click();
      const alert = page.getByTestId('decide-panel').getByRole('alert');
      await expect(alert).toContainText(lang === 'en' ? r.en : r.ar);
      await expect(alert).not.toContainText(/English API text|approve_overrides|own_entry|decision_needs_reopen/);
      // The item stays: nothing was decided.
      await expect(page.getByTestId('distribution-duplicate').getByTestId('distribution-review-item')).toHaveCount(1);
    });
  }
}

test('Acknowledge clears an added family; the same manager who added it is told whom to ask', async ({ page }) => {
  const seen = await open(page);
  await page.route(`**/api/distribution-review/overrides/${REC_OVR}/ack`, (route) => route.fulfill({ status: 403, json: { error: 'own_entry', message: 'English API text', params: { needsRole: 'Country Manager' } } }));
  const ovr = page.getByTestId('distribution-override').getByTestId('distribution-review-item');
  await ovr.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(ovr.getByRole('alert')).toContainText('Ask another Country manager');
  await page.unroute(`**/api/distribution-review/overrides/${REC_OVR}/ack`);
  await ovr.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(page.getByTestId('distribution-override').getByTestId('distribution-review-item')).toHaveCount(0);
  // The refused try was answered by the test's own route; the second one reached the API.
  expect(seen.filter((r) => r.method === 'POST' && r.path.endsWith('/ack'))).toHaveLength(1);
});

void D_WAIT;

const FILE_URL = `/api/distributions/${D_WAIT}/collections/${COL2}/files/family_photo`;
const PAIR_WITH_FILES = { ...PAIR, second: { ...PAIR.second, files: { attachments: ['family_photo', 'document'] } } };

test('the photo and document of a handover open on a click only, in a new tab', async ({ page }) => {
  const seen = await open(page, managerMe, undefined, {
    [`GET /api/distribution-review/duplicates/${COL2}`]: PAIR_WITH_FILES, [`GET ${FILE_URL}`]: { url: 'http://localhost:4173/__file' },
  });
  await page.getByRole('button', { name: 'Decide' }).click();
  const second = page.getByTestId('handover-second');
  await expect(second.getByRole('button', { name: 'Document' })).toBeVisible();
  await expect(page.getByTestId('handover-first').getByRole('button')).toHaveCount(0);
  expect(seen.filter((r) => r.path.includes('/files/'))).toEqual([]);
  const popup = page.waitForEvent('popup');
  await second.getByRole('button', { name: 'Family photo' }).click();
  await popup;
  const calls = seen.filter((r) => r.path.includes('/files/'));
  expect(calls.map((r) => r.path)).toEqual([FILE_URL]);
  expect(calls[0]!.headers['x-country-id']).toBe(managerMe.countries[0]!.countryId);
});

test('a photo that cannot be opened says why in place, and staff without the records permission see no button', async ({ page }) => {
  await open(page, managerMe, undefined, { [`GET /api/distribution-review/duplicates/${COL2}`]: PAIR_WITH_FILES });
  await page.route(`**${FILE_URL}`, (r) => r.fulfill({ status: 404, json: { error: 'collection_file_not_found', message: 'English API text' } }));
  await page.getByRole('button', { name: 'Decide' }).click();
  await page.getByTestId('handover-second').getByRole('button', { name: 'Family photo' }).click();
  await expect(page.getByTestId('handover-second').getByRole('alert')).toContainText('it is still on the phone that recorded the handover');
  await expect(page.getByText('English API text')).toHaveCount(0);

  const p2 = await page.context().newPage();
  const noRecords = { ...managerMe, countries: managerMe.countries.map((c) => ({ ...c, permissions: c.permissions.filter((x) => x !== 'records') })) };
  await open(p2, noRecords, undefined, { [`GET /api/distribution-review/duplicates/${COL2}`]: PAIR_WITH_FILES });
  await p2.getByRole('button', { name: 'Decide' }).click();
  await expect(p2.getByTestId('handover-second')).toContainText('Karim Adel');
  await expect(p2.getByTestId('handover-second').getByRole('button')).toHaveCount(0);
});
