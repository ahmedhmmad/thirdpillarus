import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from '../helpers';
import { distributionRoutes, HH_NOT, manager, NEW_ID, PROG_ORPHAN, VIEW_PENDING } from '../distributions-fixtures';
import { LOC_A } from '../partners-fixtures';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const CHECKS = '.dl-section *, .dl-summary *, .dl-after *, .badge';

forEachLook('distribution-new', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(manager, lang), distributionRoutes);
  await page.goto('/distributions/new');
  await expect(page.locator('.page-header h1')).toHaveText(T.distributions.form.newTitle);
  await page.getByLabel(T.distributions.form.programRequired).selectOption(PROG_ORPHAN.id);
  await page.getByLabel(T.distributions.form.date).fill('2026-12-20');
  await page.getByLabel(T.distributions.form.status, { exact: true }).selectOption('scheduled');
  await page.getByRole('button', { name: T.distributions.kinds.blankets }).click();
  await page.locator('#dl-amount-cash').fill('150');
  await page.locator('#dl-amount-blankets').fill('20');
  await page.getByRole('button', { name: new RegExp(LOC_A.name) }).click();
  await page.getByLabel(T.distributions.form.searchFamilies).fill('a');
  await page.getByRole('button', { name: new RegExp(`${T.distributions.form.add} · ${lang === 'ar' ? 'عائشة' : 'Aisha'}`) }).click();
  await expect(page.locator('.dl-summary [role="alert"]')).toHaveCount(0);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, CHECKS);
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.distributions.form.create, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `distribution-new-${lang}-${vp}`, { fullPage: true });
});

forEachLook('distribution-edit', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(manager, lang), {
    ...distributionRoutes,
    [`GET /api/distributions/${NEW_ID}`]: { ...VIEW_PENDING, status: 'scheduled', recipientsTotal: 2 },
    [`GET /api/distributions/${NEW_ID}/recipients`]: {
      items: [
        { id: 'r1', householdRef: 'TP-EG-00142', name: 'Mona Khalil', size: 4, status: 'waiting', fund: 'zakat' },
        { id: 'r2', householdRef: HH_NOT.refCode, name: 'Aisha Farouk', size: 3, status: 'waiting', fund: 'sadaqah' },
      ],
      nextCursor: null,
    },
  });
  await page.goto(`/distributions/${NEW_ID}/edit`);
  await expect(page.locator('.page-header h1')).toHaveText(T.distributions.form.editTitle);
  await expect(page.locator('.dl-fam')).toHaveCount(2);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, CHECKS);
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.distributions.form.saveChanges, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `distribution-edit-${lang}-${vp}`, { fullPage: true });
});
