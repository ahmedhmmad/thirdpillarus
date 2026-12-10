import { expect, test } from '@playwright/test';
import { adminMe, financeMe, GZ, mockApi } from './helpers';

test('each screen makes <=2 API calls on load (excluding the shell-cached /api/me)', async ({ page }) => {
  // Rule: /api/me is fetched once by the shell and cached for the session, so it is not counted per screen.
  // Every other /api request made while a screen loads counts, and must be <= 2.
  const seen = await mockApi(page, adminMe);
  await page.goto('/');
  await expect(page.getByTestId('lang-toggle')).toBeVisible();
  for (const [path, heading] of [
    ['/users', 'Users'], ['/countries', 'Countries'], ['/programs', 'Programs'], ['/audit', 'Audit log'],
  ] as const) {
    const before = seen.filter((r) => r.path !== '/api/me').length;
    await page.getByRole('link', { name: heading, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(path));
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const used = seen.filter((r) => r.path !== '/api/me').length - before;
    expect(used, `${path} made ${used} calls`).toBeLessThanOrEqual(2);
    expect(used, `${path} made no call`).toBeGreaterThan(0);
  }
  expect(seen.filter((r) => r.path === '/api/me')).toHaveLength(1);

  const p2 = await page.context().newPage();
  const fin = await mockApi(p2, financeMe);
  await p2.goto('/rates');
  await expect(p2.getByRole('heading', { level: 1, name: 'Rates' })).toBeVisible();
  await p2.waitForLoadState('networkidle');
  expect(fin.filter((r) => r.path !== '/api/me').length).toBeLessThanOrEqual(2);
});

test('signed-out visitors are sent to the sign-in screen, which exchanges an id token', async ({ page }) => {
  let signedIn = false;
  let exchanged: unknown;
  await page.addInitScript(() => {
    (window as unknown as { __bmsSignIn: unknown }).__bmsSignIn = { signIn: () => Promise.resolve('fake-id-token'), resume: () => Promise.resolve(null) };
  });
  await mockApi(page, null, {});
  await page.route('**/api/auth/exchange', (r) => { signedIn = true; exchanged = r.request().postDataJSON(); return r.fulfill({ status: 201, json: { userId: 'x' } }); });
  await page.goto('/users');
  await expect(page).toHaveURL(/\/login/);
  await page.route('**/api/me', (r) => (signedIn ? r.fulfill({ json: adminMe }) : r.fulfill({ status: 401, json: {} })));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
  expect(exchanged).toEqual({ idToken: 'fake-id-token' });
});

test('admin invites a user and grants a role with a reason', async ({ page }) => {
  const seen = await mockApi(page, adminMe);
  await page.goto('/users');
  await page.getByLabel('Email').fill('new@example.org');
  await page.getByLabel('Name (English)').fill('New Person');
  await page.getByRole('button', { name: 'Invite' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/users')?.body).toMatchObject({ email: 'new@example.org', nameEn: 'New Person' });

  await page.getByRole('button', { name: 'Manage' }).click();
  await page.getByLabel('Country', { exact: true }).selectOption(GZ);
  await page.getByLabel('Role', { exact: true }).selectOption('view_only');
  await page.getByRole('button', { name: 'Grant role' }).click();
  await expect(page.getByText('A reason is required')).toBeVisible();
  await page.getByLabel('Reason').fill('new hire');
  await page.getByRole('button', { name: 'Grant role' }).click();
  await expect.poll(() => seen.find((r) => r.path.endsWith('/roles'))?.body).toEqual({ countryId: GZ, role: 'view_only', reason: 'new hire' });
});
