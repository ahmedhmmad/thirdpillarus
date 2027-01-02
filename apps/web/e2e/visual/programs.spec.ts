import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, countries, EG, GZ, mockApi } from '../helpers';
import { allRules, catalogue } from '../program-fixtures';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const me = { ...adminMe, countries: [[GZ, 'GZ'], [EG, 'EG']].map(([countryId, code]) => ({ countryId, code, roles: ['system_admin'], permissions: [...adminMe.countries[0]!.permissions, 'tags'] })) };

forEachLook('programs', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/programs': catalogue, 'GET /api/programs/rules': allRules, 'GET /api/countries': countries });
  await page.goto(`/programs?in=${GZ}`);
  await expect(page.locator('.page-header h1')).toHaveText(T.programs.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);
  const wrap = page.locator('.card .table-wrap');
  await expect(wrap).toHaveCSS('overflow-x', 'auto');
  const rows = wrap.locator('tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.first().locator('.pg-name')).toHaveAttribute('dir', 'auto');
  await expect(rows.first().locator('.pg-name-sub')).toHaveText(T.programs.categories.sponsorship);
  await expect(rows.first().locator('.pg-rule')).toHaveCount(2);
  await expect(rows.first().locator('.pg-partners')).toContainText('Masjid Al-Noor');
  await expect(rows.nth(3).locator('.badge.tone-warn')).toHaveText(T.programs.statuses.draft);
  await expect(rows.first().getByRole('link')).toHaveAttribute('href', `/program-settings?in=${GZ}&program=${catalogue.items[0]!.id}`);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge, .pg-rule');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.locator('.page-header .btn-link.primary'));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `programs-${lang}-${vp}`, { fullPage: true });

  // The other country has its own list.
  await page.locator('.pg-pills .pill').nth(1).click();
  await expect(rows).toHaveCount(1);
});
