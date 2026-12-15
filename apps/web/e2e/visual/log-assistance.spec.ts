import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { H1, household, LOGGER, logMe, money, ONE_OFF, P1, programsList } from '../assistance-fixtures';
import { householdDistributions } from '../distribution-review-fixtures';
import { mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectInlineOrder, expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The mockup shows all three modes, so this user may open distributions.
const distMe = { ...logMe, countries: [{ ...logMe.countries[0]!, permissions: [...LOGGER, 'distributions'] }] };
// The mockup's state (LogAssistance.dc.html): Fatima chosen, a one-time program picked, 500.00 ILS at 1 USD = 3.70 ILS,
// her year card and last events, and the duplicate check from an earlier parcel.
const check = {
  zakat: 'ok', rate: { usdPerUnit: '0.2702702703', stale: false }, blocking: [],
  duplicate: { id: 'e0', eventDate: '2026-11-26', amount: '555.00', currency: 'ILS', programId: ONE_OFF, type: 'monthly_cash' },
};

forEachLook('log-assistance', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const A = T.assistance;
  await mockApi(page, withLang(distMe, lang), {
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}`]: household,
    'GET /api/programs': programsList,
    'GET /api/assistance-events/check': check,
  });
  await page.goto(`/assistance/new?personId=${P1}`);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(A.eyebrow);
  await expect(page.locator('.page-header h1')).toHaveText(A.title);
  // The sidebar marks Log assistance as the current item.
  await expect(page.getByRole('navigation', { name: T.nav.mainLabel }).getByRole('link', { name: T.nav.logAssistance })).toHaveAttribute('aria-current', 'page');

  await page.getByLabel(lang === 'ar' ? programsList.items[0]!.nameAr : programsList.items[0]!.nameEn).check();
  await page.getByLabel(A.type).selectOption('monthly_cash');
  await page.getByLabel(A.amount, { exact: true }).fill('500.00');
  await page.getByLabel(A.method).selectOption('mobile_wallet');
  await expect(page.getByTestId('usd-equivalent')).toContainText('$135.14');

  // Who received it: the chosen family is an emphasis card (2 px navy) on the soft info tone.
  const selected = page.getByTestId('selected-household');
  await expect(selected).toHaveCSS('border-top-width', '2px');
  await expect(selected).toHaveCSS('border-top-color', 'rgb(2, 21, 90)');
  await expect(selected).toHaveCSS('background-color', 'rgb(243, 245, 251)');
  await expect(selected.locator('bdi')).toHaveCSS('direction', 'ltr');
  // Mode pills: One-off is pressed (navy), Monthly program is not.
  await expect(page.getByRole('button', { name: A.mode.oneOff })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: A.mode.oneOff })).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  // The checked program box has the 2 px navy border.
  await expect(page.locator('.la-program').first()).toHaveCSS('border-top-width', '2px');

  // Aside: the navy year card, last events, the duplicate check in the warn tone.
  const year = page.getByTestId('year-card');
  await expect(year).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(year.locator('.la-year-figure')).toHaveText('$1,860.00');
  await expect(year.locator('.la-year-figure')).toHaveCSS('font-size', '34px');
  await expect(page.locator('.la-recent li')).toHaveCount(2);
  const dup = page.getByTestId('duplicate-notice');
  await expect(dup).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(dup.locator('.la-dup-title')).toHaveText(A.duplicateTitle);
  await expect(page.getByLabel(A.duplicateReason)).toBeVisible();

  // Desktop: the form at the inline start, the aside beside it at the inline end. Phone: the aside below the form.
  if (vp === 'desktop') await expectInlineOrder(page, page.locator('.la-form'), page.locator('.la-aside'));
  else expect((await page.locator('.la-aside').boundingBox())!.y).toBeGreaterThan((await page.locator('.la-form').boundingBox())!.y);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.la-page *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: A.save, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `log-assistance-${lang}-${vp}`, { fullPage: true });
});

// The linked mode (LogAssistance.dc.html "From a distribution"): the distributions this family is waiting on as choice cards, what the
// distribution fixes under "Set by the distribution", then the identity confirmation. Today is the fixed clock's day in Gaza.
forEachLook('log-assistance-distribution', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const A = T.assistance;
  await mockApi(page, withLang(distMe, lang), {
    [`GET /api/persons/${P1}/money`]: money(),
    [`GET /api/households/${H1}`]: household,
    [`GET /api/households/${H1}/distributions`]: householdDistributions('2026-12-12'),
    'GET /api/programs': programsList,
  });
  await page.goto(`/assistance/new?personId=${P1}`);
  await expect(page.locator('.page-header h1')).toHaveText(A.title);
  const pill = page.getByRole('button', { name: A.mode.distribution });
  await pill.click();
  await expect(pill).toHaveAttribute('aria-pressed', 'true');
  await expect(pill).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(page.locator('.la-dist')).toHaveCount(2);
  // The chosen distribution has the 2 px navy border, as the program boxes do; the other keeps the 1 px line.
  await expect(page.locator('.la-dist').first()).toHaveCSS('border-top-width', '2px');
  await expect(page.locator('.la-dist').first()).toHaveCSS('border-top-color', 'rgb(2, 21, 90)');
  await expect(page.locator('.la-dist').nth(1)).toHaveCSS('border-top-width', '1px');
  const locked = page.getByTestId('distribution-locked');
  await expect(locked).toContainText(A.dist.locked);
  await expect(locked).toContainText('165.00 ILS');
  await expect(locked.locator('bdi').first()).toHaveCSS('direction', 'ltr');
  await expect(page.getByTestId('no-distributions')).toHaveCount(0);

  if (vp === 'desktop') await expectInlineOrder(page, page.locator('.la-form'), page.locator('.la-aside'));
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.la-page *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByLabel(A.dist.identity));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `log-assistance-distribution-${lang}-${vp}`, { fullPage: true });
});
