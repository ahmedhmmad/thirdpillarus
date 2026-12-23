import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import { bal, counters, FATIMA, holder, holders, journal, ledgerMe, programs, PROGRAM, W_FATIMA } from './ledger-fixtures';
import { caseWorkerMe, GZ, mockApi } from './helpers';

/** A stateful ledger: the holder row and journal answer from what the POSTs changed, like the API would. */
function ledgerState() {
  const state = { held: [bal('324.00')] as Array<Record<string, unknown>>, entries: [...journal.items] as Array<Record<string, unknown>>, revoked: false };
  const row = () => holder(FATIMA, {
    held: state.held,
    ...(state.revoked ? { status: 'revoked', validUntil: '2027-02-14', wakalahs: [{ id: W_FATIMA, scopes: ['orphan', 'school'], validFrom: '2026-02-14', validUntil: '2027-02-14', status: 'revoked', revokedAt: '2026-12-12T10:00:00Z' }] } : {}),
  });
  return { state, row };
}

interface Sent { method: string; path: string; headers: Record<string, string>; body: unknown }
/** Answers a request with `respond` (the nth time, from 1) and records every one; later routes win over mockApi's. */
async function intercept(page: Page, pattern: string, respond: (n: number, route: Route) => Promise<void>, method = 'POST'): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route(pattern, async (route) => {
    const req = route.request();
    if (req.method() !== method) return route.fallback();
    sent.push({ method, path: new URL(req.url()).pathname, headers: req.headers(), body: method === 'POST' ? req.postDataJSON() : null });
    return respond(sent.length, route);
  });
  return sent;
}

async function open(page: Page, path = `/ledger/${FATIMA}`, me: unknown = ledgerMe) {
  const { state, row } = ledgerState();
  const seen = await mockApi(page, me, {
    'GET /api/ledger/holders': (req: Request) => (new URL(req.url()).searchParams.get('personId') ? { items: [row()], nextCursor: null } : holders),
    'GET /api/ledger/counters': counters,
    [`GET /api/ledger/persons/${FATIMA}/journal`]: () => ({ items: state.entries, nextCursor: null }),
    'GET /api/programs': programs,
  });
  await page.goto(path);
  return { seen, state };
}

test('Finance sees the nav item, the four counters and the authorizations table', async ({ page }) => {
  await open(page, '/ledger');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Wakalah & held zakat' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1, name: 'Wakalah & held zakat' })).toBeVisible();
  await expect(page.getByText('Money here already belongs to the beneficiary. It is held in trust and spent only as their wakalah allows.')).toBeVisible();
  await expect(page.getByTestId('kpi-active')).toContainText('312');
  await expect(page.getByTestId('kpi-held')).toContainText('≈ $41,280.00');
  await expect(page.getByTestId('kpi-expiring')).toContainText('18');
  await expect(page.getByTestId('kpi-missing')).toContainText('27');
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText('Fatima Abu Hasan');
  await expect(rows.nth(0)).toContainText('Active');
  await expect(rows.nth(2)).toContainText('Expires soon');
  await expect(rows.nth(3)).toContainText('Missing – zakat blocked');
  await expect(rows.nth(4)).toContainText('Revoked');
  await expect(rows.nth(4)).toContainText('(paid out)');
  await expect(rows.nth(4)).toContainText('Revoked 02 Mar 2026');
});

test('searching sends the name to the holders list', async ({ page }) => {
  const { seen } = await open(page, '/ledger');
  await page.getByLabel('Find a beneficiary').fill('Yousef');
  await expect.poll(() => seen.some((r) => r.path.startsWith('/api/ledger/holders') && r.path.includes('q=Yousef'))).toBe(true);
  expect(seen.find((r) => r.path.startsWith('/api/ledger/holders'))?.headers['x-country-id']).toBe(GZ);
});

