import { expect } from '@playwright/test';
import { defaultPermissions } from '@bms/shared';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, GZ, mockApi, staffManagerMe } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const NAVY = 'rgb(2, 21, 90)';

const USERS = {
  items: [
    { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'long.name.worker@example.org', nameEn: 'Worker With A Rather Long English Name', nameAr: LONG_AR_NAME, locale: 'ar', deactivatedAt: null, createdAt: '2026-01-01T00:00:00Z', roles: [{ countryId: GZ, role: 'case_worker' }], access: [{ countryId: GZ, roles: ['case_worker'], permissions: [...defaultPermissions(['case_worker']), 'programs'] }] },
    { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccd', email: 'gone@example.org', nameEn: 'Gone Person', nameAr: null, locale: 'en', deactivatedAt: '2026-06-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', roles: [], access: [] },
  ],
  nextCursor: null,
};

forEachLook('users', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/users': USERS });
  await page.goto('/users');
  await expect(page.locator('.page-header h1')).toHaveText(T.users.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);

  // The table sits in a card, inside .table-wrap; names and emails are stacked; the status is a badge, and a person who differs from their role says so.
  const wrap = page.locator('.card .table-wrap');
  await expect(wrap.locator('table.table')).toBeVisible();
  await expect(wrap).toHaveCSS('overflow-x', 'auto');
  await expect(wrap).toContainText(T.users.roleCustomised.replace('{role}', T.roles.case_worker));
  await expect(wrap.locator('.badge.tone-neutral')).toHaveText(T.users.deactivated);
  await expect(wrap.locator('.us-user-name').first()).toHaveText(lang === 'ar' ? LONG_AR_NAME : USERS.items[0]!.nameEn);
  await expect(wrap.locator('.us-user-email').first()).toHaveText(USERS.items[0]!.email);
  await expectNoPageOverflow(page);
  if (vp === 'mobile') {
    const { scroll, client } = await wrap.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }));
    expect(scroll, 'the table scrolls inside its wrapper').toBeGreaterThan(client);
  }

  // The add-user card: pill tabs, the selected one navy; fields in an auto-fit grid of 220px minimum columns.
  const tablist = page.getByRole('tablist', { name: T.users.addUser, exact: true });
  await expect(tablist).toHaveClass(/tabs-pills/);
  const invite = tablist.getByRole('tab', { name: T.users.inviteTab, exact: true });
  await expect(invite).toHaveAttribute('aria-selected', 'true');
  await expect(invite).toHaveCSS('background-color', NAVY);
  await expect(tablist.getByRole('tab', { name: T.users.createTab, exact: true })).not.toHaveCSS('background-color', NAVY);
  await expect(page.locator('.us-add .grid').first()).toHaveCSS('grid-template-columns', /px/);
  await expectFocusVisible(page, invite);

  await expectNoClippedText(page, '.table td, .badge');
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-${lang}-${vp}`);

  // Create tab: the same grid, the temporary password field reads left to right.
  await page.getByRole('tab', { name: T.users.createTab, exact: true }).click();
  await expect(page.getByRole('tab', { name: T.users.createTab, exact: true })).toHaveCSS('background-color', NAVY);
  await page.getByRole('button', { name: T.users.generate, exact: true }).click();
  await expect(page.getByLabel(T.users.tempPassword)).toHaveAttribute('dir', 'ltr');
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // The generated password is random on every run: mask it, as the shown-once card below does.
  await snap(page, `users-create-${lang}-${vp}`, { mask: [page.getByLabel(T.users.tempPassword)] });

  // Shown once: the emphasis card with the password at 22px / 700, isolated left to right.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/users': USERS, 'POST /api/users/create': USERS.items[0]! });
  await page.goto('/users');
  await page.getByRole('tab', { name: T.users.createTab, exact: true }).click();
  await page.getByLabel(T.users.email, { exact: true }).fill('direct@example.org');
  await page.getByLabel(T.users.nameEn, { exact: true }).fill('Direct Person');
  await page.getByRole('button', { name: T.users.addGrant, exact: true }).click();
  await page.getByRole('button', { name: T.users.generate, exact: true }).click();
  await page.getByRole('button', { name: T.users.createButton, exact: true }).click();
  const shown = page.getByRole('region', { name: T.users.created, exact: true });
  await expect(shown).toHaveClass(/emphasis/);
  await expect(shown).toHaveCSS('border-top-width', '2px');
  const pw = page.getByLabel(T.users.passwordOnce);
  await expect(pw).toHaveAttribute('dir', 'ltr');
  await expect(pw).toHaveCSS('font-size', '22px');
  await expect(pw).toHaveCSS('font-weight', '700');
  await expectNoClippedText(page, '.emphasis *');
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, shown.getByRole('button').first());
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-shown-${lang}-${vp}`, { mask: [pw] });
});

