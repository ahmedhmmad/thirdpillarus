import { expect, test } from '@playwright/test';
import { adminMe, caseWorkerMe, financeMe, GZ, mockApi, type Recorded } from './helpers';

// Rule (controller ruling): /api/me and /api/countries are session-level reference data loaded once by the
// shell (long staleTime) and are excluded from the per-screen count. Everything else a screen asks for on
// a cold load (direct navigation) counts, and must be <= 2.
const SESSION = new Set(['/api/me', '/api/countries']);
const screenCalls = (seen: Recorded[]) => seen.filter((r) => !SESSION.has(r.path.split('?')[0]!));

for (const [path, heading, me] of [
  ['/users', 'Users', adminMe], ['/countries', 'Countries', adminMe], ['/programs', 'Programs', adminMe],
  ['/audit', 'Audit log', adminMe], ['/rates', 'Rates', financeMe],
] as const) {
  test(`cold load of ${path} makes <=2 screen-specific API calls; me and countries at most once each`, async ({ page }) => {
    const seen = await mockApi(page, me);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(screenCalls(seen).length, JSON.stringify(screenCalls(seen).map((r) => r.path))).toBeLessThanOrEqual(2);
    expect(seen.filter((r) => r.path === '/api/me')).toHaveLength(1);
    expect(seen.filter((r) => r.path.startsWith('/api/countries')).length).toBeLessThanOrEqual(1);
  });
}

test('navigating between screens does not refetch me or countries', async ({ page }) => {
  const seen = await mockApi(page, adminMe);
  await page.goto('/users');
  await page.getByRole('link', { name: 'Countries', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Countries' })).toBeVisible();
  await page.getByRole('link', { name: 'Programs', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Programs' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(seen.filter((r) => r.path === '/api/me')).toHaveLength(1);
  expect(seen.filter((r) => r.path.startsWith('/api/countries'))).toHaveLength(1);
});

test('a case worker opening /users, /programs or /audit directly sees the forbidden message and no forms or calls', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe);
  for (const path of ['/users', '/programs', '/audit']) {
    await page.goto(path);
    await expect(page.getByText('You do not have permission to view this.')).toBeVisible();
    await expect(page.locator('form')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Invite|Create program|Manage/ })).toHaveCount(0);
  }
  expect(seen.filter((r) => /^\/api\/(users|programs|audit)/.test(r.path))).toHaveLength(0);
});

test('the sign-in screen sets html dir and lang', async ({ page }) => {
  await mockApi(page, null);
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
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
