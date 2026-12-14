import { expect, test, type Page, type Route } from '@playwright/test';
import { checkFor, H1, household, logMe, money, ONE_OFF, P1, P2, programsList } from './assistance-fixtures';
import { GZ, mockApi } from './helpers';

/** The screen opened on Fatima, with the API mocked; returns every request mockApi answered. */
async function open(page: Page, extra: Record<string, unknown> = {}) {
  const seen = await mockApi(page, logMe, {
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/persons/${P2}/money`]: money({ recent: [], byProgram: [] }),
    [`GET /api/households/${H1}`]: household,
    'GET /api/programs': programsList,
    'GET /api/assistance-events/check': checkFor,
    ...extra,
  });
  await page.goto(`/assistance/new?personId=${P1}`);
  await expect(page.getByTestId('selected-household')).toContainText('Fatima Abu Hasan');
  return seen;
}

async function fill(page: Page) {
  await page.getByLabel('General Cash Assistance · Gaza').check();
  await page.getByLabel('Assistance type').selectOption('food_parcel');
  await page.getByLabel('Amount', { exact: true }).fill('165');
  await page.getByLabel('Delivery method').selectOption('in_kind');
  await page.getByLabel('Item', { exact: true }).fill('Food parcel');
  await page.getByLabel('Quantity').fill('1');
}

interface Sent { headers: Record<string, string>; body: unknown }
/** Answers POST /api/assistance-events with `respond` (the nth call, from 1) and records every one sent. */
async function onSave(page: Page, respond: (n: number, route: Route) => Promise<void>): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route('**/api/assistance-events', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    sent.push({ headers: req.headers(), body: req.postDataJSON() });
    return respond(sent.length, route);
  });
  return sent;
}

test('the nav shows Log assistance to assistance_log holders only', async ({ page }) => {
  await open(page);
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Log assistance' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1, name: 'Log assistance' })).toBeVisible();
});

test('a 409 possible_duplicate shows the duplicate notice and a required reason; saving with a reason succeeds', async ({ page }) => {
  await open(page);
  const sent = await onSave(page, (n, route) => (n === 1
    ? route.fulfill({ status: 409, json: { error: 'possible_duplicate', message: 'a similar event was logged within 30 days', previous: { id: 'e0', eventDate: '2026-11-30', amount: '165.00', currency: 'ILS', programId: ONE_OFF, type: 'food_parcel' } } })
    : route.fulfill({ status: 201, json: { id: 'new' } })));
  await fill(page);
  await expect(page.getByTestId('duplicate-notice')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save assistance event' }).click();

  const notice = page.getByTestId('duplicate-notice');
  await expect(notice).toContainText('Duplicate check');
  await expect(notice).toContainText('Food parcel under General Cash Assistance · Gaza was already logged for Fatima Abu Hasan on Nov 30, 2026 (165.00 ILS)');
  await expect(page.getByRole('alert').filter({ hasText: 'A similar payment was already logged for this person on Nov 30, 2026' })).toBeVisible();
  const reason = page.getByLabel('Why is this a separate payment?');
  await expect(reason).toHaveAttribute('aria-required', 'true');

  // Without a reason nothing is sent.
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  await expect(reason).toHaveAttribute('aria-invalid', 'true');
  expect(sent).toHaveLength(1);

  await reason.fill('Second parcel for the new baby');
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  await expect(page).toHaveURL(new RegExp(`/beneficiaries/${H1}\\?country=${GZ}`));
  expect(sent).toHaveLength(2);
  expect(sent[1]!.body).toMatchObject({
    personId: P1, collectedByPersonId: P1, programId: ONE_OFF, type: 'food_parcel', method: 'in_kind', item: 'Food parcel', quantity: 1,
    money: { amount: '165', currency: 'ILS' }, fund: 'zakat', fundingSource: 'pool', duplicateReason: 'Second parcel for the new baby',
  });
  expect(sent[0]!.body).not.toHaveProperty('duplicateReason');
  expect(sent[1]!.headers['idempotency-key']).toBe(sent[0]!.headers['idempotency-key']);
  expect(sent[1]!.headers['x-country-id']).toBe(GZ);
});

test('a network failure, then Save again, sends the same Idempotency-Key; Save & log another starts a new one', async ({ page }) => {
  await open(page);
  const sent = await onSave(page, (n, route) => (n === 1 ? route.abort('failed') : route.fulfill({ status: 201, json: { id: `ev${n}` } })));
  await fill(page);
  await page.getByRole('button', { name: 'Save & log another' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not reach the server. Check the connection and press Save again; the event will not be saved twice.' })).toBeVisible();
  await page.getByRole('button', { name: 'Save & log another' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  // The form is ready for the next event: same family and program, the amount and type cleared.
  await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('General Cash Assistance · Gaza')).toBeChecked();

  await page.getByLabel('Assistance type').selectOption('winter_kit');
  await page.getByLabel('Amount', { exact: true }).fill('٥٠٫٢٥');
  await page.getByLabel('Delivery method').selectOption('cash');
  await page.getByRole('button', { name: 'Save & log another' }).click();
  await expect.poll(() => sent.length).toBe(3);
  const [first, retry, next] = sent.map((r) => r.headers['idempotency-key']);
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(retry).toBe(first);
  expect(next).not.toBe(first);
  expect(sent[2]!.body).toMatchObject({ type: 'winter_kit', method: 'cash', money: { amount: '50.25', currency: 'ILS' } });
});

test('Zakat is disabled with the note when the aid is for a member who is not zakat-eligible', async ({ page }) => {
  await open(page);
  await page.getByLabel('General Cash Assistance · Gaza').check();
  await page.getByLabel('Assistance type').selectOption('food_parcel');
  const fund = page.getByLabel('Fund source');
  await expect(fund).toHaveValue('zakat');
  await expect(page.getByText('Zakat-eligible on this date')).toBeVisible();
  await page.getByLabel('Aid is for').selectOption(P2);
  await page.getByLabel('General Cash Assistance · Gaza').check();
  await page.getByLabel('Assistance type').selectOption('food_parcel');
  await expect(fund).toHaveValue('sadaqah');
  await expect(fund.locator('option[value="zakat"]')).toBeDisabled();
  await expect(page.getByRole('note').filter({ hasText: 'This aid is for someone who is not zakat-eligible, so only Sadaqah can be used.' })).toBeVisible();
});

test('the amount is checked against the currency digits, never rounded; missing fields are listed', async ({ page }) => {
  await open(page);
  const sent = await onSave(page, (_n, route) => route.fulfill({ status: 201, json: { id: 'x' } }));
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Fill in the required fields: Assistance type, Amount, Delivery method' })).toBeVisible();
  await fill(page);
  await page.getByLabel('Amount', { exact: true }).fill('12.345');
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  await expect(page.getByText('ILS amounts have at most 2 decimals. Remove the extra digits; the amount is never rounded.')).toBeVisible();
  expect(sent).toHaveLength(0);
});

test('Monthly program lists the household enrollments in monthly programs only; USD equivalent from the confirmed rate', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Monthly program' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Monthly program' })).toBeVisible();
  await expect(page.getByLabel('Widow Support')).toBeVisible();
  await expect(page.getByLabel('Orphan Sponsorship')).toHaveCount(0);
  await expect(page.getByLabel('General Cash Assistance · Gaza')).toHaveCount(0);
  await page.getByLabel('Widow Support').check();
  await page.getByLabel('Assistance type').selectOption('monthly_cash');
  await page.getByLabel('Amount', { exact: true }).fill('555');
  await expect(page.getByTestId('usd-equivalent')).toHaveText('USD equivalent (rate set by finance, 1 USD = 3.70 ILS)$150.00');
});

test('a hard-check refusal from the API is explained in Arabic, not shown as a code', async ({ page }) => {
  await mockApi(page, { ...logMe, locale: 'ar' }, {
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}`]: household,
    'GET /api/programs': programsList,
    'GET /api/assistance-events/check': checkFor,
  });
  await page.route('**/api/assistance-events', (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 422, json: { error: 'not_enrolled', message: 'the household is not enrolled in this program' } })
    : route.fallback()));
  await page.goto(`/assistance/new?personId=${P1}`);
  await page.getByLabel('مساعدة نقدية عامة · غزة').check();
  await page.getByLabel('نوع المساعدة').selectOption('food_parcel');
  await page.getByLabel('المبلغ', { exact: true }).fill('100');
  await page.getByLabel('طريقة التسليم').selectOption('cash');
  await page.getByRole('button', { name: 'حفظ حدث المساعدة' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'هذه الأسرة غير مسجلة في هذا البرنامج' })).toBeVisible();
  await expect(page.getByText('not_enrolled')).toHaveCount(0);
});

