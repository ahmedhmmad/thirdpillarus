import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from '../helpers';
import { DET_ID, DET_RECIPIENTS, DET_SHEET, detailRoutes, manager } from '../distributions-fixtures';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const CHECKS = '.dd-hero *, .dd-card *:not(.dl-sr), .badge';

async function open(page: import('@playwright/test').Page, lang: 'en' | 'ar', closed: boolean) {
  const recipients = DET_RECIPIENTS.items.map((r, i) => (i === 1 ? { ...r, name: LONG_AR_NAME } : { ...r }));
  await mockApi(page, withLang(manager, lang), detailRoutes({ closed, recipients, sheets: closed ? [] : [DET_SHEET] }));
  await page.goto(`/distributions/${DET_ID}`);
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('.dd-recipient')).toHaveCount(4);
  await expect(page.locator('.dd-funding')).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, CHECKS);
  await expectContrast(page, 'main.app-main *');
}

forEachLook('distribution-detail-live', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await open(page, lang, false);
  await expect(page.locator('.dd-eyebrow')).toContainText(T.distributions.detail.eyebrow.live);
  await expectFocusVisible(page, page.getByRole('button', { name: T.distributions.detail.close.close, exact: true }));
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); }); // the sidebar is sticky: start from the top
  await snap(page, `distribution-detail-live-${lang}-${vp}`, { fullPage: true });
});

forEachLook('distribution-detail-closed', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await open(page, lang, true);
  await expect(page.locator('.dd-alert')).toContainText(T.distributions.detail.close.alert);
  await snap(page, `distribution-detail-closed-${lang}-${vp}`, { fullPage: true });
});

forEachLook('distribution-detail-emergency', async ({ page, lang, vp }) => {
  const T = ((lang === 'ar' ? ar : en) as typeof en).distributions;
  const recipients = DET_RECIPIENTS.items.map((r) => ({ ...r, status: 'waiting', collection: null }));
  const location = { id: 'f1000000-0000-4000-8000-0000000000a1', name: 'Al-Zahra school', address: '12 Main St, Nasr City', directions: 'Gate 2', mapUrl: 'https://maps.google.com/?q=1,2' };
  await mockApi(page, withLang(manager, lang), detailRoutes({ closed: false, recipients, sheets: [DET_SHEET], view: { location } }));
  await page.goto(`/distributions/${DET_ID}`);
  await page.getByRole('button', { name: T.detail.emergency.open }).click();
  const panel = page.getByRole('region', { name: T.detail.emergency.title });
  await panel.getByLabel(T.detail.emergency.reason).fill(lang === 'ar' ? 'أُغلقت القاعة اليوم' : 'The hall is closed today');
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dd-hero *, .dd-emergency *:not(.dl-sr)');
  await expectContrast(page, 'main.app-main *');
  await page.mouse.move(0, 0);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  await snap(page, `distribution-detail-emergency-${lang}-${vp}`, { fullPage: true });
});
