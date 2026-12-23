import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import { mockApi } from './helpers';
import { DIST, HEAD, HEAD_ROW, REC, SCANS, TWO_STATIONS, leadMe, workerMe } from './scan-fixtures';

const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
const byHash = new Map(Object.entries(SCANS).map(([key, response]) => [digest(key), response] as const));
const API = {
  [`GET /api/distributions/${DIST}`]: HEAD_ROW,
  [`POST /api/distributions/${DIST}/scan`]: (r: { postDataJSON(): { tokenHash: string } }) => byHash.get(r.postDataJSON().tokenHash) ?? SCANS.unknown,
};

async function lookup(page: Page, token: string, T: typeof en = en) {
  await page.goto(`/distributions/${DIST}/scan`);
  await page.getByLabel(T.scan.tokenLabel).fill(token);
  await page.getByRole('button', { name: T.scan.lookUp }).click();
}

test('Confirm is disabled until the person is confirmed against the record, then the collection is sent with identityChecked', async ({ page }) => {
  const seen = await mockApi(page, workerMe, API);
  await lookup(page, 'match');
  const confirm = page.getByRole('button', { name: en.scan.confirm });
  await expect(page.getByText('TP-GZ-00418 · household of 5')).toBeVisible();
  await expect(confirm).toBeDisabled();
  await page.getByLabel(en.scan.identity).check();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByRole('heading', { name: en.scan.doneLogged })).toBeVisible();
  const post = seen.find((r) => r.path === `/api/distributions/${DIST}/collections`)!;
  expect(post.body).toMatchObject({ recipientId: REC, method: 'scan', mode: 'online', collectedByPersonId: HEAD, identityChecked: true });
  expect(post.headers['x-country-id']).toBeTruthy();
  await expect(page.locator('.sc-count')).toHaveText('65 / 180');
});

test('a retry after a network failure sends the same collection UUID; the next card gets a new one', async ({ page }) => {
  await mockApi(page, workerMe, API);
  const tried: string[] = [];
  await page.route(`**/api/distributions/${DIST}/collections`, (route) => {
    tried.push((route.request().postDataJSON() as { id: string }).id);
    return tried.length === 1 ? route.abort('failed') : route.fallback();
  });
  await lookup(page, 'match');
  await page.getByLabel(en.scan.identity).check();
  await page.getByRole('button', { name: en.scan.confirm }).click();
  await expect(page.getByRole('alert')).toHaveText(en.common.networkError);
  await page.getByRole('button', { name: en.scan.confirm }).click();
  await expect(page.getByRole('heading', { name: en.scan.doneLogged })).toBeVisible();
  expect(tried).toHaveLength(2);
  expect(tried[1]).toBe(tried[0]);
  await page.getByRole('button', { name: en.scan.next }).click();
  await page.getByLabel(en.scan.tokenLabel).fill('match');
  await page.getByRole('button', { name: en.scan.lookUp }).click();
  await page.getByLabel(en.scan.identity).check();
  await page.getByRole('button', { name: en.scan.confirm }).click();
  await expect(page.getByRole('heading', { name: en.scan.doneLogged })).toBeVisible();
  expect(tried).toHaveLength(3);
  expect(tried[2]).not.toBe(tried[0]);
});

test('already collected shows when, where and who; a Case Worker gets no override button and is told who to ask', async ({ page }) => {
  await mockApi(page, workerMe, API);
  await lookup(page, 'dup');
  await expect(page.getByRole('heading', { name: en.scan.dupTitle })).toBeVisible();
  await expect(page.getByText(/at Main hall \(scanned by Khaled M\.\)/)).toBeVisible();
  await expect(page.getByText(/\d\d:\d\d (AM|PM) at Main hall/)).toBeVisible();
  await expect(page.getByRole('button', { name: en.scan.dupOverride })).toHaveCount(0);
  await expect(page.getByText(en.scan.dupNeedsLead)).toBeVisible();
});

test('a Country Manager can override a second collection with a reason; the request carries the reason and identity', async ({ page }) => {
  const seen = await mockApi(page, leadMe, API);
  await lookup(page, 'dup');
  await page.getByRole('button', { name: en.scan.dupOverride }).click();
  await page.getByLabel(en.scan.dupReason).fill('Second handover approved by phone');
  await page.getByLabel(en.scan.identity).check();
  await page.getByRole('button', { name: en.scan.dupSubmit }).click();
  await expect(page.getByRole('heading', { name: en.scan.dupDoneTitle })).toBeVisible();
  expect(seen.find((r) => r.path.endsWith('/overrides/duplicate'))?.body).toMatchObject({ recipientId: REC, reason: 'Second handover approved by phone', identityChecked: true });
});

