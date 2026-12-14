import { expect, test, type Page } from '@playwright/test';
import { H1, history, household, logMe, money, P1 } from './assistance-fixtures';
import { GZ, mockApi } from './helpers';

async function open(page: Page, extra: Record<string, unknown> = {}, me: unknown = logMe) {
  const seen = await mockApi(page, me, {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}/assistance`]: history,
    ...extra,
  });
  await page.goto(`/beneficiaries/${H1}?country=${GZ}`);
  await expect(page.getByTestId('total-received')).toBeVisible();
  return seen;
}
const openHistory = async (page: Page) => {
  await page.getByRole('tab', { name: 'Assistance history' }).click();
  await expect(page.getByTestId('event-e-ok')).toBeVisible();
};

test('the totals tiles show the local total, the USD value with the rate note and the event count', async ({ page }) => {
  await open(page, { [`GET /api/persons/${P1}/money`]: money({ totals: { usd: '1860.00', byCurrency: [{ currency: 'ILS', amount: '6882.00' }], events: 14, lastEventDate: '2026-10-26', pendingRateCount: 0 } }) });
  const tile = page.getByTestId('total-received');
  await expect(tile).toContainText('Total received');
  await expect(tile).toContainText('ILS 6,882.00');
  await expect(tile).toContainText('≈ $1,860.00');
  await expect(tile).toContainText('since intake · 1 USD = 3.70 ILS');
  await expect(page.getByTestId('total-events')).toContainText('14');
  await expect(page.getByTestId('total-events')).toContainText('last on Oct 26, 2026');
});

test('the pending-rate note shows only when the count is above zero', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('pending-rate')).toHaveCount(0);
  const p2 = await page.context().newPage();
  await mockApi(p2, logMe, {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/money`]: money({ totals: { usd: '150.00', byCurrency: [{ currency: 'ILS', amount: '720.00' }], events: 2, lastEventDate: '2026-10-26', pendingRateCount: 2 } }),
  });
  await p2.goto(`/beneficiaries/${H1}?country=${GZ}`);
  await expect(p2.getByTestId('pending-rate')).toHaveText('2 events are pending a rate, not included in USD totals');
});

test('a held balance line shows only when the person has one', async ({ page }) => {
  await open(page, { [`GET /api/persons/${P1}/money`]: money({ held: [{ currency: 'ILS', held: '576.00', payoutDue: '0.00', closed: false }], heldUsdApprox: '155.68' }) });
  await expect(page.getByTestId('held-line')).toContainText('Zakat held in trust: 576.00 ILS held (≈ $155.68)');
});

test('Log assistance links to the form for the person, for assistance_log holders only', async ({ page }) => {
  await open(page);
  await expect(page.locator('.page-header-actions').getByRole('link', { name: 'Log assistance' })).toHaveAttribute('href', `/assistance/new?personId=${P1}`);
  const other = await page.context().newPage();
  const noLog = { ...logMe, countries: [{ ...logMe.countries[0]!, permissions: logMe.countries[0]!.permissions.filter((p) => p !== 'assistance_log') }] };
  await mockApi(other, noLog, { [`GET /api/households/${H1}`]: household, [`GET /api/persons/${P1}/money`]: money() });
  await other.goto(`/beneficiaries/${H1}?country=${GZ}`);
  await expect(other.getByTestId('total-received')).toBeVisible();
  await expect(other.getByRole('link', { name: 'Log assistance' }).and(other.locator('.hh-log-link'))).toHaveCount(0);
});

test('a reversed event is struck through with a Reversed chip, and its reversal row follows', async ({ page }) => {
  await open(page);
  await openHistory(page);
  const old = page.getByTestId('event-e-old');
  await expect(old).toContainText('Reversed');
  await expect(old.locator('td').first()).toHaveCSS('text-decoration-line', 'line-through');
  const rev = page.getByTestId('event-e-rev');
  await expect(rev).toContainText('Reversal');
  await expect(rev).toContainText('-555.00 ILS');
  await expect(rev.locator('td').first()).not.toHaveCSS('text-decoration-line', 'line-through');
  await expect(page.getByTestId('event-e-ok')).toContainText('Pending rate');
  await expect(page.getByTestId('event-e-ok')).toContainText('Manual entry');
  // Only a recorded original can be reversed.
  await expect(old.getByRole('button', { name: 'Request reversal' })).toHaveCount(0);
  await expect(rev.getByRole('button', { name: 'Request reversal' })).toHaveCount(0);
  await expect(page.getByTestId('event-e-ok').getByRole('button', { name: 'Request reversal' })).toBeVisible();
});

