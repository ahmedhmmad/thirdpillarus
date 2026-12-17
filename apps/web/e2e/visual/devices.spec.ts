import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { COL2, managerMe, PAIR } from '../distribution-review-fixtures';
import { DET_ID, DET_RECIPIENTS, DET_SHEET, detailRoutes, manager } from '../distributions-fixtures';
import { adminMe, mockApi } from '../helpers';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const UID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const dev = (n: number, o: object) => ({
  id: `dddddddd-0000-4000-8000-00000000000${n}`, userId: UID, platform: 'android', model: `Pixel ${n + 5}`, osVersion: '14', appVersion: '1.2.0', registeredAt: '2026-12-01T08:00:00Z', lastSeenAt: '2026-12-10T09:30:00Z',
  revokedAt: null, revokeReason: null, wipeRequestedAt: null, wipeReason: null, wipedAt: null, ...o,
});
const DEVICES = [dev(1, {}), dev(2, { revokedAt: '2026-12-09T10:00:00Z' }), dev(3, { revokedAt: '2026-12-09T10:00:00Z', wipeRequestedAt: '2026-12-09T10:05:00Z' }), dev(4, { revokedAt: '2026-12-09T10:00:00Z', wipeRequestedAt: '2026-12-09T10:05:00Z', wipedAt: '2026-12-10T08:00:00Z' })];

forEachLook('users-devices', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { [`GET /api/users/${UID}/devices`]: { items: DEVICES } });
  await page.goto('/users');
  await page.getByRole('button', { name: T.users.manage, exact: true }).first().click();
  await page.getByRole('tab', { name: T.users.devicesTab, exact: true }).click();
  await page.getByRole('button', { name: T.users.devices.revokeAria.replace('{model}', 'Pixel 6') }).click();
  const table = page.locator('.us-devices table');
  await expect(table).toBeVisible();
  for (const s of ['active', 'revoked', 'wipeOrdered', 'wiped'] as const) await expect(table.locator('.badge', { hasText: T.users.devices.state[s] })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.us-devices .badge, .us-devices button');
  await snap(page, `users-devices-${lang}-${vp}`, { fullPage: true });
});

forEachLook('distribution-close-files', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const state = { closed: false, recipients: DET_RECIPIENTS.items.map((r) => ({ ...r })), sheets: [DET_SHEET] as unknown[] };
  await mockApi(page, withLang(manager, lang), detailRoutes(state));
  await page.route(`**/api/distributions/${DET_ID}/close`, (r) => r.fulfill({ status: 409, json: { error: 'files_pending', message: 'x', params: { count: 3 } } }));
  await page.goto(`/distributions/${DET_ID}`);
  await page.getByRole('button', { name: T.distributions.detail.close.close, exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByLabel(T.distributions.detail.close.closeAnywayReason).fill(lang === 'ar' ? 'فُقد الهاتف' : 'The phone was lost');
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dd-confirm *');
  await snap(page, `distribution-close-files-${lang}-${vp}`, { fullPage: true });
});

forEachLook('distribution-closed-missing', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const state = { closed: true, recipients: DET_RECIPIENTS.items.map((r) => ({ ...r })), sheets: [DET_SHEET] as unknown[], view: { filesPendingCount: 1, filesMissing: [{ collectionId: 'abcdef12-0000-4000-8000-000000000000', kind: 'signature' }, { collectionId: '12345678-0000-4000-8000-000000000000', kind: 'thumbprint' }] } };
  await mockApi(page, withLang(manager, lang), detailRoutes(state));
  await page.goto(`/distributions/${DET_ID}`);
  await expect(page.getByRole('region', { name: T.distributions.detail.close.missingTitle })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dd-missing *');
  await snap(page, `distribution-closed-missing-${lang}-${vp}`, { fullPage: true });
});

// An inline squiggle stands in for the signature and the thumbprint photo (the real ones are short-lived links).
const IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="90"><path d="M10 60 C 40 10, 70 90, 110 40 S 190 20, 230 50" stroke="#02155A" fill="none" stroke-width="3"/></svg>');
forEachLook('review-receipts', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const pair = {
    ...PAIR,
    first: { ...PAIR.first, mode: 'online', receipt: 'signature', clockGap: false, files: { signature: IMG } },
    second: { ...PAIR.second, mode: 'offline', receipt: 'thumbprint', clockGap: true, files: { thumbprint: IMG } },
  };
  await mockApi(page, withLang(managerMe, lang), {
    'GET /api/distribution-review': { items: [{ kind: 'duplicate', id: COL2, distributionId: PAIR.distribution.id, distributionRef: 'DST-GZ-0031', distributionTitle: 'Winter food parcels', householdId: PAIR.household.id, householdRef: 'TP-GZ-00418', headNameAr: 'فاطمة أبو حسن', headNameEn: 'Fatima Abu Hasan', at: '2026-12-12T11:05:00.000Z', reason: null }], nextCursor: null },
    [`GET /api/distribution-review/duplicates/${COL2}`]: pair,
    'GET /api/review': { items: [], nextCursor: null },
  });
  await page.goto('/review?view=distributions');
  await page.getByRole('button', { name: T.review.distributions.decide }).click();
  await expect(page.getByTestId('handover-second').locator('.rv-clock')).toBeVisible();
  await expect(page.locator('.rv-receipt-img')).toHaveCount(2);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rv-handover *');
  await snap(page, `review-receipts-${lang}-${vp}`, { fullPage: true });
});
