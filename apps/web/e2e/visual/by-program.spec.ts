import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const me = { ...caseWorkerMe, countries: caseWorkerMe.countries.map((c) => ({ ...c, permissions: ['dashboard', 'beneficiaries', 'export'] })) };
const COUNTRY = me.countries[0]!.countryId;
const P1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROGRAMS = { items: [{ id: P1, code: 'food', nameAr: 'طرود غذائية', nameEn: 'Food parcels', active: true, countryIds: [COUNTRY], settings: [{ countryId: COUNTRY, frequency: 'quarterly', amount: { amount: '900.00', currency: 'EGP' }, slots: null, startMonth: null, endMonth: null }] }], nextCursor: null };
const row = (n: number, status: string, name: string, over: Record<string, unknown> = {}) => ({ householdId: `a${n}000000-0000-4000-8000-000000000000`, familyId: `FAM-00${n}`, name, covers: 3 + n, status, enrolledOn: '2026-11-02', lastAidOn: n === 1 ? '2026-12-01' : null, caseWorker: 'Amal Haddad', ...over });
const VIEW = {
  program: { id: P1, nameEn: 'Food parcels', nameAr: 'طرود غذائية', activeCount: 2 },
  rows: [row(1, 'active', LONG_AR_NAME), row(2, 'active', 'Samir Odeh'), row(3, 'waiting_list', 'Layla Nasser'), row(4, 'completed', 'Omar Khatib'), row(5, 'ended', 'Huda Saleh', { caseWorker: null })],
};

forEachLook('by program', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/programs': PROGRAMS, [`GET /api/programs/${P1}/members`]: VIEW });
  await page.goto('/beneficiaries/by-program');
  await expect(page.locator('.page-header h1')).toHaveText(T.beneficiaries.title);
  await expect(page.locator('.bp-name')).toHaveText(lang === 'ar' ? 'طرود غذائية' : 'Food parcels');
  await expect(page.locator('.bp-count')).toHaveText(lang === 'ar' ? /^كل 3 أشهر · .*900.* · مصر$/ : /^Every 3 months · .*900.* · Egypt$/);
  await expect(page.locator('.bp-chips .pill')).toHaveCount(5);
  await expect(page.locator('.bp-chips .pill[aria-pressed="true"]')).toHaveText(T.byProgram.all);
  await expect(page.getByRole('button', { name: T.byProgram.csv })).toBeVisible();
  await expect(page.locator('.table tbody tr')).toHaveCount(5);
  await expect(page.locator('.table .badge.tone-warn')).toHaveText(T.byProgram.status.waiting_list);
  await expect(page.locator('.table-wrap')).toHaveCSS('overflow-x', 'auto');
  // The tab row carries the new tab, current here.
  await expect(page.locator('a[aria-current="page"]', { hasText: T.nav.byProgram })).toBeVisible();

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge');
  await expectFocusVisible(page, page.locator('.bp-chips .pill').first());
  await expectFocusVisible(page, page.locator('.table tbody a').first());
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `by-program-${lang}-${vp}`);
});

forEachLook('by program empty', async ({ page, lang }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/programs': PROGRAMS, [`GET /api/programs/${P1}/members`]: { ...VIEW, rows: [] } });
  await page.goto('/beneficiaries/by-program');
  await expect(page.locator('.empty')).toHaveText(T.byProgram.empty);
});