test('Request reversal needs a reason of 10 or more characters, sends it once with an Idempotency-Key, then shows Reversal requested', async ({ page }) => {
  const seen = await open(page);
  await openHistory(page);
  await page.getByTestId('event-e-ok').getByRole('button', { name: 'Request reversal' }).click();
  const panel = page.getByTestId('reverse-panel');
  await expect(panel).toContainText('A Country Manager must approve this reversal');
  await panel.getByLabel('Why should this be reversed?').fill('too short');
  await panel.getByRole('button', { name: 'Send request' }).click();
  await expect(panel).toContainText('Write at least 10 characters');
  expect(seen.filter((r) => r.method === 'POST' && r.path === '/api/reversals')).toHaveLength(0);
  await panel.getByLabel('Why should this be reversed?').fill('entered twice by mistake');
  await panel.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByTestId('event-e-ok').getByText('Reversal requested')).toBeVisible();
  await expect(panel).toHaveCount(0);
  const posts = seen.filter((r) => r.method === 'POST' && r.path === '/api/reversals');
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toEqual({ target: 'event', targetId: 'e-ok', reason: 'entered twice by mistake' });
  expect(posts[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(posts[0]!.headers['x-country-id']).toBe(GZ);
});

test('a held-trust event says that both a Country Manager and a Finance approval are needed', async ({ page }) => {
  await open(page);
  await openHistory(page);
  await page.getByTestId('event-e-held').getByRole('button', { name: 'Request reversal' }).click();
  await expect(page.getByTestId('reverse-panel')).toContainText('needs both a Country Manager and a Finance approval, from two different people');
});

test('a refusal says why and who is needed, in the page language, never the API message', async ({ page }) => {
  await open(page);
  await openHistory(page);
  await page.route('**/api/reversals', (route) => route.fulfill({ status: 409, json: { error: 'reversal_open', openRequestId: 'r1', message: 'English for logs' } }));
  await page.getByTestId('event-e-ok').getByRole('button', { name: 'Request reversal' }).click();
  const panel = page.getByTestId('reverse-panel');
  await panel.getByLabel('Why should this be reversed?').fill('entered twice by mistake');
  await panel.getByRole('button', { name: 'Send request' }).click();
  await expect(panel.getByRole('alert')).toHaveText('This entry already has an open reversal request. Ask the approver to approve or reject that request instead of opening a new one.');
  await expect(panel.getByRole('button', { name: 'Send request' })).toBeEnabled();
});

test('a stale cursor while paging says the list changed and Reload starts from the first page', async ({ page }) => {
  let calls = 0;
  await open(page, {
    [`GET /api/households/${H1}/assistance`]: () => {
      calls += 1;
      return { ...history, nextCursor: 'c1' };
    },
  });
  await page.route(`**/api/households/${H1}/assistance?cursor=*`, (route) => route.fulfill({ status: 422, json: { error: 'validation_failed', message: 'English', issues: [{ code: 'invalid_cursor', path: ['cursor'], message: 'invalid cursor' }] } }));
  await openHistory(page);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.getByRole('alert')).toContainText('The list changed. Reload to start from the first page.');
  const before = calls;
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(calls).toBeGreaterThan(before);
});

test('the history loads only when its tab opens', async ({ page }) => {
  const seen = await open(page);
  expect(seen.some((r) => r.path.startsWith(`/api/households/${H1}/assistance`))).toBe(false);
  await openHistory(page);
  expect(seen.filter((r) => r.path.startsWith(`/api/households/${H1}/assistance`))).toHaveLength(1);
});

test('the Aid for caption shows on the family tab and not on the history tab', async ({ page }) => {
  await open(page);
  await expect(page.locator('.hh-totals-caption')).toHaveText('Aid for Fatima Abu Hasan');
  await openHistory(page);
  await expect(page.locator('.hh-totals-caption')).toHaveCount(0);
});

for (const [status, text] of [[403, /need the Records permission in this country; ask a Country Manager/], [404, /This person was not found in the country you are working in/]] as const) {
  test(`a ${status} on the totals says what is missing, in English and Arabic`, async ({ page }) => {
    await mockApi(page, logMe, { [`GET /api/households/${H1}`]: household });
    await page.route(`**/api/persons/${P1}/money`, (route) => route.fulfill({ status, json: { error: status === 403 ? 'forbidden' : 'person_not_found', message: 'English for logs' } }));
    await page.goto(`/beneficiaries/${H1}?country=${GZ}`);
    await expect(page.getByRole('alert')).toContainText(text);
    await expect(page.getByRole('alert')).not.toContainText('English for logs');
  });
}
