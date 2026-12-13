import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const B = 'f0000000-0000-4000-8000-000000000001';
const HH = 'a1111111-1111-4111-8111-111111111111';
const me = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cm@example.org', name_ar: 'مدير', name_en: 'Manager', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'records', 'approve_applications'] }],
};
const progress = (over = {}) => ({ total: 3, ok: 0, error: 1, duplicate: 2, skipped: 0, imported: 0, ...over });
const view = (over: Record<string, unknown> = {}) => ({ id: B, fileName: 'f.csv', status: 'uploaded', rowCount: 3, commitRequested: false, summary: null, progress: progress(), report: { ok: 0, errors: [], duplicates: [] }, createdAt: '2026-12-11T00:00:00Z', ...over });
const CSV = 'household,name_en,dob,head\nH1,Sara,2000-01-01,yes\nH1,Omar,2010-01-01,no\nH2,Lina,1990-01-01,yes\n';

forEachLook('import', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), {
    'POST /api/imports': view(),
    [`POST /api/imports/${B}/validate`]: view({
      status: 'validated',
      report: { ok: 0, errors: [{ row: 3, messages: ['dob_invalid', 'program_unknown:food'] }], duplicates: [{ row: 2, matchedOn: 'id', householdId: HH, refCode: 'TP-EG-00042' }, { row: 4, matchedOn: 'name_dob', otherRow: 2 }] },
    }),
  });
  await page.goto('/import');
  await expect(page.locator('.page-header h1')).toHaveText(T.import.title);
  await page.getByLabel(/CSV/).setInputFiles({ name: 'families.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });

  // The column mapping is a table with a select per field.
  const mapping = page.locator('form.card table.table');
  await expect(mapping).toBeVisible();
  await expect(mapping.locator('tbody select').first()).toHaveCSS('min-block-size', '44px');
  await page.getByRole('button', { name: T.import.upload, exact: true }).click();
  await page.getByRole('button', { name: T.import.validate }).click();

  // The report: error rows are error notices; duplicates are a table with LTR row numbers.
  const errors = page.getByTestId('report-errors');
  await expect(errors.locator('.notice.error')).toHaveCount(1);
  const dups = page.getByTestId('report-duplicates');
  await expect(dups.locator('table.table tbody tr')).toHaveCount(2);
  await expect(dups.locator('tbody tr').first().locator('th bdi')).toHaveCSS('direction', 'ltr');
  // Commit is the primary button (disabled here: the file has errors).
  const commit = page.getByRole('button', { name: T.import.commit });
  await expect(commit).toBeDisabled();
  await expect(commit).toHaveCSS('background-color', 'rgb(2, 21, 90)');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card h3, .badge, .table td');
  await expectFocusVisible(page, page.getByRole('button', { name: T.import.validate }));
  await expectFocusVisible(page, page.getByTestId('report-duplicates').getByRole('link').first());
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `import-report-${lang}-${vp}`, { fullPage: true });
});
