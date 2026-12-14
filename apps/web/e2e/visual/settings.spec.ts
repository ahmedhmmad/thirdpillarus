import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

forEachLook('settings', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang({ ...adminMe, name_ar: LONG_AR_NAME }, lang), { 'GET /api/me/mfa': { applicable: true, enabled: false } });

  // --- Profile: names, read-only email with its hint, language, roles as badges.
  await page.goto('/settings');
  await expect(page.locator('.page-header h1')).toHaveText(T.settings.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.settings.eyebrow);
  const tabs = page.getByRole('tablist', { name: T.settings.tabsLabel, exact: true });
  await expect(tabs.getByRole('tab')).toHaveText([T.settings.tabs.profile, T.settings.tabs.security]);
  await expect(tabs.getByRole('tab', { name: T.settings.tabs.profile, exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel(T.settings.profile.email, { exact: true })).toHaveValue(adminMe.email);
  await expect(page.getByLabel(T.settings.profile.email, { exact: true })).toHaveCSS('direction', 'ltr');
  await expect(page.getByText(T.settings.profile.emailHint, { exact: true })).toBeVisible();
  await expect(page.locator('.st-roles .badge')).toHaveText([T.roles.system_admin]);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, 'main.app-main *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByLabel(T.settings.profile.nameEn, { exact: false }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `settings-profile-${lang}-${vp}`);

  // --- Security: two-step section and Change password, both behind "Sign in again" (a normal visit holds no token).
  await tabs.getByRole('tab', { name: T.settings.tabs.security, exact: true }).click();
  await expect(page).toHaveURL(/\/settings\?tab=security$/);
  await expect(page.getByRole('heading', { level: 2, name: T.twoStep.title, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: T.settings.password.title, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: T.twoStep.signInAgain, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: T.settings.password.signInAgain, exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, 'main.app-main *');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `settings-security-${lang}-${vp}`);
});
