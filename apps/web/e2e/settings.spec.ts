import { expect, test } from '@playwright/test';
import { adminMe, mockApi, type Recorded } from './helpers';

const MFA = { 'GET /api/me/mfa': { applicable: true, enabled: false } };

/** Answers PATCH /api/me like the API: the same body as GET with the changed fields applied. */
async function patchMe(page: import('@playwright/test').Page, me: typeof adminMe): Promise<Recorded[]> {
  const seen: Recorded[] = [];
  await page.route('**/api/me', async (route) => {
    const req = route.request();
    if (req.method() !== 'PATCH') return route.fallback();
    const body = req.postDataJSON() as Record<string, unknown>;
    seen.push({ method: 'PATCH', path: '/api/me', headers: req.headers(), body, raw: req.postData() });
    return route.fulfill({ json: { ...me, ...(body.nameEn ? { name_en: body.nameEn } : {}), ...(body.locale ? { locale: body.locale } : {}) } });
  });
  return seen;
}

test('the sidebar shows Settings and not Two-step sign-in', async ({ page }) => {
  await mockApi(page, adminMe);
  await page.goto('/');
  const sidebar = page.locator('.sidebar');
  await expect(sidebar.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('href', '/settings');
  await expect(sidebar.getByRole('link', { name: 'Two-step sign-in' })).toHaveCount(0);
});

test('the old two-step path lands on the Security tab', async ({ page }) => {
  await mockApi(page, adminMe, MFA);
  await page.goto('/account/two-step');
  await expect(page).toHaveURL(/\/settings\?tab=security$/);
  await expect(page.getByRole('heading', { name: 'Change password' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Security' })).toHaveAttribute('aria-selected', 'true');
});

test('saving the profile sends only what changed', async ({ page }) => {
  await mockApi(page, adminMe);
  const seen = await patchMe(page, adminMe);
  await page.goto('/settings');
  await expect(page.getByLabel('Sign-in email')).toHaveValue(adminMe.email);
  await page.getByLabel('Name (English)').fill('Admin Two');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Your details were saved.')).toBeVisible();
  expect(seen.map((r) => r.body)).toEqual([{ nameEn: 'Admin Two' }]);
});

test('changing the language switches the page at once, is remembered, and is saved to the account', async ({ page }) => {
  await mockApi(page, adminMe);
  const seen = await patchMe(page, adminMe);
  await page.goto('/settings');
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { level: 1, name: 'الإعدادات' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('bms.lang'))).toBe('ar');
  await expect.poll(() => seen.map((r) => r.body)).toEqual([{ locale: 'ar' }]);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl'); // the account's answer does not undo it
});

test('a normal visit holds no token: the password form is behind Sign in again and nothing is stored or sent to Cognito', async ({ page }) => {
  const seen = await mockApi(page, adminMe, MFA);
  await page.goto('/settings?tab=security');
  // A normal visit holds no Cognito token: the form is behind "Sign in again to change your password".
  await expect(page.getByRole('button', { name: 'Sign in again to change your password' })).toBeVisible();
  await expect(page.getByLabel('Current password')).toHaveCount(0);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toMatch(/access/i);
  expect(seen.filter((r) => r.path.includes('cognito'))).toEqual([]);
});

test('a Google or Microsoft sign-in sees the password explained as managed by that account', async ({ page }) => {
  await mockApi(page, adminMe, { 'GET /api/me/mfa': { applicable: false, enabled: false } });
  await page.goto('/settings?tab=security');
  await expect(page.getByText(/your password is managed by that account/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in again to change your password' })).toHaveCount(0);
});