test('Finance records a receipt with D-2214: the balance and the ledger update', async ({ page }) => {
  const { state } = await open(page);
  await expect(page.getByTestId('balance')).toContainText('324.00 USD');
  await expect(page.getByTestId('ledger-row')).toHaveCount(4);
  const sent = await intercept(page, '**/api/ledger/receipts', async (_n, route) => {
    state.held = [bal('424.00')];
    state.entries.push({ entryId: 'e5', journalId: 'j5', kind: 'receipt', createdAt: '2026-12-12T10:00:00Z', createdBy: 'u1', account: 'held', currency: 'USD', amount: '100.00', heldBalance: '424.00', payoutDueBalance: '0.00', eventId: null, reversesJournalId: null, donorRef: 'D-2214', sourceRef: null, scope: 'orphan', memo: { receivedOn: '2026-12-12' } });
    return route.fulfill({ status: 201, json: { id: 'j5' } });
  });
  await page.getByRole('button', { name: 'Record receipt' }).click();
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await page.getByLabel('Currency').selectOption('USD');
  await page.getByLabel('Donor reference code').fill('D-2214');
  await page.getByRole('button', { name: 'Record receipt' }).last().click();
  await expect(page.getByRole('status').filter({ hasText: 'Receipt recorded' })).toBeVisible();
  await expect(page.getByTestId('balance')).toContainText('424.00 USD');
  await expect(page.getByTestId('ledger-row')).toHaveCount(5);
  await expect(page.getByTestId('ledger-row').last()).toContainText('Donor D-2214');
  await expect(page.getByTestId('ledger-row').last()).toContainText('100.00 USD');
  const post = sent[0]!;
  expect(post.body).toMatchObject({ personId: FATIMA, money: { amount: '100', currency: 'USD' }, donorRef: 'D-2214', scope: 'orphan' });
  expect(post.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(post.headers['x-country-id']).toBe(GZ);
});

test('a donor name is refused before sending, and the refusal says what to type', async ({ page }) => {
  const { seen } = await open(page);
  await page.getByRole('button', { name: 'Record receipt' }).click();
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await page.getByLabel('Donor reference code').fill('Ahmad Ali');
  await page.getByRole('button', { name: 'Record receipt' }).last().click();
  await expect(page.getByText('Use the donor code only: letters, a dash and numbers, for example D-2214. Never a name.')).toBeVisible();
  expect(seen.some((r) => r.method === 'POST')).toBe(false);
});

test('a receipt refused for a wakalah that does not cover it says which wakalah problem, in words', async ({ page }) => {
  await open(page);
  await page.route('**/api/ledger/receipts', (route) => route.fulfill({ status: 422, json: { error: 'no_wakalah', reason: 'scope_not_covered', scope: 'rent', date: '2026-12-12', message: 'English for logs' } }));
  await page.getByRole('button', { name: 'Record receipt' }).click();
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await page.getByLabel('Donor reference code').fill('D-2214');
  await page.getByLabel('Under wakalah for').selectOption('rent');
  await page.getByRole('button', { name: 'Record receipt' }).last().click();
  const alert = page.getByRole('alert').filter({ hasText: 'does not cover Rent and housing' });
  await expect(alert).toContainText('Record a wakalah that covers it, or choose a scope their wakalah covers.');
  await expect(page.getByText('English for logs')).toHaveCount(0);
  await expect(page.getByText('no_wakalah')).toHaveCount(0);
});

test('Spend from held balance posts a held-trust zakat event for the person, and an overdraft says what to do', async ({ page }) => {
  await open(page);
  const posts = await intercept(page, '**/api/assistance-events', (n, route) => (n === 1
    ? route.fulfill({ status: 409, json: { error: 'insufficient_balance', message: 'English for logs' } })
    : route.fulfill({ status: 201, json: { id: 'ev9' } })));
  await page.getByRole('button', { name: 'Spend from held balance' }).click();
  await page.getByLabel('Program').selectOption(PROGRAM);
  await page.getByLabel('Assistance type').selectOption('education');
  await page.getByLabel('Delivery method').selectOption('cash');
  await page.getByLabel('Amount', { exact: true }).fill('900');
  await page.getByRole('button', { name: 'Spend from held balance' }).last().click();
  await expect(page.getByRole('alert').filter({ hasText: 'The held balance is smaller than this spend. Lower the amount, or record the receipt first.' })).toBeVisible();
  await page.getByLabel('Amount', { exact: true }).fill('60');
  await page.getByRole('button', { name: 'Spend from held balance' }).last().click();
  await expect(page.getByRole('status').filter({ hasText: 'Spend recorded from the held balance' })).toBeVisible();
  expect(posts[1]!.body).toMatchObject({
    personId: FATIMA, collectedByPersonId: FATIMA, programId: PROGRAM, type: 'education', method: 'cash', money: { amount: '60', currency: 'USD' }, fund: 'zakat', fundingSource: 'held_trust',
  });
  // A new body gets a new key (the first attempt did reach the server with a different amount).
  expect(posts[1]!.headers['idempotency-key']).not.toBe(posts[0]!.headers['idempotency-key']);
});

test('Revoke & pay out shows the amount per currency in the confirm step, then a zero balance and a Closed chip', async ({ page }) => {
  const { state } = await open(page);
  state.held = [bal('324.00'), bal('100.00', { currency: 'ILS' })];
  await page.reload();
  await expect(page.getByTestId('balance')).toContainText('100.00 ILS');
  const sent = await intercept(page, '**/api/ledger/revoke-payout', async (_n, route) => {
    state.held = [bal('0.00', { closed: true }), bal('0.00', { currency: 'ILS', closed: true })];
    state.revoked = true;
    return route.fulfill({ status: 201, json: { payouts: [], closed: true } });
  });
  await page.getByRole('button', { name: 'Revoke wakalah & pay out balance' }).click();
  await page.getByLabel('Reason').fill('Left the program');
  await page.getByRole('button', { name: 'Continue' }).click();
  const confirm = page.getByTestId('revoke-confirm');
  await expect(confirm).toContainText('324.00 USD');
  await expect(confirm).toContainText('100.00 ILS');
  await expect(confirm).toContainText('wakalah of Fatima Abu Hasan');
  expect(sent).toHaveLength(0); // nothing posted before the confirm
  await page.getByRole('button', { name: 'Revoke and pay out' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Wakalah revoked' })).toBeVisible();
  const balance = page.getByTestId('balance');
  await expect(balance).toContainText('0.00 USD');
  await expect(balance).toContainText('0.00 ILS');
  await expect(balance.getByText('Closed')).toHaveCount(2);
  const post = sent[0]!;
  expect(post.body).toMatchObject({ wakalahId: W_FATIMA, reason: 'Left the program', method: 'cash' });
  expect(post.headers['idempotency-key']).toBeTruthy();
  await expect(page.getByRole('button', { name: 'Revoke wakalah & pay out balance' })).toHaveCount(0);
});

test('Download statement asks for the CSV in the user language and saves it as a file', async ({ page }) => {
  await open(page);
  const seen = await intercept(page, `**/api/ledger/persons/${FATIMA}/statement.csv`, (_n, route) => route.fulfill({ status: 200, contentType: 'text/csv; charset=utf-8', body: '\uFEFFDate,Entry\r\n' }), 'GET');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download statement' }).click();
  expect((await download).suggestedFilename()).toBe(`statement-${FATIMA}.csv`);
  const req = seen[0];
  expect(req?.headers['accept-language']).toBe('en');
  expect(req?.headers['x-country-id']).toBe(GZ);
});

test('Download PDF requests a statement export in the UI language and downloads it when ready', async ({ page }) => {
  await open(page);
  const ID = 'e0000000-0000-4000-8000-000000000009';
  const row = (status: string) => ({ id: ID, kind: 'statement', status, fileName: 'statement-ledger-2026-12-12.pdf', createdAt: '2026-12-12T09:55:00Z', dataAsOf: '2026-12-12T09:50:00Z' });
  const posts = await intercept(page, '**/api/reports/exports', (_n, route) => route.fulfill({ status: 202, json: { id: ID } }));
  const rows = [row('queued'), row('done')];
  let polls = 0;
  await page.route(`**/api/reports/exports/${ID}`, (route) => route.fulfill({ json: rows[Math.min(polls++, rows.length - 1)] }));
  await page.route(`**/api/reports/exports/${ID}/download`, (route) => route.fulfill({ json: { url: '/files/statement.pdf' } }));
  await page.route('**/files/statement.pdf', (route) => route.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'content-disposition': 'attachment; filename="statement.pdf"' }, body: '%PDF-1.4' }));
  const download = page.waitForEvent('download', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Download PDF' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Creating the statement PDF' })).toBeVisible();
  expect((await download).suggestedFilename()).toBe('statement.pdf');
  expect(posts).toHaveLength(1);
  expect(posts[0]?.headers['x-country-id']).toBe(GZ);
  expect(posts[0]?.headers['idempotency-key']).toBeTruthy();
  expect(posts[0]?.headers['accept-language']).toBe('en');
  expect(posts[0]?.body).toMatchObject({ kind: 'statement', personId: FATIMA, lang: 'en' });
  expect((posts[0]?.body as { displayTimeZone: string }).displayTimeZone).toBeTruthy();
  await expect(page.getByRole('status').filter({ hasText: 'statement-ledger-2026-12-12.pdf is ready' })).toBeVisible();
});

