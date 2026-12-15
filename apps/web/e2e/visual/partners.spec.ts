import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, EG, mockApi } from '../helpers';
import { partnerRoutes } from '../partners-fixtures';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const manager = { ...adminMe, countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'partners', 'distributions', 'records'] }] };

forEachLook('partners', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(manager, lang), partnerRoutes);
  await page.goto('/partners');
  await expect(page.locator('.page-header h1')).toHaveText(T.partners.title);
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.locator('.pt-doc')).toHaveCount(3);
  await page.locator('.pt-card').last().scrollIntoViewIfNeeded();
  await expect(page.locator('.pt-kpi')).toHaveCount(5);
  await expect(page.locator('.pt-dists tbody tr')).toHaveCount(2);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.pt-card *, .pt-tabs *, .badge');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.partners.save, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `partners-${lang}-${vp}`, { fullPage: true });
});
