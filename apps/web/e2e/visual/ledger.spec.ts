import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { counters, FATIMA, holder, holders, journal, ledgerMe } from '../ledger-fixtures';
import { mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The mockup's state (WakalahLedger.dc.html): the four key figures and the Authorizations table, then Fatima's ledger.
const api = () => ({
  'GET /api/ledger/holders': (req: { url(): string }) => (new URL(req.url()).searchParams.get('personId') ? { items: [holder(FATIMA)], nextCursor: null } : holders),
  'GET /api/ledger/counters': counters,
  [`GET /api/ledger/persons/${FATIMA}/journal`]: journal,
});

forEachLook('ledger', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const L = T.ledger;
  await mockApi(page, withLang(ledgerMe, lang), api());
  await page.goto('/ledger');
  await expect(page.locator('.page-header .eyebrow')).toHaveText(L.eyebrow);
  await expect(page.locator('.page-header h1')).toHaveText(L.title);
  await expect(page.getByRole('navigation', { name: T.nav.mainLabel }).getByRole('link', { name: T.nav.ledger })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('tbody tr')).toHaveCount(5);

  // Key figures: white cards with a 1 px border, the value in navy at the tile size.
  const kpi = page.getByTestId('kpi-held');
  await expect(kpi).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(kpi).toHaveCSS('border-top-width', '1px');
  await expect(kpi.locator('.lg-kpi-value')).toHaveCSS('color', 'rgb(2, 21, 90)');
  await expect(kpi.locator('.lg-kpi-value')).toHaveCSS('font-size', '28px');
  // Status chips: Active is navy with cream text, Expires soon is the warm tone, Missing is the red tone.
  const chip = (row: number) => page.locator('tbody tr').nth(row).locator('.badge:not(.tone-tag)');
  await expect(chip(0)).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(chip(2)).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(chip(3)).toHaveCSS('background-color', 'rgb(251, 227, 222)');
  // A revoked row says when: "Revoked <date>" in Valid until.
  await expect(page.locator('tbody tr').nth(4).locator('.lg-until')).toContainText(lang === 'ar' ? 'أُلغيت' : 'Revoked 02 Mar 2026');
  // The held balance is the last column, aligned to the inline end.
  await expect(page.locator('tbody tr').first().locator('td').last()).toHaveCSS('text-align', 'end');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.lg-page *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('link', { name: 'Fatima Abu Hasan' }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `ledger-${lang}-${vp}`, { fullPage: true });
});

forEachLook('ledger-person', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const L = T.ledger;
  await mockApi(page, withLang(ledgerMe, lang), api());
  await page.goto(`/ledger/${FATIMA}`);
  await expect(page.locator('.page-header h1')).toHaveText(L.title);
  await expect(page.getByTestId('ledger-row')).toHaveCount(4);

  // The ledger card is the emphasis card: 2 px navy border; the balance is the big navy figure.
  const card = page.getByTestId('person-ledger');
  await expect(card).toHaveCSS('border-top-width', '2px');
  await expect(card).toHaveCSS('border-top-color', 'rgb(2, 21, 90)');
  await expect(page.locator('.lg-balance-figure').first()).toHaveCSS('font-size', '28px');
  await expect(page.locator('.lg-balance-figure').first()).toContainText('324.00 USD');
  // Spend is the navy primary button; revoke is the red-outlined one.
  await expect(page.getByRole('button', { name: L.action.spend })).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(page.getByRole('button', { name: L.action.revoke })).toHaveCSS('border-top-color', 'rgb(122, 36, 20)');
  await expect(page.getByRole('button', { name: L.action.revoke })).toHaveCSS('color', 'rgb(122, 36, 20)');
  // Money in and out in their own columns; the last balance is 324.
  await expect(page.getByTestId('ledger-row').last().locator('td').nth(5)).toContainText('324.00 USD');

  // With a form open the panel takes the emphasis border too.
  await page.getByRole('button', { name: L.action.receipt }).click();
  await expect(page.getByTestId('receipt-panel')).toHaveCSS('border-top-width', '2px');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.lg-page *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByTestId('receipt-panel').getByRole('button', { name: L.receipt.submit, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `ledger-person-${lang}-${vp}`, { fullPage: true });
});
