import { expect, test, type Page, type Request } from '@playwright/test';
import { EG, mockApi } from './helpers';

const ME_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const meWith = (permissions: string[], roles: string[], locale: 'ar' | 'en' = 'en') => ({
  id: ME_ID, email: 'cm@example.org', name_ar: 'مدير', name_en: 'Manager', locale, isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles, permissions }],
});
const CM = ['dashboard', 'beneficiaries', 'records', 'approve_overrides'];
const BOTH = [...CM, 'ledger_record_spend'];
const FINANCE = ['dashboard', 'rates', 'ledger_record_spend'];

const person = { id: 'a2222222-2222-4222-8222-222222222222', nameAr: 'فاطمة', nameEn: 'Fatima', householdRefCode: 'TP-EG-00418' };
const original = (fundingSource: 'pool' | 'held_trust') => ({ kind: 'event', fundingSource, amount: '-555.00', currency: 'EGP', usdAmount: '11.10', date: '2026-12-01', person });
const reversal = (id: string, fundingSource: 'pool' | 'held_trust', over: Record<string, unknown> = {}) => ({
  id, status: 'open', target: 'event', targetId: 'e1', reason: 'Logged against the wrong family', original: original(fundingSource),
  needs: fundingSource === 'pool' ? ['country_manager'] : ['country_manager', 'finance'],
  waitingFor: fundingSource === 'pool' ? ['country_manager'] : ['country_manager', 'finance'],
  approvals: { manager: null, finance: null }, rejected: null, requestedBy: OTHER, reversalEventId: null, reversalJournalId: null,
  createdAt: '2026-12-05T10:00:00Z', updatedAt: '2026-12-05T10:00:00Z', ...over,
});
const flagged = (id: string, flags: string[], over: Record<string, unknown> = {}) => ({
  id, type: 'food_parcel', typeOther: null, amount: '555.00', currency: 'EGP', usdAmount: '11.10', fund: 'zakat', fundingSource: 'pool', eventDate: '2026-12-01', flags,
  createdBy: OTHER, person: { id: person.id, nameAr: person.nameAr, nameEn: person.nameEn }, householdRefCode: person.householdRefCode,
  program: { id: 'd1', nameAr: 'غذاء', nameEn: 'Food' }, reviewReasons: [], recordedBy: null, clockGap: false, ...over,
});
const R1 = 'c1111111-1111-4111-8111-111111111111';
const R2 = 'c2222222-2222-4222-8222-222222222222';
const E1 = 'b1111111-1111-4111-8111-111111111111';
const E2 = 'b2222222-2222-4222-8222-222222222222';

async function open(page: Page, me: unknown, state: { reversals: unknown[]; flagged: unknown[] }, extra: Record<string, unknown | ((r: Request) => unknown)> = {}) {
  const seen = await mockApi(page, me, {
    'GET /api/money/flagged': () => ({ items: state.flagged, nextCursor: null }),
    'GET /api/reversals': () => ({ items: state.reversals, nextCursor: null }),
    ...extra,
  });
  await page.goto('/review?view=money');
  return seen;
}

