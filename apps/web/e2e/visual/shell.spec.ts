import { expect, test, type Locator, type Page } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, caseWorkerMe, financeMe, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectInlineOrder, expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang, type Vp } from './visual';

const NAVY = 'rgb(2, 21, 90)';
const GOLD = 'rgb(239, 211, 176)';

const sidebarOf = (page: Page) => page.locator('.sidebar');
const mainOf = (page: Page) => page.locator('main.app-main');
const mainNav = (page: Page, T: typeof en) => page.getByRole('navigation', { name: T.nav.mainLabel, exact: true });

/**
 * Desktop: sidebar at the inline start, main beside it. Phones: the sidebar sits above main.
 * `pageOverflow: false` skips the whole-page check where the screen's own content is not restyled yet (its task checks it).
 */
async function expectLayout(page: Page, vp: Vp, { pageOverflow = true } = {}): Promise<void> {
  const sidebar = sidebarOf(page);
  const main = mainOf(page);
  await expect(sidebar).toHaveCSS('background-color', NAVY);
  if (vp === 'desktop') {
    await expectInlineOrder(page, sidebar, main);
  } else {
    const s = (await sidebar.boundingBox())!;
    const m = (await main.boundingBox())!;
    expect(s.y + s.height, 'the sidebar ends above main').toBeLessThanOrEqual(m.y + 1);
  }
  await expectFits(page, sidebar);
  if (pageOverflow) await expectNoPageOverflow(page);
}

/** The element lies inside the viewport's width and does not overflow itself. */
async function expectFits(page: Page, el: Locator): Promise<void> {
  const vw = page.viewportSize()!.width;
  const box = (await el.boundingBox())!;
  expect(box.x, 'starts inside the viewport').toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, 'ends inside the viewport').toBeLessThanOrEqual(vw + 0.5);
  const { scroll, client } = await el.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }));
  expect(scroll, 'no overflow inside').toBeLessThanOrEqual(client);
}

/** Reloads the page under a different signed-in user. */
async function signInAs(page: Page, me: unknown, extra: Record<string, unknown> = {}): Promise<void> {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, me, extra);
}

