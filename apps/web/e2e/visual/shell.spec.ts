import { expect, test, type Locator, type Page } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, caseWorkerMe, EG, financeMe, GZ, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectInlineOrder, expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang, type Vp } from './visual';

const NAVY = 'rgb(2, 21, 90)';
const INK = 'rgb(26, 31, 54)';

/** The API returns up to 50 notices; 20 is enough to be taller than the room above the bell. */
const NOTICES = Array.from({ length: 20 }, (_, i) => ({
  id: `n${i}`, kind: 'zakat_changes', payload: { householdId: `h${i}` }, readAt: i < 3 ? null : '2026-12-11T00:00:00Z', createdAt: '2026-12-10T00:00:00Z',
}));
/** The case worker, able to open household records (for the back link). */
const CASE_WORKER = { ...caseWorkerMe, countries: [{ ...caseWorkerMe.countries[0]!, permissions: [...caseWorkerMe.countries[0]!.permissions, 'records'] }] };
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

  // --- The admin on Home: layout, sidebar items, user block, bell count, focus, the notification popover.
  // Home (the plain header) is what a user without `dashboard` sees at `/`; the dashboard has its own visual spec.
  const noDashboard = adminMe.countries.map((c) => ({ ...c, permissions: c.permissions.filter((p) => p !== 'dashboard') }));
  await signInAs(page, withLang({ ...adminMe, countries: noDashboard, name_ar: LONG_AR_NAME }, lang), { 'GET /api/notifications': { items: NOTICES, unread: 3 } });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.locator('.page-header h1')).toHaveText(T.home.welcome.replace('{name}', T.app.name));
  await expectLayout(page, vp);

  const nav = mainNav(page, T);
  await expect(nav.getByRole('link')).toHaveText([T.nav.home, T.nav.programs, T.nav.admin]);
  await expect(nav.getByRole('link', { name: T.nav.home, exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.sidebar img')).toHaveAttribute('src', '/brand/logo-352.webp');
  await expect(page.getByRole('link', { name: T.shell.logoHome, exact: true })).toHaveAttribute('href', '/');
  // The sidebar matches Sidebar.dc.html: no chevrons on its items.
  await expect(sidebarOf(page).locator('.chevron')).toHaveCount(0);

  await expect(page.locator('.badge.count')).toHaveText('3');
  await expect(page.getByTestId('bell-count')).toHaveText('3');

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

  // 20 notices: the list stays inside the viewport, scrolls inside itself, and its first item can be reached.
  await page.getByTestId('bell').click();
  const list = page.getByRole('region', { name: T.notifications.title, exact: true });
  await expect(list).toHaveClass(/popover/);
  await expect(list).toHaveCSS('width', '300px');
  await expect(list).toHaveCSS('overflow-y', 'auto');
  await expect(list.getByRole('listitem')).toHaveCount(NOTICES.length);
  const vpSize = page.viewportSize()!;
  const listBox = (await list.boundingBox())!;
  expect(listBox.y, 'the list starts below the top of the viewport').toBeGreaterThanOrEqual(0);
  expect(listBox.x).toBeGreaterThanOrEqual(0);
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(vpSize.width);
  if (vp === 'desktop') expect(listBox.y + listBox.height).toBeLessThanOrEqual(vpSize.height);
  const firstNotice = list.getByRole('link').first();
  await firstNotice.scrollIntoViewIfNeeded();
  await expect(firstNotice).toBeInViewport();
  // The list is white: its focus ring is the normal ink one, not the gold ring used on navy.
  await expectFocusVisible(page, firstNotice);
  await expect(firstNotice).toHaveCSS('outline-color', INK);
  await page.getByTestId('bell').click();
  await expect(list).toHaveCount(0);

  // --- An admin page: the admin row shows Users as current; "Admin & settings" is current in the sidebar.
  await page.goto('/users');
  const adminRow = page.getByRole('navigation', { name: T.nav.adminLabel, exact: true });
  await expect(adminRow.getByRole('link')).toHaveText([T.nav.users, T.nav.countries, T.nav.programSettings, T.nav.audit]);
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
  await signInAs(page, withLang(CASE_WORKER, lang), {
    'GET /api/households': { items: [], nextCursor: null },
    'GET /api/review': { items: [], nextCursor: null },
  });
  await page.goto('/beneficiaries');
  // No "Admin & settings": its only page would be the Countries list (roles decision 2026-12-21).
  await expect(mainNav(page, T).getByRole('link')).toHaveText([T.nav.home, T.nav.beneficiaries]);
  await expect(mainNav(page, T).getByRole('link', { name: T.nav.beneficiaries, exact: true })).toHaveAttribute('aria-current', 'page');
  const views = page.getByRole('navigation', { name: T.nav.viewsLabel, exact: true });
  await expect(views.getByRole('link')).toHaveText([T.nav.allBeneficiaries, T.nav.byProgram, T.nav.review, T.nav.reviewDone]);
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

  // Switching views keeps the page's other parameters (kind, mine) and changes only view; the workspace carries the country.
  await page.goto('/review?kind=safeguarding_visit&mine=true');
  await expect(done).toHaveAttribute('href', '/review?kind=safeguarding_visit&mine=true&view=done');
  await done.click();
  await expect(page).toHaveURL(/\/review\?kind=safeguarding_visit&mine=true&view=done$/);
  await views.getByRole('link', { name: T.nav.review, exact: true }).click();
  await expect(page).toHaveURL(/\/review\?kind=safeguarding_visit&mine=true$/);
  await expect(views.getByRole('link', { name: T.nav.review, exact: true })).toHaveAttribute('aria-current', 'page');

  // The household page's back link reads "All beneficiaries" (Profile.dc.html) and carries the chevron, mirrored in Arabic; Beneficiaries stays current.
  await page.goto('/beneficiaries/not-a-household');
  const back = mainOf(page).locator('a.back-link');
  await expect(back).toHaveText(T.nav.allBeneficiaries);
  const flip = await back.locator('.chevron').evaluate((e) => getComputedStyle(e).transform);
  expect(flip).toBe(lang === 'ar' ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none');
  await expect(mainNav(page, T).getByRole('link', { name: T.nav.beneficiaries, exact: true })).toHaveAttribute('aria-current', 'page');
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

/** An HQ user with two countries: the workspace box shows the select (Sidebar.dc.html, isHq). */
const HQ = {
  ...caseWorkerMe, id: 'abababab-abab-4bab-8bab-abababababab', name_en: 'HQ Officer',
  countries: [EG, GZ].map((countryId, i) => ({ countryId, code: i === 0 ? 'EG' : 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'records'] })),
};

forEachLook('workspace', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(HQ, lang), { 'GET /api/households': { items: [], nextCursor: null } });
  await page.goto('/beneficiaries');
  const box = sidebarOf(page).locator('.workspace-box');
  const select = box.getByRole('combobox', { name: T.shell.workspace, exact: true });
  await expect(select.locator('option')).toHaveText([T.shell.workspaceAllCountries, lang === 'ar' ? 'مصر' : 'Egypt', lang === 'ar' ? 'غزة' : 'Gaza']);
  await expect(box.locator('.workspace-eyebrow')).toHaveText(T.shell.workspace);
  await expect(box.locator('.workspace-hint')).toHaveText(T.shell.workspaceHint);
  await expect(select).toHaveCSS('background-color', NAVY);
  await expect(select).toHaveCSS('border-top-color', GOLD);
  const h = (await select.boundingBox())!.height;
  expect(h).toBeGreaterThanOrEqual(44);
  await expectFits(page, box);
  await expectNoClippedText(page, '.workspace-box *');
  await expectContrast(page, '.workspace-box *');
  await expectFocusVisible(page, select);
  await expect(select).toHaveCSS('outline-color', GOLD);
  await expect(select).toHaveCSS('border-top-color', GOLD); // focus keeps the gold border on navy

  // "All countries": a screen that works in one country asks for it in the page's empty-state tile.
  await page.goto('/review');
  await select.selectOption('all');
  await expect(mainOf(page).locator('.empty')).toHaveText(T.shell.pickCountry);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `workspace-all-${lang}-${vp}`);
});