test('a Case Worker has no Money tab', async ({ page }) => {
  await mockApi(page, meWith(['dashboard', 'beneficiaries', 'assistance_log'], ['case_worker']), { 'GET /api/review': { items: [], nextCursor: null } });
  await page.goto('/review');
  const tabs = page.getByRole('navigation', { name: 'Beneficiary views' });
  await expect(tabs.getByRole('link', { name: 'Needs review' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Money' })).toHaveCount(0);
});

test('a Country Manager approves a pool reversal and it leaves the list', async ({ page }) => {
  const state = { reversals: [reversal(R1, 'pool')] as unknown[], flagged: [] as unknown[] };
  const seen = await open(page, meWith(CM, ['country_manager']), state, {
    [`POST /api/reversals/${R1}/decision`]: () => { state.reversals = []; return reversal(R1, 'pool', { status: 'done' }); },
  });
  await expect(page.getByRole('button', { name: 'Money' })).toHaveAttribute('aria-pressed', 'true');
  const card = page.getByTestId('money-reversal-item');
  await expect(card).toContainText('Needs a Country Manager approval.');
  await expect(card).toContainText('Country Manager: waiting');
  await expect(card).toContainText('EGP');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('money-reversal-item')).toHaveCount(0);
  await expect(page.getByText('No reversal requests are waiting.')).toBeVisible();
  const call = seen.find((r) => r.path === `/api/reversals/${R1}/decision`)!;
  expect(call.body).toEqual({ decision: 'approve' });
  expect(call.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(call.headers['x-country-id']).toBe(EG);
});

test('on a held-trust reversal the Country Manager sees "Waiting for Finance" after approving', async ({ page }) => {
  const state = { reversals: [reversal(R2, 'held_trust')] as unknown[], flagged: [] as unknown[] };
  await open(page, meWith(CM, ['country_manager']), state, {
    [`POST /api/reversals/${R2}/decision`]: () => {
      const v = reversal(R2, 'held_trust', { waitingFor: ['finance'], approvals: { manager: { by: ME_ID, at: '2026-12-12T10:00:00Z' }, finance: null } });
      state.reversals = [v];
      return v;
    },
  });
  const card = page.getByTestId('money-reversal-item');
  await expect(card).toContainText('Needs both a Country Manager and a Finance approval, from two different people.');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card.getByTestId('waiting-for')).toHaveText('Waiting for Finance');
  await expect(card).toContainText('Country Manager: approved by you');
  await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(card).toContainText('You already approved as Country Manager. A different person with Finance access must approve the Finance side.');
});

test('a person holding both roles who already approved one side is offered no Approve button and is told who must approve the other', async ({ page }) => {
  const v = reversal(R2, 'held_trust', { waitingFor: ['finance'], approvals: { manager: { by: ME_ID, at: '2026-12-12T10:00:00Z' }, finance: null } });
  await open(page, meWith(BOTH, ['country_manager', 'finance']), { reversals: [v], flagged: [] });
  const card = page.getByTestId('money-reversal-item');
  await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Reject' })).toHaveCount(0);
  await expect(card.getByTestId('approved-by-you')).toHaveText('You already approved as Country Manager. A different person with Finance access must approve the Finance side.');
});

test('if the list was stale, the server refusal for the second side is told in English with what is missing', async ({ page }) => {
  const v = reversal(R2, 'held_trust');
  await open(page, meWith(BOTH, ['country_manager', 'finance']), { reversals: [v], flagged: [] }, {});
  await page.route(`**/api/reversals/${R2}/decision`, (r) => r.fulfill({ status: 403, json: { error: 'same_approver', approvedSide: 'manager', missingRole: 'finance', message: 'English API text' } }));
  await page.getByRole('button', { name: 'Approve' }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'both a Country Manager and a Finance approval' });
  await expect(alert).toContainText('You already approved it as Country Manager');
  await expect(alert).toContainText('a different person with Finance access');
  await expect(page.getByText('English API text')).toHaveCount(0);
});

test('the same refusal in Arabic, and the note before any attempt', async ({ page }) => {
  const done = reversal(R2, 'held_trust', { waitingFor: ['finance'], approvals: { manager: { by: ME_ID, at: '2026-12-12T10:00:00Z' }, finance: null } });
  await open(page, meWith(BOTH, ['country_manager', 'finance'], 'ar'), { reversals: [done], flagged: [] });
  await expect(page.getByTestId('approved-by-you')).toContainText('لقد وافقت بصفتك مدير المكتب');
  await expect(page.getByRole('button', { name: 'موافقة', exact: true })).toHaveCount(0);
  const state = { reversals: [reversal(R2, 'held_trust')], flagged: [] };
  await page.unroute('**/api/reversals*').catch(() => undefined);
  await page.route('**/api/reversals?*', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { items: state.reversals, nextCursor: null } }) : r.fallback()));
  await page.goto('/review?view=money');
  await page.route(`**/api/reversals/${R2}/decision`, (r) => r.fulfill({ status: 403, json: { error: 'same_approver', approvedSide: 'manager', missingRole: 'finance' } }));
  await page.getByRole('button', { name: 'موافقة', exact: true }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'لقد وافقت عليه بصفتك مدير المكتب' });
  await expect(alert).toContainText('صلاحية المالية');
});