test('a statement that stays slow says to try Download PDF again (no dashboard panel needed), and the retry offers the finished one', async ({ page }) => {
  await page.clock.install();
  await open(page);
  const ID = 'e0000000-0000-4000-8000-000000000009';
  const row = (status: string) => ({ id: ID, kind: 'statement', status, fileName: 'statement-ledger-2026-12-12.pdf', createdAt: '2026-12-12T09:55:00Z', dataAsOf: '2026-12-12T09:50:00Z' });
  const posts = await intercept(page, '**/api/reports/exports', (_n, route) => route.fulfill({ status: 202, json: { id: ID } }));
  let finished = false;
  await page.route(`**/api/reports/exports/${ID}`, (route) => route.fulfill({ json: row(finished ? 'done' : 'running') }));
  const button = page.getByRole('button', { name: 'Download PDF' });
  await button.click();
  const slow = page.getByRole('status').filter({ hasText: 'Try Download PDF again in a minute' });
  for (let i = 0; i < 100 && !(await slow.isVisible()); i += 1) {
    await page.clock.runFor(2000);
    await new Promise((r) => setTimeout(r, 25));
  }
  await expect(slow).toBeVisible();
  await expect(page.getByText('Open Your exports later')).toHaveCount(0);
  finished = true;
  await button.click();
  await expect(page.getByRole('status').filter({ hasText: 'statement-ledger-2026-12-12.pdf is ready' })).toBeVisible();
  expect(posts).toHaveLength(1); // the earlier request was used, not a second one
});