forEachLook('shell', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;

  // --- The admin on Home: layout, sidebar items, user block, bell count, chevrons, focus.
  await signInAs(page, withLang({ ...adminMe, name_ar: LONG_AR_NAME }, lang), { 'GET /api/notifications': { items: [], unread: 3 } });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.locator('.page-header h1')).toHaveText(T.home.welcome.replace('{name}', T.app.name));
  await expectLayout(page, vp);

  const nav = mainNav(page, T);
  await expect(nav.getByRole('link')).toHaveText([T.nav.home, T.nav.programs, T.nav.admin]);
  await expect(nav.getByRole('link', { name: T.nav.home, exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.sidebar img')).toHaveAttribute('src', '/brand/logo-352.webp');

  await expect(page.locator('.badge.count')).toHaveText('3');
  await expect(page.getByTestId('bell-count')).toHaveText('3');

  const chevron = await page.locator('.chevron').first().evaluate((e) => getComputedStyle(e).transform);
  expect(chevron).toBe(lang === 'ar' ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none');

  // A long Arabic name wraps inside the user block: nothing clipped, nothing wider than the sidebar.
  const name = page.locator('.sidebar-user-name');
  await expect(name).toHaveText(lang === 'ar' ? LONG_AR_NAME : adminMe.name_en);
  const nameBox = (await name.boundingBox())!;
  const sideBox = (await sidebarOf(page).boundingBox())!;
  expect(nameBox.width).toBeLessThanOrEqual(sideBox.width);
  await expectNoClippedText(page, '.sidebar *');
  await expectContrast(page, '.sidebar *, main.app-main *');

  const homeLink = nav.getByRole('link', { name: T.nav.home, exact: true });
  await expectFocusVisible(page, homeLink);
  await expect(homeLink).toHaveCSS('outline-color', GOLD);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `shell-home-${lang}-${vp}`);

  // --- An admin page: the admin row shows Users as current; "Admin & settings" is current in the sidebar.
  await page.goto('/users');
  const adminRow = page.getByRole('navigation', { name: T.nav.adminLabel, exact: true });
  await expect(adminRow.getByRole('link')).toHaveText([T.nav.users, T.nav.countries, T.nav.audit]);
  const users = adminRow.getByRole('link', { name: T.nav.users, exact: true });
  await expect(users).toHaveAttribute('aria-current', 'page');
  await expect(users).toHaveCSS('border-bottom-width', '3px');
  await expect(users).toHaveCSS('border-bottom-color', NAVY);
  await expect(users).toHaveCSS('font-weight', '700');
  await expect(adminRow.getByRole('link', { name: T.nav.countries, exact: true })).not.toHaveAttribute('aria-current', 'page');
  const adminItem = mainNav(page, T).getByRole('link', { name: T.nav.admin, exact: true });
  await expect(adminItem).toHaveAttribute('aria-current', 'page');
  await expect(adminItem).toHaveAttribute('href', '/users');
  await expect(adminItem).toHaveCSS('background-color', GOLD);
  await expect(adminRow).toHaveCSS('flex-wrap', 'wrap');
  // The Users table is restyled (and wrapped) in its own task; here only the shell and the tab row must fit.
  await expectLayout(page, vp, { pageOverflow: false });
  await expectFits(page, adminRow);
  await expectContrast(page, '.section-nav *');
  await snap(page, `shell-users-${lang}-${vp}`);

  // --- A case worker: Beneficiaries in the sidebar, the beneficiary views row.
  await signInAs(page, withLang(caseWorkerMe, lang), {
    'GET /api/households': { items: [], nextCursor: null },
    'GET /api/review': { items: [], nextCursor: null },
  });
  await page.goto('/beneficiaries');
  await expect(mainNav(page, T).getByRole('link')).toHaveText([T.nav.home, T.nav.beneficiaries, T.nav.admin]);
  await expect(mainNav(page, T).getByRole('link', { name: T.nav.admin, exact: true })).toHaveAttribute('href', '/countries');
  await expect(mainNav(page, T).getByRole('link', { name: T.nav.beneficiaries, exact: true })).toHaveAttribute('aria-current', 'page');
  const views = page.getByRole('navigation', { name: T.nav.viewsLabel, exact: true });
  await expect(views.getByRole('link')).toHaveText([T.nav.allBeneficiaries, T.nav.review, T.nav.reviewDone]);
  await expect(views.getByRole('link', { name: T.nav.allBeneficiaries, exact: true })).toHaveAttribute('aria-current', 'page');
  await expectLayout(page, vp);

  await page.goto('/review');
  await expect(views.getByRole('link', { name: T.nav.review, exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(views.getByRole('link', { name: T.nav.review, exact: true })).toHaveCSS('color', NAVY);
  const done = views.getByRole('link', { name: T.nav.reviewDone, exact: true });
  await expect(done).toHaveAttribute('href', '/review?view=done');
  await expect(done).not.toHaveAttribute('aria-current', 'page');
  await expect(mainNav(page, T).getByRole('link', { name: T.nav.beneficiaries, exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(views).toHaveCSS('flex-wrap', 'wrap');
  await expectFits(page, views);
  await expectLayout(page, vp);
  await expectContrast(page, '.section-nav *');
  await snap(page, `shell-review-${lang}-${vp}`);

  await done.click();
  await expect(page).toHaveURL(/\/review\?view=done$/);
  await expect(done).toHaveAttribute('aria-current', 'page');
  await expect(views.getByRole('link', { name: T.nav.review, exact: true })).not.toHaveAttribute('aria-current', 'page');
});

test('the forbidden page shows the page header and the error notice', async ({ page }) => {
  await mockApi(page, financeMe);
  await page.goto('/users');
  await expect(page.locator('.page-header').getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('You do not have permission to view this.');
  await expect(alert).toHaveClass(/notice error/);
  // The rates-only user still gets the admin row: Countries, then Rates.
  await expect(page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link')).toHaveText(['Countries', 'Rates']);
});

test('the notification list opens as a popover inside the viewport', async ({ page }) => {
  await mockApi(page, adminMe, { 'GET /api/notifications': { items: [], unread: 0 } });
  await page.goto('/');
  await page.getByTestId('bell').click();
  const list = page.getByRole('region', { name: 'Notifications' });
  await expect(list).toHaveClass(/popover/);
  await expect(list).toHaveCSS('width', '300px');
  const box = (await list.boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vw);
  expect(box.y).toBeGreaterThanOrEqual(0);
});
