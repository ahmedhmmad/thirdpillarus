import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, expectReadsInOrder, forEachLook, snap, withLang } from './visual';

const me = { ...caseWorkerMe, countries: caseWorkerMe.countries.map((c) => ({ ...c, permissions: ['dashboard', 'beneficiaries', 'intake'] })) };
const ROW = { id: 'b1000000-0000-4000-8000-000000000000', refCode: REF, head: { nameAr: LONG_AR_NAME, nameEn: LONG_AR_NAME }, familyType: 'single_mother', dependents: 3, programs: [], zakat: 'needs_review', status: 'pending_review', approvedAt: '2026-12-01T10:00:00Z' };

forEachLook('beneficiaries', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/households': { items: [ROW], nextCursor: null } });
  await page.goto('/beneficiaries');
  await expect(page.locator('.page-header h1')).toHaveText(T.beneficiaries.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.beneficiaries.eyebrow);
  await expect(page.locator('.page-header-actions a')).toHaveText(T.nav.intake);

  // The filter form is a card; the table sits in .table-wrap.
  await expect(page.locator('form.card')).toBeVisible();
  await expect(page.locator('#bn-q')).toHaveCSS('min-block-size', '48px');
  await expect(page.locator('.table-wrap')).toHaveCSS('overflow-x', 'auto');

  const cells = page.locator('.table tbody tr').first().locator('td');
  await expect(cells.first()).toHaveText(REF);
  await expect(cells.first().locator('bdi, [dir="ltr"]').first()).toHaveCSS('direction', 'ltr');
  const approved = page.locator('.table tbody tr').first().locator('td.bn-approved');
  await expect(approved).toHaveText(lang === 'ar' ? '1 ديسمبر 2026' : 'Dec 1, 2026');
  // The date keeps its language's direction and order (day, month, year in Arabic, read right to left), with Latin
  // digits; the column aligns to the end like a number column.
  const date = approved.locator('bdi');
  await expect(date).toHaveCSS('direction', lang === 'ar' ? 'rtl' : 'ltr');
  await expectReadsInOrder(page, date, lang === 'ar' ? ['1', 'ديسمبر', '2026'] : ['Dec', '1', '2026']);
  await expect(approved).toHaveCSS('text-align', 'end');
  await expect(approved).toHaveCSS('white-space', 'nowrap');
  const approvedTh = page.locator('.table thead th').nth(5);
  await expect(approvedTh).toHaveText(T.beneficiaries.col.approved);
  await expect(approvedTh).toHaveCSS('text-align', 'end');
  const nameCell = cells.nth(1);
  const oneLine = await nameCell.locator('a').evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  const box = await nameCell.boundingBox();
  if (vp === 'mobile') expect(box!.height).toBeGreaterThan(oneLine * 1.5);
  const pending = page.locator('.badge.tone-warn');
  await expect(pending).toHaveCount(2);
  await expect(pending.first()).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(pending.last()).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(page.getByTestId('zakat-status')).toHaveText(T.intake.zakat.outcome.needs_review);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge');
  await expectFocusVisible(page, page.locator('#bn-q'));
  await expectFocusVisible(page, page.locator('.table tbody a').first());
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `beneficiaries-${lang}-${vp}`);
});

forEachLook('beneficiaries empty', async ({ page, lang }) => {
  await mockApi(page, withLang(me, lang), { 'GET /api/households': { items: [], nextCursor: null } });
  await page.goto('/beneficiaries');
  await expect(page.locator('.empty')).toBeVisible();
});