test('a locked country on the ledger says why, who can unlock it and what to do, whatever the screen words its own failures as', async ({ page }) => {
  await open(page);
  const refuse = { status: 423, json: { error: 'country_locked', message: 'x', params: { countryName: 'Gaza' } } };
  await page.route('**/api/ledger/**', (r) => r.fulfill(refuse));
  await page.goto('/ledger');
  const note = page.getByRole('status').filter({ hasText: 'Gaza is locked' });
  await expect(note).toBeVisible({ timeout: 5000 });
  await expect(note).toContainText('A System Admin can unlock it, or a Country Manager they gave that permission');
  await expect(note).toContainText('work in another country');
  await expect(note).not.toContainText('country_locked');
});

test('Download PDF follows the ledger permissions: a payout-only user sees it, a user without a ledger permission never does', async ({ page }) => {
  const payoutOnly = { ...ledgerMe, countries: [{ ...ledgerMe.countries[0]!, permissions: ['dashboard', 'ledger_payout_revoke'] }] };
  await open(page, `/ledger/${FATIMA}`, payoutOnly);
  await expect(page.getByRole('button', { name: 'Download statement' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // The API would refuse this user (no ledger permission, even with `export`): the screen is the permission page.
  await open(page, `/ledger/${FATIMA}`, { ...caseWorkerMe, countries: [{ ...caseWorkerMe.countries[0]!, countryId: GZ, permissions: ['dashboard', 'export'] }] });
  await expect(page.getByText('You do not have permission to view this.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download PDF' })).toHaveCount(0);
});

test('as a Case Worker the nav has no Wakalah & held zakat item and /ledger shows the permission page', async ({ page }) => {
  const { seen } = await open(page, '/ledger', caseWorkerMe);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Wakalah & held zakat' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Wakalah & held zakat' })).toBeVisible();
  await expect(page.getByText('You do not have permission to view this.')).toBeVisible();
  await page.goto(`/ledger/${FATIMA}`);
  await expect(page.getByText('You do not have permission to view this.')).toBeVisible();
  expect(seen.filter((r) => r.path.startsWith('/api/ledger'))).toHaveLength(0);
});

