import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, EG, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, expectReadsInOrder, forEachLook, snap, withLang } from './visual';

const me = { ...caseWorkerMe, countries: caseWorkerMe.countries.map((c) => ({ ...c, permissions: ['dashboard', 'beneficiaries', 'intake'] })) };
const ROW = { id: 'b1000000-0000-4000-8000-000000000000', refCode: REF, head: { nameAr: LONG_AR_NAME, nameEn: LONG_AR_NAME }, familyType: 'single_mother', dependents: 3, programs: [], zakat: 'needs_review', status: 'pending_review', approvedAt: '2026-12-01T10:00:00Z', approvedOn: '2026-12-01', caseWorker: { id: 'c1111111-1111-4111-8111-111111111111', nameEn: 'Amina Rahman', nameAr: 'أمينة رحمن' } };
const WORKERS = [{ ...ROW.caseWorker, families: 1, eligible: true }, { id: 'c2222222-2222-4222-8222-222222222222', nameEn: LONG_AR_NAME, nameAr: LONG_AR_NAME, families: 12, eligible: false }];

forEachLook('beneficiaries', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/households': { items: [ROW], nextCursor: null } });
  await page.goto('/beneficiaries');
  await expect(page.locator('.page-header h1')).toHaveText(T.beneficiaries.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.beneficiaries.eyebrowIn.replace('{country}', lang === 'ar' ? 'مصر' : 'Egypt'));
  await expect(page.locator('.page-header-actions a')).toHaveText(T.beneficiaries.newIntake);

  // The filter form is a card; the table sits in .table-wrap.
  await expect(page.locator('form.card')).toBeVisible();
  await expect(page.locator('#bn-q')).toHaveCSS('min-block-size', '44px');
  await expect(page.locator('.table-wrap')).toHaveCSS('overflow-x', 'auto');

  const cells = page.locator('.table tbody tr').first().locator('td');
  await expect(cells.first()).toHaveText(REF);
  await expect(cells.first().locator('bdi, [dir="ltr"]').first()).toHaveCSS('direction', 'ltr');
  const approved = page.locator('.table tbody tr').first().locator('td.bn-date').last();
  await expect(approved).toHaveText(lang === 'ar' ? '1 ديسمبر 2026' : '01 Dec 2026');
  // The date keeps its language's direction and order (day, month, year in Arabic, read right to left), with Latin
  // digits, on one line.
  const date = approved.locator('bdi');
  await expect(date).toHaveCSS('direction', lang === 'ar' ? 'rtl' : 'ltr');
  await expectReadsInOrder(page, date, lang === 'ar' ? ['1', 'ديسمبر', '2026'] : ['01', 'Dec', '2026']);
  await expect(approved).toHaveCSS('white-space', 'nowrap');
  await expect(page.locator('.table thead th').nth(7)).toHaveText(T.beneficiaries.col.approved);
  await expect(page.locator('.table thead th').nth(8)).toHaveText(T.beneficiaries.worker.label);
  await expect(cells.nth(8)).toHaveText(lang === 'ar' ? 'أمينة رحمن' : 'Amina Rahman');
  await expect(page.locator('.bn-assign')).toHaveCount(0);
  const nameCell = cells.nth(1);
  const oneLine = await nameCell.locator('a').evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  const box = await nameCell.boundingBox();
  if (vp === 'mobile') expect(box!.height).toBeGreaterThan(oneLine * 1.5);
  const pending = page.locator('.badge.tone-warn');
  await expect(pending).toHaveCount(2);
  await expect(pending.first()).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(pending.last()).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(page.getByTestId('zakat-status')).toHaveText(T.beneficiaries.zakat.short.needs_review);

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

// Assigning families to a case worker: the bar above the list, and the box that leads each row (no mockup; the list's own styles).
forEachLook('beneficiaries assign', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const approver = { ...me, countries: me.countries.map((c) => ({ ...c, permissions: [...c.permissions, 'approve_applications'] })) };
  await mockApi(page, withLang(approver, lang), {
    'GET /api/households': { items: [{ ...ROW, countryId: EG }, { ...ROW, countryId: EG, id: 'b2000000-0000-4000-8000-000000000000', caseWorker: null }], nextCursor: null },
    'GET /api/households/summary': { adults: 2, dependents: 6, total: 2 },
    'GET /api/households/case-workers': WORKERS,
  });
  await page.goto(`/beneficiaries?worker=${WORKERS[1]!.id}`);
  const bar = page.locator('.bn-assign');
  await expect(bar.getByRole('button', { name: T.beneficiaries.worker.selectAll.replace('{count}', '2') })).toBeVisible();
  await page.locator('.bn-table tbody input[type="checkbox"]').first().check();
  await expect(bar).toContainText(T.beneficiaries.worker.selected.replace('{count}', '1'));
  await expect(bar.getByLabel(T.beneficiaries.worker.assignTo).locator('option')).toHaveCount(3);
  await expectFocusVisible(page, bar.locator('select'));
  if (vp === 'desktop') {
    const { scroll, client } = await page.locator('.bn-list .table-wrap').evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }));
    expect(scroll, 'every column is in view on a desktop').toBeLessThanOrEqual(client);
  }
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge, .bn-assign *');
  await expectContrast(page, 'main.app-main *');
  const box = (await bar.locator('select').boundingBox())!;
  expect(box.x, 'the select starts inside the page').toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, 'the select ends inside the page').toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `beneficiaries-assign-${lang}-${vp}`, { fullPage: true });
});