test('Finance sees the Money view and approves its side', async ({ page }) => {
  const v = reversal(R2, 'held_trust', { waitingFor: ['finance'], approvals: { manager: { by: OTHER, at: '2026-12-12T10:00:00Z' }, finance: null } });
  const state = { reversals: [v] as unknown[], flagged: [] as unknown[] };
  await open(page, meWith(FINANCE, ['finance']), state, { [`POST /api/reversals/${R2}/decision`]: () => { state.reversals = []; return { ...v, status: 'done' }; } });
  const card = page.getByTestId('money-reversal-item');
  await expect(card).toContainText('Country Manager: approved');
  await expect(card).toContainText('Finance: waiting');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('money-reversal-item')).toHaveCount(0);
});

test('a rejection needs a reason', async ({ page }) => {
  const state = { reversals: [reversal(R1, 'pool')] as unknown[], flagged: [] as unknown[] };
  const seen = await open(page, meWith(CM, ['country_manager']), state);
  await page.getByRole('button', { name: 'Reject' }).click();
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Required' })).toBeVisible();
  expect(seen.some((r) => r.method === 'POST')).toBe(false);
  await page.getByLabel('Why is it rejected?').fill('Not a mistake');
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST')?.body).toEqual({ decision: 'reject', comment: 'Not a mistake' });
});

test('flagged events: Resolve for a duplicate, read-only for a pending rate', async ({ page }) => {
  const state = { reversals: [] as unknown[], flagged: [flagged(E1, ['duplicate']), flagged(E2, ['pending_rate'], { currency: 'JOD', usdAmount: null })] as unknown[] };
  const seen = await open(page, meWith(CM, ['country_manager']), state, {
    [`POST /api/assistance-events/${E1}/resolve`]: () => { state.flagged = [state.flagged[1]]; return {}; },
  });
  const items = page.getByTestId('money-flagged-item');
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toContainText('Waiting for a rate');
  await expect(items.nth(1).getByRole('button')).toHaveCount(0);
  await items.first().getByRole('button', { name: 'Resolve' }).click();
  await page.getByRole('button', { name: 'Resolve flag' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'at least 5 characters' })).toBeVisible();
  await page.getByLabel('Why is this flag resolved?').fill('Checked, two children');
  await page.getByRole('button', { name: 'Resolve flag' }).click();
  await expect(items).toHaveCount(1);
  const call = seen.find((r) => r.path === `/api/assistance-events/${E1}/resolve`)!;
  expect(call.body).toEqual({ flag: 'duplicate', reason: 'Checked, two children' });
  expect(call.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});

test('use_rates refusal is translated and names the currency', async ({ page }) => {
  const state = { reversals: [], flagged: [flagged(E1, ['duplicate'])] };
  await open(page, meWith(CM, ['country_manager']), state);
  await page.route(`**/api/assistance-events/${E1}/resolve`, (r) => r.fulfill({ status: 422, json: { error: 'use_rates', flag: 'pending_rate', currency: 'JOD', eventDate: '2026-12-01', message: 'English API text' } }));
  await page.getByRole('button', { name: 'Resolve' }).click();
  await page.getByLabel('Why is this flag resolved?').fill('Checked it');
  await page.getByRole('button', { name: 'Resolve flag' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'waiting for a JOD rate' })).toBeVisible();
});

test('a stale cursor says the list changed', async ({ page }) => {
  await mockApi(page, meWith(CM, ['country_manager']), {
    'GET /api/money/flagged': { items: [], nextCursor: null },
    'GET /api/reversals': (r: Request) => (new URL(r.url()).searchParams.get('cursor') ? null : { items: [reversal(R1, 'pool')], nextCursor: 'x' }),
  });
  await page.route('**/api/reversals?*cursor=*', (r) => r.fulfill({ status: 422, json: { error: 'validation_failed', issues: [{ code: 'invalid_cursor' }] } }));
  await page.goto('/review?view=money');
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.getByText('The list changed. Reload to start from the first page.')).toBeVisible();
});

