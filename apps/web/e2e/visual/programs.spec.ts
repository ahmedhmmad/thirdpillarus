import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, countries, GZ, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const PROGRAMS = {
  items: [
    { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', code: 'food', nameAr: LONG_AR_NAME, nameEn: 'Food parcels for families with a very long English program name', active: true, countryIds: [GZ] },
    { id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddde', code: 'rent', nameAr: 'إيجار', nameEn: 'Rent', active: false, countryIds: [] },
  ],
  nextCursor: null,
};

forEachLook('programs', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/programs': PROGRAMS, 'GET /api/countries': countries });
  await page.goto('/programs');
  await expect(page.locator('.page-header h1')).toHaveText(T.programs.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);

  // The create form is a card; the table sits in a card inside .table-wrap.
  await expect(page.locator('form.card')).toBeVisible();
  const wrap = page.locator('.card .table-wrap');
  await expect(wrap).toHaveCSS('overflow-x', 'auto');
  const rows = wrap.locator('tbody tr');
  await expect(rows).toHaveCount(2);

  // Name: Arabic and English stacked, each direction auto; code and country codes left to right.
  await expect(rows.first().locator('.pg-name')).toHaveAttribute('dir', 'auto');
  await expect(rows.first().locator('.pg-name-sub')).toHaveAttribute('dir', 'auto');
  await expect(rows.first().locator('td').first().locator('bdi')).toHaveCSS('direction', 'ltr');
  // Status and country badges: running is solid, otherwise muted.
  const T2 = T.programs;
  const gzBadge = rows.first().locator('.pg-countries .badge.tone-solid');
  await expect(gzBadge).toHaveText(`GZ ${T2.running}`);
  await expect(rows.first().locator('.pg-countries .badge.tone-muted')).toHaveText(`EG ${T2.notOffered}`);
  await expect(rows.nth(1).locator('.pg-countries .badge.tone-solid')).toHaveCount(0);
  await expect(rows.nth(1).locator('.pg-countries .badge.tone-muted')).toHaveText([`GZ ${T2.notOffered}`, `EG ${T2.notOffered}`]);
  await expect(rows.nth(1).locator('.badge.tone-muted')).toHaveCount(3);
  await expect(rows.first().locator('.badge.tone-solid').last()).toHaveText(T.common.active);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.programs.createButton, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `programs-${lang}-${vp}`);
});