test('a revoked card says why and what to do', async ({ page }) => {
  await mockApi(page, workerMe, API);
  await lookup(page, 'revoked');
  await expect(page.getByRole('heading', { name: en.scan.revokedTitle })).toBeVisible();
  await expect(page.getByText(/ask the family to visit the office/i)).toBeVisible();
});

test('every refusal from the API is shown in the user language from its code and params', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bms.lang', 'ar'));
  await mockApi(page, { ...workerMe, locale: 'ar' }, API);
  await page.route(`**/api/distributions/${DIST}/collections`, (route) => route.fulfill({ status: 409, json: { error: 'already_collected', message: 'ENGLISH', params: { at: '09:36', stationName: 'القاعة', staffName: 'خالد' } } }));
  await lookup(page, 'match', ar as typeof en);
  await page.getByLabel(ar.scan.identity).check();
  await page.getByRole('button', { name: ar.scan.confirm }).click();
  await expect(page.getByRole('alert')).toHaveText(ar.errors.already_collected.replace('{at}', '09:36').replace('{stationName}', 'القاعة').replace('{staffName}', 'خالد'));
});

test('no step uses gendered wording about the family', async ({ page }) => {
  await mockApi(page, leadMe, API);
  const bad = /\b(he|she|his|her|him|mother|father|son|daughter|orphan|widow)\b/i;
  for (const [token, heading] of [['match', en.scan.confirm], ['notlisted', en.scan.override], ['blocked', en.scan.deny], ['dup', en.scan.dupTitle], ['revoked', en.scan.revokedTitle]] as const) {
    await lookup(page, token);
    await expect(page.getByText(heading, { exact: true }).first()).toBeVisible();
    expect(await page.locator('main').innerText()).not.toMatch(bad);
  }
});

test('denying someone who is not on the list stores the denial with the reason and the scanned token hash', async ({ page }) => {
  const seen = await mockApi(page, workerMe, API);
  await lookup(page, 'notlisted');
  await page.getByRole('button', { name: en.scan.deny }).click();
  await page.getByLabel(en.scan.denyReason).selectOption('outside_area');
  await page.getByRole('button', { name: en.scan.denySubmit }).click();
  await expect(page.getByRole('heading', { name: en.scan.deniedTitle })).toBeVisible();
  expect(seen.find((r) => r.path === `/api/distributions/${DIST}/scan-denials`)?.body).toEqual({ tokenHash: digest('notlisted'), reason: 'outside_area' });
});

test('denying a listed but zakat-ineligible person marks them denied with the not-zakat-eligible reason', async ({ page }) => {
  const seen = await mockApi(page, workerMe, API);
  await lookup(page, 'blocked');
  await page.getByRole('button', { name: en.scan.deny }).click();
  await page.getByRole('button', { name: en.scan.denySubmit }).click();
  await expect(page.getByRole('heading', { name: en.scan.deniedTitle })).toBeVisible();
  expect(seen.find((r) => r.path === `/api/distributions/${DIST}/marks`)?.body).toMatchObject({ recipientId: REC, status: 'denied', reason: 'not_zakat_eligible' });
});

test('with several stations the staff member picks theirs; it is sent and another station needs a reason', async ({ page }) => {
  const seen = await mockApi(page, workerMe, { ...API, [`GET /api/distributions/${DIST}`]: TWO_STATIONS });
  await page.goto(`/distributions/${DIST}/scan`);
  await page.getByLabel(en.scan.yourStation).selectOption({ label: 'Side door' });
  await page.getByLabel(en.scan.tokenLabel).fill('other');
  await page.getByRole('button', { name: en.scan.lookUp }).click();
  expect(seen.find((r) => r.path.endsWith('/scan'))?.body).toEqual({ tokenHash: digest('other'), stationId: TWO_STATIONS.stations[1]!.id });
  await page.getByLabel(en.scan.identity).check();
  const confirm = page.getByRole('button', { name: en.scan.confirm });
  await expect(confirm).toBeDisabled();
  await page.getByLabel(en.scan.stationReason).fill('The other queue was closed');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByRole('heading', { name: en.scan.doneLogged })).toBeVisible();
  expect(seen.find((r) => r.path.endsWith('/collections'))?.body).toMatchObject({ stationId: TWO_STATIONS.stations[1]!.id, otherStationReason: 'The other queue was closed' });
});
