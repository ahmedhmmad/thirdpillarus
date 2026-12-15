import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, financeMe, mockApi } from '../helpers';
import { LOCATIONS } from '../partners-fixtures';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const manager = { ...financeMe, name_en: 'Manager', countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'locations', 'distributions'] }] };

forEachLook('locations', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const items = [{ ...LOCATIONS.items[0]!, name: LONG_AR_NAME }, ...LOCATIONS.items.slice(1)];
  await mockApi(page, withLang(manager, lang), { 'GET /api/locations': { items, nextCursor: null } });
  await page.goto('/locations');
  await expect(page.locator('.page-header h1')).toHaveText(T.locations.title);
  await page.getByRole('button', { name: T.locations.new }).click();
  await page.getByLabel(T.locations.mapLink).fill('https://example.com/nope');
  await expect(page.locator('.lc-row')).toHaveCount(3);
  await expect(page.locator('.lc-hint')).toHaveText(T.locations.mapNoteBad);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.lc-row *, .lc-form *, .badge');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.common.cancel, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `locations-${lang}-${vp}`, { fullPage: true });
});
