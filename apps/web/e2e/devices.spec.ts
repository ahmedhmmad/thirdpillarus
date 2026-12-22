import { expect, test, type Page } from '@playwright/test';
import { COL2, managerMe, PAIR } from './distribution-review-fixtures';
import { DET_ID, DET_SHEET, detailRoutes, DET_RECIPIENTS, manager } from './distributions-fixtures';
import { adminMe, caseWorkerMe, mockApi, users } from './helpers';

const UID = users.items[0]!.id;
const device = (o: object = {}) => ({
  id: 'dddddddd-0000-4000-8000-000000000001', userId: UID, platform: 'android', model: 'Pixel 7', osVersion: '14', appVersion: '1.2.0', registeredAt: '2026-12-01T08:00:00Z', lastSeenAt: '2026-12-10T09:30:00Z',
  revokedAt: null, revokeReason: null, wipeRequestedAt: null, wipeReason: null, wipedAt: null, ...o,
});

async function openDevices(page: Page, state: { d: ReturnType<typeof device> }) {
  const seen = await mockApi(page, adminMe, {
    [`GET /api/users/${UID}/devices`]: () => ({ items: [state.d] }),
    [`POST /api/devices/${state.d.id}/revoke`]: () => { state.d = device({ revokedAt: '2026-12-11T10:00:00Z', revokeReason: 'Phone lost' }); return state.d; },
  });
  await page.goto('/users');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('tab', { name: 'Devices' }).click();
  return seen;
}

test('the Devices tab lists a phone, and revoking asks for a reason and shows Revoked', async ({ page }) => {
  const state = { d: device() };
  const seen = await openDevices(page, state);
  const row = page.getByRole('row', { name: /^Pixel 7/ });
  await expect(row).toContainText('Android');
  await expect(row).toContainText('1.2.0');
  await expect(row).toContainText('Active');
  await row.getByRole('button', { name: 'Revoke Pixel 7' }).click();
  await page.getByRole('button', { name: 'Revoke this phone' }).click();
  await expect(page.getByText('Say why, so the action can be recorded.')).toBeVisible();
  expect(seen.filter((r) => r.method === 'POST')).toHaveLength(0);
  await page.getByLabel('Reason (recorded in the audit log)').fill('Phone lost');
  await page.getByRole('button', { name: 'Revoke this phone' }).click();
  await expect(page.getByRole('row', { name: /^Pixel 7/ })).toContainText('Revoked');
  expect(seen.find((r) => r.method === 'POST')!.body).toEqual({ reason: 'Phone lost' });
});

test('a case worker does not reach the Users page, so there is no Devices tab and no devices request', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe);
  await page.goto('/users');
  await expect(page.getByText('You do not have permission to view this.')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Devices' })).toHaveCount(0);
  expect(seen.filter((r) => r.path.includes('/devices'))).toHaveLength(0);
});

const pending = { status: 409, json: { error: 'files_pending', message: 'English API text', params: { count: 3 } } };
async function closeWithFilesPending(page: Page, me: typeof manager) {
  const state = { closed: false, recipients: DET_RECIPIENTS.items.map((r) => ({ ...r })) as Record<string, unknown>[], sheets: [DET_SHEET] as unknown[] };
  const seen = await mockApi(page, me, { ...detailRoutes(state), [`POST /api/distributions/${DET_ID}/close`]: () => { state.closed = true; return {}; } });
  await page.route(`**/api/distributions/${DET_ID}/close`, (route) => (route.request().postDataJSON()?.closeWithMissingFiles ? route.fulfill({ json: {} }) : route.fulfill(pending)));
  await page.goto(`/distributions/${DET_ID}`);
  await page.getByRole('button', { name: 'Close distribution' }).click();
  return seen;
}

test('a Country Manager sees the missing count and can Close anyway with a reason', async ({ page }) => {
  await closeWithFilesPending(page, manager);
  const dialog = page.getByRole('alertdialog', { name: 'Close anyway' });
  await expect(dialog).toContainText('3 signature or thumbprint files have not reached the server');
  await expect(dialog.getByRole('button', { name: 'Close anyway' })).toBeDisabled();
  const sent = page.waitForRequest((r) => r.url().endsWith('/close') && !!r.postDataJSON()?.closeWithMissingFiles);
  await dialog.getByLabel('Why close with files missing').fill('The phone was lost');
  await dialog.getByRole('button', { name: 'Close anyway' }).click();
  expect((await sent).postDataJSON()).toEqual({ closeWithMissingFiles: true, reason: 'The phone was lost' });
});

test('anyone else sees the count and who can close it, with no Close anyway', async ({ page }) => {
  const worker = { ...manager, countries: [{ ...manager.countries[0]!, roles: ['case_worker'], permissions: ['dashboard', 'distributions'] }] };
  await closeWithFilesPending(page, worker);
  await expect(page.getByRole('alertdialog')).toContainText('A Country Manager can close it anyway');
  await expect(page.getByRole('button', { name: 'Close anyway' })).toHaveCount(0);
});

test('a closed distribution lists the files that were missing when it was closed', async ({ page }) => {
  const state = { closed: true, recipients: DET_RECIPIENTS.items.map((r) => ({ ...r })) as Record<string, unknown>[], sheets: [DET_SHEET] as unknown[], view: { filesPendingCount: 1, filesMissing: [{ collectionId: 'abcdef12-0000-4000-8000-000000000000', kind: 'signature' }] } };
  await mockApi(page, manager, detailRoutes(state));
  await page.goto(`/distributions/${DET_ID}`);
  const region = page.getByRole('region', { name: 'Files missing when the distribution was closed' });
  await expect(region).toContainText('signature image');
  await expect(region).toContainText('1 file is still waiting');
});

test('the review detail shows each handover\'s mode, receipt and files, and the clock note', async ({ page }) => {
  const pair = {
    ...PAIR,
    first: { ...PAIR.first, mode: 'online', receipt: 'signature', clockGap: false, files: { signature: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' } },
    second: { ...PAIR.second, mode: 'offline', receipt: 'thumbprint', clockGap: true, files: { thumbprint: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' } },
  };
  await mockApi(page, managerMe, {
    'GET /api/distribution-review': { items: [{ kind: 'duplicate', id: COL2, distributionId: PAIR.distribution.id, distributionRef: 'DST-GZ-0031', distributionTitle: 'Winter', householdId: PAIR.household.id, householdRef: 'TP-GZ-00418', headNameAr: null, headNameEn: 'Fatima Abu Hasan', at: '2026-12-12T11:05:00.000Z', reason: null }], nextCursor: null },
    [`GET /api/distribution-review/duplicates/${COL2}`]: pair,
    'GET /api/review': { items: [], nextCursor: null },
  });
  await page.goto('/review?view=distributions');
  await page.getByRole('button', { name: 'Decide' }).click();
  const first = page.getByTestId('handover-first');
  const second = page.getByTestId('handover-second');
  await expect(first).toContainText('Online');
  await expect(first).toContainText('Signature');
  await expect(first.getByRole('img', { name: 'Signature given for this handover' })).toBeVisible();
  await expect(second).toContainText('Offline');
  await expect(second).toContainText('Thumbprint');
  await expect(second.getByRole('img', { name: 'Thumbprint photo given for this handover' })).toBeVisible();
  await expect(second).toContainText('Phone clock was off');
  await expect(first).not.toContainText('Phone clock was off');
});
