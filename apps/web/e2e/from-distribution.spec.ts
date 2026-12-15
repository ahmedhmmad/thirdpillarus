import { expect, test, type Page, type Route } from '@playwright/test';
import { history, LOGGER, logMe, money, programsList } from './assistance-fixtures';
import { D_CLOSED, D_GOT, D_KID, D_WAIT, D_WAIT2, gazaToday, householdDistributions, R_WAIT } from './distribution-review-fixtures';
import { H1, household, P1, P2 } from './assistance-fixtures';
import { GZ, mockApi } from './helpers';

const today = gazaToday();
const distMe = { ...logMe, countries: [{ ...logMe.countries[0]!, permissions: [...LOGGER, 'distributions'] }] };

async function open(page: Page, dists: unknown = householdDistributions(today), extra: Record<string, unknown> = {}) {
  const seen = await mockApi(page, distMe, {
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/persons/${P2}/money`]: money({ recent: [], byProgram: [] }),
    [`GET /api/households/${H1}`]: household,
    [`GET /api/households/${H1}/distributions`]: dists,
    'GET /api/programs': programsList,
    ...extra,
  });
  await page.goto(`/assistance/new?personId=${P1}`);
  await expect(page.getByTestId('selected-household')).toContainText('Fatima Abu Hasan');
  await page.getByRole('button', { name: 'From a distribution' }).click();
  return seen;
}

interface Sent { path: string; headers: Record<string, string>; body: Record<string, unknown> }
async function onCollect(page: Page, respond: (n: number, route: Route) => Promise<void>): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route('**/api/distributions/*/collections', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    sent.push({ path: new URL(req.url()).pathname, headers: req.headers(), body: req.postDataJSON() as Record<string, unknown> });
    return respond(sent.length, route);
  });
  return sent;
}

test('only the distributions the family is waiting on are offered: not one already collected, closed, or for another person', async ({ page }) => {
  await open(page);
  const cards = page.locator('.la-dist');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText('Winter food parcels – Deir al-Balah');
  await expect(cards.nth(1)).toContainText('Cash assistance – Gaza City');
  for (const gone of ['Eid cash', 'Emergency cash – Khan Younis', 'Orphan stipends – Deir al-Balah']) await expect(page.getByText(gone)).toHaveCount(0);
  // Given to and the program grid of the other modes are not there: the distribution fixes them.
  await expect(page.getByLabel('Assistance type')).toHaveCount(0);
  await expect(page.getByLabel('Amount', { exact: true })).toHaveCount(0);
});

test('a per-person distribution is offered for the person the aid is for', async ({ page }) => {
  await open(page);
  await page.getByLabel('Aid is for').selectOption(P2);
  // The household distributions stay (aid for the family); the child's own distribution appears, and only for the child.
  await expect(page.locator('.la-dist')).toHaveCount(3);
  await expect(page.locator('.la-dist').filter({ hasText: 'Orphan stipends – Deir al-Balah' })).toHaveCount(1);
});

test('choosing a distribution fixes program, type, amount and date; it saves through the collection endpoint with one Idempotency-Key', async ({ page }) => {
  await open(page);
  const sent = await onCollect(page, async (n, route) => (n === 1
    ? route.fulfill({ status: 409, json: { error: 'not_started', message: 'English API text', params: { date: '2027-01-05' } } })
    : route.fulfill({ status: 201, json: { collection: { id: 'x' }, events: [], replay: false } })));
  await page.locator('.la-dist').nth(1).click();
  const locked = page.getByTestId('distribution-locked');
  await expect(locked).toContainText('Set by the distribution');
  await expect(locked).toContainText('Widow Support');
  await expect(locked).toContainText('Cash, Blankets');
  await expect(locked).toContainText('200.00 ILS');
  await expect(locked).toContainText('45.00 ILS');
  await expect(locked).toContainText('Zakat & Sadaqah');

  // Without the identity check nothing is sent and the reason is given.
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Confirm that you checked who is collecting' })).toBeVisible();
  expect(sent).toHaveLength(0);

  await page.getByLabel('I checked that the person collecting matches the record').check();
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  // A refusal is explained in words, with its date, never the API's English text or the code.
  await expect(page.getByTestId('collection-failed')).toContainText('This distribution starts on');
  await expect(page.getByTestId('collection-failed')).not.toContainText('English API text');
  expect(sent).toHaveLength(1);

  await page.getByRole('button', { name: 'Save assistance event' }).click();
  await expect(page).toHaveURL(new RegExp(`/beneficiaries/${H1}\\?country=${GZ}`));
  expect(sent).toHaveLength(2);
  expect(sent[1]!.path).toBe(`/api/distributions/${D_WAIT2}/collections`);
  expect(sent[1]!.body).toMatchObject({ recipientId: 'e2222222-1111-4111-8111-111111111111', method: 'manual', mode: 'online', collectedByPersonId: P1, identityChecked: true });
  // One key per open form: the retry reuses it, and it is the collection id the API replays on.
  expect(sent[1]!.headers['idempotency-key']).toBe(sent[0]!.headers['idempotency-key']);
  expect(sent[1]!.headers['idempotency-key']).toBe(sent[1]!.body.id);
  expect(sent[1]!.headers['x-country-id']).toBe(GZ);
});

test('a family that is on no distribution is told how to add it, and Save does nothing', async ({ page }) => {
  await open(page, []);
  await expect(page.getByTestId('no-distributions')).toContainText('No distribution is waiting on this family today');
  await expect(page.getByTestId('no-distributions')).toContainText('Add the family on the distribution page');
  await expect(page.locator('.la-dist')).toHaveCount(0);
  const sent = await onCollect(page, (_n, route) => route.fulfill({ status: 201, json: {} }));
  await page.getByRole('button', { name: 'Save assistance event' }).click();
  expect(sent).toHaveLength(0);
});

test('the assistance history names the distribution (a link for those who can open it) and says Manual entry otherwise', async ({ page }) => {
  const rows = history.items.map((r) => (r.id === 'e-ok' ? { ...r, distributionId: D_WAIT, distributionTitle: 'Winter food parcels – Deir al-Balah' } : { ...r, distributionId: null, distributionTitle: null }));
  await mockApi(page, { ...logMe, countries: [{ ...logMe.countries[0]!, permissions: [...logMe.countries[0]!.permissions, 'distributions'] }] }, {
    [`GET /api/households/${H1}`]: { ...household, collectedTwice: true },
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}/assistance`]: { items: rows, nextCursor: null },
  });
  await page.goto(`/beneficiaries/${H1}?country=${GZ}`);
  // The family's "Collected twice" chip sits with the reference and status chips.
  await expect(page.locator('.hh-summary')).toContainText('Collected twice');
  await page.getByRole('tab', { name: 'Assistance history' }).click();
  const row = page.getByTestId('event-e-ok');
  await expect(row.getByRole('link', { name: 'Winter food parcels – Deir al-Balah' })).toHaveAttribute('href', `/distributions/${D_WAIT}`);
  await expect(page.getByTestId('event-e-held')).toContainText('Manual entry');
  await expect(page.getByTestId('event-e-held').getByRole('link')).toHaveCount(0);
});