test('a stale holders cursor says the list changed and offers Reload', async ({ page }) => {
  await open(page, '/ledger');
  await page.unroute('**/api/**');
  await mockApi(page, ledgerMe, {
    'GET /api/ledger/holders': () => ({ items: holders.items, nextCursor: 'abc' }),
    'GET /api/ledger/counters': counters,
  });
  await page.reload();
  await page.route('**/api/ledger/holders?*cursor=*', (route) => route.fulfill({ status: 422, json: { error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'], message: 'x' }] } }));
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The list changed. Reload to start from the first page.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
});

test('a person with no record gets an explicit message instead of an empty ledger', async ({ page }) => {
  await mockApi(page, ledgerMe, {
    'GET /api/ledger/holders': { items: [], nextCursor: null },
    'GET /api/ledger/persons/f9999999-9999-4999-8999-999999999999/journal': { items: [], nextCursor: null },
  });
  await page.goto('/ledger/f9999999-9999-4999-8999-999999999999');
  await expect(page.getByRole('alert').filter({ hasText: 'This person has no wakalah and no held zakat in this country, so there is no ledger to show.' })).toBeVisible();
  await expect(page.getByTestId('person-ledger')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Record receipt' })).toHaveCount(0);
});

test('an unknown person (404) says so and shows no ledger', async ({ page }) => {
  const id = 'f9999999-9999-4999-8999-999999999999';
  await mockApi(page, ledgerMe, { 'GET /api/ledger/holders': { items: [], nextCursor: null } });
  await page.route(`**/api/ledger/persons/${id}/journal*`, (route) => route.fulfill({ status: 404, json: { error: 'person_not_found', message: 'English for logs' } }));
  await page.goto(`/ledger/${id}`);
  await expect(page.getByRole('alert').filter({ hasText: 'This person is not in the country you are working in.' })).toBeVisible();
  await expect(page.getByTestId('person-ledger')).toHaveCount(0);
});

test('opening Revoke reads the holder row again so the confirm amounts are current', async ({ page }) => {
  const { seen, state } = await open(page);
  const before = seen.filter((r) => r.path.startsWith('/api/ledger/holders?personId')).length;
  state.held = [bal('999.00')];
  await page.getByRole('button', { name: 'Revoke wakalah & pay out balance' }).click();
  await page.getByLabel('Reason').fill('Left the program');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('revoke-confirm')).toContainText('999.00 USD');
  expect(seen.filter((r) => r.path.startsWith('/api/ledger/holders?personId')).length).toBeGreaterThan(before);
});
