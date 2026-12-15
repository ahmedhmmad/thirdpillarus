import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from '../helpers';
import { distributionRoutes, LIST, manager } from '../distributions-fixtures';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

forEachLook('distributions-list', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const items = [{ ...LIST.items[0]!, title: LONG_AR_NAME }, ...LIST.items.slice(1)];
  await mockApi(page, withLang(manager, lang), { ...distributionRoutes, 'GET /api/distributions': { items, nextCursor: null } });
  await page.goto('/distributions');
  await expect(page.locator('.page-header h1')).toHaveText(T.distributions.list.title);
  await expect(page.locator('.dl-row')).toHaveCount(5);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dl-card *:not(.dl-sr), .dl-tools *, .badge');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: new RegExp(`^${T.distributions.list.filter.all}`) }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `distributions-list-${lang}-${vp}`, { fullPage: true });
});