test('a family with no double collection shows no chip, and history without the distributions permission is plain text', async ({ page }) => {
  const rows = history.items.map((r) => (r.id === 'e-ok' ? { ...r, distributionId: D_WAIT, distributionTitle: 'Winter food parcels – Deir al-Balah' } : r));
  await mockApi(page, logMe, {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}/assistance`]: { items: rows, nextCursor: null },
  });
  await page.goto(`/beneficiaries/${H1}?country=${GZ}`);
  await expect(page.locator('.hh-summary')).not.toContainText('Collected twice');
  await page.getByRole('tab', { name: 'Assistance history' }).click();
  await expect(page.getByTestId('event-e-ok')).toContainText('Winter food parcels – Deir al-Balah');
  await expect(page.getByTestId('event-e-ok').getByRole('link')).toHaveCount(0);
});

void [R_WAIT, D_GOT, D_KID, D_CLOSED];

test('a user without the distributions permission is not offered "From a distribution"', async ({ page }) => {
  await mockApi(page, logMe, { [`GET /api/persons/${P1}/money`]: money(), [`GET /api/households/${H1}`]: household, 'GET /api/programs': programsList });
  await page.goto(`/assistance/new?personId=${P1}`);
  await expect(page.getByTestId('selected-household')).toContainText('Fatima Abu Hasan');
  await expect(page.getByRole('button', { name: 'One-off' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'From a distribution' })).toHaveCount(0);
});