test('own event: no Resolve button, with a note saying who must resolve it', async ({ page }) => {
  const state = { reversals: [], flagged: [flagged(E1, ['duplicate'], { createdBy: ME_ID })] };
  await open(page, meWith(CM, ['country_manager']), state);
  const item = page.getByTestId('money-flagged-item');
  await expect(item).toHaveCount(1);
  await expect(item.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  await expect(item.getByTestId('own-event')).toHaveText('You logged this event, so you cannot resolve its flag. Another Country Manager must resolve it.');
});

test('Finance has a Needs review sidebar item, no Beneficiaries item, and cannot open beneficiary pages by URL', async ({ page }) => {
  const seen = await mockApi(page, meWith(FINANCE, ['finance']), { 'GET /api/money/flagged': { items: [], nextCursor: null }, 'GET /api/reversals': { items: [], nextCursor: null } });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Beneficiaries' })).toHaveCount(0);
  await nav.getByRole('link', { name: 'Needs review' }).click();
  await expect(page).toHaveURL(/\/review\?view=money/);
  for (const path of ['/beneficiaries', '/beneficiaries/a1111111-1111-4111-8111-111111111111']) {
    await page.goto(path);
    await expect(page.getByText('You do not have permission to view this.')).toBeVisible();
  }
  expect(seen.filter((r) => /\/api\/(households|beneficiaries)/.test(r.path))).toEqual([]);
});

test('zakat given to a person who was not eligible: no Resolve, the item says that it must be reversed, and the clock warning shows', async ({ page }) => {
  await open(page, meWith(CM, ['country_manager']), { reversals: [], flagged: [flagged(E1, ['needs_review'], { reviewReasons: ['not_eligible'], clockGap: true }), flagged(E2, ['needs_review'], { reviewReasons: [], clockGap: true })] });
  const [ineligible, clockOnly] = [page.getByTestId('money-flagged-item').nth(0), page.getByTestId('money-flagged-item').nth(1)];
  await expect(ineligible).toContainText('Ask for a reversal in the family\'s assistance history');
  await expect(ineligible).toContainText('the phone\'s clock was far from the real time');
  await expect(ineligible.getByRole('button')).toHaveCount(0);
  await expect(clockOnly).toContainText('Why it needs review: the phone\'s clock was far from the real time');
  await expect(clockOnly.getByRole('button')).toHaveText(['Resolve']);
});

// ---- Handovers paid from held zakat without internet ----
const heldEvent = (over: Record<string, unknown> = {}) => flagged(E1, ['needs_review'], { fundingSource: 'held_trust', heldState: 'held', approvedByMe: false, reviewReasons: ['no_wakalah'], ...over });
const HELD = `/api/assistance-events/${E1}/held-review`;

test('held zakat: a Country Manager approves with a reason and the item then waits for Finance', async ({ page }) => {
  const state = { reversals: [] as unknown[], flagged: [heldEvent()] as unknown[] };
  const seen = await open(page, meWith(CM, ['country_manager']), state, { [`POST ${HELD}`]: () => { state.flagged = [heldEvent({ heldState: 'approved', approvedByMe: true })]; return {}; } });
  const card = page.getByTestId('money-flagged-item');
  await expect(card).toContainText('Waiting for a Country Manager to decide');
  await expect(card).toContainText('Why it needs review: no wakalah was in force on that day');
  await expect(card.getByRole('button')).toHaveText(['Approve', 'Move to sadaqah', 'Reject']);
  await card.getByRole('button', { name: 'Approve' }).press('Enter');
  const form = card.getByRole('form', { name: 'Approve this payment' });
  await expect(form).toContainText('The payment then goes to Finance');
  await form.getByLabel('Why do you approve it?').fill('The paper list agrees');
  await form.getByRole('button', { name: 'Approve and send to Finance' }).click();
  await expect(card).toContainText('Waiting for Finance to post it to the ledger');
  await expect(card.getByRole('button')).toHaveText(['Move to sadaqah', 'Reject']);
  const call = seen.find((r) => r.path === HELD)!;
  expect(call.body).toEqual({ decision: 'approve', reason: 'The paper list agrees' });
  expect(call.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(call.headers['x-country-id']).toBe(EG);
});

test('held zakat: after the approval Finance posts it; a refusal says why and who acts, and keeps the text', async ({ page }) => {
  const state = { reversals: [] as unknown[], flagged: [heldEvent({ heldState: 'approved', approvedBy: { id: OTHER, nameAr: 'سامي نور', nameEn: 'Sami Nour', reason: 'The paper list agrees' } })] as unknown[] };
  await open(page, meWith(FINANCE, ['finance']), state);
  let refuse = true;
  await page.route(`**${HELD}`, (r) => {
    if (refuse) return r.fulfill({ status: 409, json: { error: 'held_no_wakalah', message: 'English API text' } });
    state.flagged = [];
    return r.fulfill({ json: {} });
  });
  const card = page.getByTestId('money-flagged-item');
  await expect(card.getByRole('button')).toHaveText(['Post to ledger', 'Reject']);
  await expect(card.getByTestId('held-approved-by')).toHaveText(/Approved by .*Sami Nour.* Reason: .*The paper list agrees/);
  await card.getByRole('button', { name: 'Post to ledger' }).click();
  const form = card.getByRole('form', { name: 'Post this payment to the ledger' });
  await form.getByLabel('What did you check before posting it?').fill('Checked with the paper list');
  await form.getByRole('button', { name: 'Confirm posting' }).click();
  await expect(form.getByRole('alert')).toContainText('No wakalah covered this aid on the day of the handover');
  await expect(form.getByRole('alert')).toContainText('A Country Manager can move it to sadaqah');
  await expect(page.getByText(/English API text|on our side/)).toHaveCount(0);
  await expect(form.getByLabel('What did you check before posting it?')).toHaveValue('Checked with the paper list');
  refuse = false;
  await form.getByRole('button', { name: 'Confirm posting' }).click();
  await expect(page.getByText('No aid is flagged.')).toBeVisible();
});

test('held zakat: what Finance rejected goes back to a Country Manager, who can move it to sadaqah', async ({ page }) => {
  const state = { reversals: [] as unknown[], flagged: [heldEvent({ heldState: 'rejected' })] as unknown[] };
  const seen = await open(page, meWith(CM, ['country_manager']), state, { [`POST ${HELD}`]: () => { state.flagged = []; return {}; } });
  const card = page.getByTestId('money-flagged-item');
  await expect(card).toContainText('Finance rejected this payment from held zakat');
  await card.getByRole('button', { name: 'Move to sadaqah' }).click();
  await card.getByLabel('Why is it moved to sadaqah?').fill('The family received the aid');
  await card.getByRole('button', { name: 'Confirm the move to sadaqah' }).click();
  await expect(page.getByText('No aid is flagged.')).toBeVisible();
  expect(seen.find((r) => r.path === HELD)?.body).toEqual({ decision: 'move_to_sadaqah', reason: 'The family received the aid' });
});

test('held zakat: an open collected-twice decision comes first, with the way to it and nothing else', async ({ page }) => {
  const state = { reversals: [] as unknown[], flagged: [heldEvent({ flags: ['needs_review', 'duplicate'] })] as unknown[] };
  await open(page, meWith(CM, ['country_manager']), state, { 'GET /api/distribution-review': { items: [], nextCursor: null } });
  const card = page.getByTestId('money-flagged-item');
  await expect(card).toContainText('That decision comes first');
  await expect(card.getByRole('button')).toHaveCount(0);
  await card.getByRole('link', { name: 'Decide the second collection' }).click();
  await expect(page).toHaveURL(/\/review\?view=distributions$/);
  await expect(page.getByRole('heading', { name: 'Collected twice' })).toBeVisible();
});

test('held zakat in Arabic: right to left, the same decisions, Latin digits', async ({ page }) => {
  await open(page, meWith(CM, ['country_manager'], 'ar'), { reversals: [], flagged: [heldEvent()] });
  const card = page.getByTestId('money-flagged-item');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(card).toContainText('بانتظار قرار مدير المكتب');
  await expect(card.getByRole('button')).toHaveText(['موافقة', 'النقل إلى الصدقة', 'رفض']);
  await card.getByRole('button', { name: 'رفض' }).click();
  await expect(card.getByRole('form', { name: 'رفض هذا التسليم' }).getByLabel('لماذا يُرفض؟')).toBeVisible();
  expect(await card.textContent()).not.toMatch(/[\u0660-\u0669]/);
});
