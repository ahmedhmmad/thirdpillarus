import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { countries, GZ, mockApi } from '../helpers';
import { DET_ID, DET_RECIPIENTS, DET_SHEET, detailRoutes, distributionRoutes, LIST, manager } from '../distributions-fixtures';
import { expectContrast } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

/** Roles decision (2026-12-21): System Admin sees distributions view only; Case Worker sees programs view only. */
const sysAdmin = {
  ...manager, id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'admin@example.org', name_en: 'Admin', name_ar: 'مدير', isSystemAdmin: true,
  countries: manager.countries.map((c) => ({ ...c, roles: ['system_admin'], permissions: ['dashboard', 'beneficiaries', 'records', 'distributions_view', 'programs', 'audit'] })),
};
const worker = {
  id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', email: 'cw@example.org', name_ar: 'أمل', name_en: 'Amal', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: ['dashboard', 'intake', 'beneficiaries', 'records', 'records_edit', 'distributions', 'assistance_log', 'programs_view'] }],
};
const PROGRAMS = {
  items: [
    { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', code: 'orphan_sponsorship', nameAr: 'كفالة أيتام', nameEn: 'Orphan Sponsorship', active: true, oneOff: false, chooseChildren: true, extraCashDetails: false, countryIds: [GZ] },
    { id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddde', code: 'general_cash', nameAr: 'مساعدة نقدية عامة', nameEn: 'General Cash', active: true, oneOff: true, chooseChildren: false, extraCashDetails: true, countryIds: [GZ] },
  ],
  nextCursor: null,
};

forEachLook('distributions-list-view-only', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(sysAdmin, lang), { ...distributionRoutes, 'GET /api/distributions': LIST });
  await page.goto('/distributions');
  await expect(page.locator('.page-header h1')).toHaveText(T.distributions.list.title);
  await expect(page.getByRole('link', { name: T.distributions.list.new })).toHaveCount(0);
  await expect(page.getByRole('link', { name: T.distributions.list.locations })).toHaveCount(0);
  await expect(page.locator('.dl-attach')).toHaveCount(0);
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await snap(page, `distributions-list-view-only-${lang}-${vp}`, { fullPage: true });
});

forEachLook('distribution-detail-view-only', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(sysAdmin, lang), detailRoutes({ closed: false, recipients: DET_RECIPIENTS.items, sheets: [DET_SHEET] }));
  await page.goto(`/distributions/${DET_ID}`);
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('.dd-hero-side')).toContainText(T.distributions.detail.viewOnly);
  // No create, edit, mark, print or close control: only viewing a signed list stays.
  for (const name of [T.distributions.detail.edit, T.distributions.detail.scan, T.distributions.detail.recipients.add, T.distributions.detail.close.close, T.distributions.detail.sheets.remove]) {
    await expect(page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true }))).toHaveCount(0);
  }
  await expect(page.locator('.dd-recipient button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: T.distributions.detail.sheets.view, exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dd-hero *, .dd-card *:not(.dl-sr)');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `distribution-detail-view-only-${lang}-${vp}`, { fullPage: true });
});

forEachLook('programs-view-only', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(worker, lang), { 'GET /api/programs': PROGRAMS, 'GET /api/countries': countries });
  await page.goto('/programs');
  await expect(page.locator('.page-header h1')).toHaveText(T.programs.title);
  await expect(page.locator('.pg-view-only')).toHaveText(T.programs.viewOnly);
  await expect(page.locator('form.pg-create')).toHaveCount(0);
  await expect(page.locator('.pg-table input, .pg-table select, .pg-table button')).toHaveCount(0);
  await expect(page.locator('.pg-table tbody tr')).toHaveCount(2);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `programs-view-only-${lang}-${vp}`, { fullPage: true });
});