forEachLook('users-edit', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/users': USERS });
  await page.goto('/users');
  await page.getByRole('button', { name: T.users.manage, exact: true }).first().click();
  const form = page.getByRole('form', { name: T.users.editTitle });
  await expect(form.getByText(T.users.customised, { exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: T.users.reset })).toBeVisible();
  await expect(form.getByText(T.users.programsGlobal)).toBeVisible();
  // What this role cannot be given is disabled, with who can have it.
  for (const p of ['document_types', 'zakat_settings', 'users'] as const) await expect(form.getByRole('checkbox', { name: T.users.perms[p].label })).toBeDisabled();
  await expectFocusVisible(page, form.locator('select').first());
  await expectNoClippedText(page, '.us-edit label, .us-edit button, .badge');
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-edit-${lang}-${vp}`, { fullPage: true });

  // A role that registers, approves and pays: the warning, and the box to tick.
  await form.locator('select').first().selectOption('country_manager');
  const warning = form.getByRole('alert');
  await expect(warning).toContainText(T.users.dutiesWarning);
  await expect(warning.getByRole('checkbox')).not.toBeChecked();
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-edit-duties-${lang}-${vp}`, { fullPage: true });
});

// Deactivating a case worker who still has families: the count, a link to them in each country, and deactivating anyway.
forEachLook('users-holds-families', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/users': USERS });
  await page.route('**/api/users/*/deactivate', (r) => r.fulfill({ status: 409, json: { error: 'holds_families', message: 'English for logs', params: { count: 12, countries: [{ countryId: GZ, families: 12 }] } } }));
  await page.goto('/users');
  await page.getByRole('button', { name: T.users.manage, exact: true }).first().click();
  await page.getByRole('button', { name: T.users.deactivate, exact: true }).click();
  const block = page.getByRole('group', { name: T.users.holdsFamilies.replace('{count}', '12') });
  const link = block.getByRole('link', { name: T.users.reassignIn.replace('{country}', lang === 'ar' ? 'غزة' : 'Gaza') });
  await expect(link).toHaveAttribute('href', `/beneficiaries?country=${GZ}&worker=${USERS.items[0]!.id}`);
  await expect(block.getByRole('button', { name: T.users.deactivateAnyway })).toBeVisible();
  await expectFocusVisible(page, link);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.us-confirm *');
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-holds-families-${lang}-${vp}`, { fullPage: true });
});

// Reactivating: the access that comes back, and what does not.
const GONE = { items: [{ ...USERS.items[0]!, deactivatedAt: '2026-11-01T00:00:00Z' }], nextCursor: null };
forEachLook('users-reactivate', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/users': GONE });
  await page.goto('/users');
  await page.getByRole('button', { name: T.users.manage, exact: true }).click();
  await expect(page.getByRole('button', { name: T.users.deactivate, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: T.users.reactivate, exact: true }).click();
  const block = page.getByRole('group', { name: T.users.reactivateConfirm.replace('{email}', GONE.items[0]!.email) });
  await expect(block).toBeFocused();
  await expect(block.getByRole('listitem')).toHaveText(`${T.users.roleCustomised.replace('{role}', T.roles.case_worker)}: ${lang === 'ar' ? 'غزة' : 'Gaza'}`);
  await expectFocusVisible(page, block.getByRole('button', { name: T.users.reactivateYes }));
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.us-confirm *');
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-reactivate-${lang}-${vp}`, { fullPage: true });
});

// A Country Manager who may register staff: a role with the invitation, and their own staff's permissions to take away.
const STAFF = { items: [{ ...USERS.items[0]!, access: [{ countryId: GZ, roles: ['case_worker'], permissions: defaultPermissions(['case_worker']) }] }], nextCursor: null };
forEachLook('users-staff', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(staffManagerMe, lang), { 'GET /api/users': STAFF, 'GET /api/users/cccccccc-cccc-4ccc-8ccc-cccccccccccc/sign-in-status': { applicable: true, firstSignInPending: true } });
  await page.goto('/users');
  await page.getByRole('button', { name: T.users.addGrant, exact: true }).click();
  await expect(page.locator('.us-add .chip')).toHaveCount(1);
  await expect(page.getByText(T.users.staffListNote)).toBeVisible();
  await expectNoClippedText(page, '.table td, .badge, .us-add button, .us-list-note');
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-staff-${lang}-${vp}`, { fullPage: true });

  await page.getByRole('button', { name: T.users.manage, exact: true }).click();
  const panel = page.getByRole('region', { name: STAFF.items[0]!.email });
  await expect(panel.getByRole('button', { name: T.users.resendInvite })).toBeVisible();
  const remove = (p: 'records') => panel.getByRole('button', { name: T.users.removePermAria.replace('{permission}', T.users.perms[p].label).replace('{country}', lang === 'ar' ? 'غزة' : 'Gaza') });
  await remove('records').click();
  await expect(panel.getByText(T.users.removePermAlso.replace('{permissions}', T.users.perms.records_edit.label))).toBeVisible();
  await expectFocusVisible(page, remove('records'));
  await expectNoClippedText(page, '.us-panel button, .us-panel .us-perm-name, .us-confirm *');
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-staff-remove-${lang}-${vp}`, { fullPage: true });

  await panel.getByRole('button', { name: T.users.deactivate, exact: true }).click();
  await expect(panel.getByText(T.users.deactivateUndo)).toBeVisible();
  await expect(panel.getByRole('button', { name: T.users.removePermYes })).toHaveCount(0);
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `users-staff-deactivate-${lang}-${vp}`, { fullPage: true });
});