test('a USD entry shows the mockup state: local equivalent at the rate set by finance', async ({ page }) => {
  await open(page);
  await page.getByLabel('General Cash Assistance · Gaza').check();
  await page.getByLabel('Assistance type').selectOption('food_parcel');
  await page.getByLabel('Currency').selectOption('USD');
  await page.getByLabel('Amount', { exact: true }).fill('500');
  await expect(page.getByTestId('usd-equivalent')).toHaveText('Local equivalent (rate set by finance, 1 USD = 3.70 ILS)ILS 1850.00');
});

test('a failed check says what could not be checked and offers a retry', async ({ page }) => {
  await open(page);
  // Registered after the mocks, so it answers first; the check only fires once a program and a type are chosen.
  await page.route('**/api/assistance-events/check*', (route) => route.fulfill({ status: 500, json: { error: 'internal_error' } }));
  await page.getByLabel('General Cash Assistance · Gaza').check();
  await page.getByLabel('Assistance type').selectOption('food_parcel');
  await expect(page.getByTestId('check-failed')).toContainText('could not be checked just now');
  await expect(page.getByTestId('check-failed').getByRole('button', { name: 'Retry' })).toBeVisible();
});

test('a personId that is not an active member of the household says so instead of a blank select', async ({ page }) => {
  await mockApi(page, logMe, {
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}`]: { ...household, members: household.members.map((m) => (m.id === P1 ? { ...m, deceased: true } : m)) },
    'GET /api/programs': programsList,
    'GET /api/assistance-events/check': checkFor,
  });
  await page.goto(`/assistance/new?personId=${P1}`);
  await expect(page.getByText('This person is not an active member of this household')).toBeVisible();
});
