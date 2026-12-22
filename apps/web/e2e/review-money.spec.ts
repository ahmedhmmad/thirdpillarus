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
  id, type: 'food_parcel', typeOther: null, amount: '555.00', currency: 'EGP', usdAmount: '11.10', fundingSource: 'pool', eventDate: '2026-12-01', flags,
  createdBy: OTHER, person: { id: person.id, nameAr: person.nameAr, nameEn: person.nameEn }, householdRefCode: person.householdRefCode,
  program: { id: 'd1', nameAr: 'غذاء', nameEn: 'Food' }, ...over,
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
  await expect(page.getByTestId('approved-by-you')).toContainText('لقد وافقت بصفتك مدير البلد');
  await expect(page.getByRole('button', { name: 'موافقة', exact: true })).toHaveCount(0);
  const state = { reversals: [reversal(R2, 'held_trust')], flagged: [] };
  await page.unroute('**/api/reversals*').catch(() => undefined);
  await page.route('**/api/reversals?*', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { items: state.reversals, nextCursor: null } }) : r.fallback()));
  await page.goto('/review?view=money');
  await page.route(`**/api/reversals/${R2}/decision`, (r) => r.fulfill({ status: 403, json: { error: 'same_approver', approvedSide: 'manager', missingRole: 'finance' } }));
  await page.getByRole('button', { name: 'موافقة', exact: true }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'لقد وافقت عليه بصفتك مدير البلد' });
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
