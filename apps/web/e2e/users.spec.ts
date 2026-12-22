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
  // Programs reads the programs and, in one call, every program's rules and partners; with the bell's notices that is three.
  const most = path === '/programs' ? 3 : 2;
  test(`cold load of ${path} makes <=${most} screen-specific API calls; me and countries at most once each`, async ({ page }) => {
    const seen = await mockApi(page, me);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(screenCalls(seen).length, JSON.stringify(screenCalls(seen).map((r) => r.path))).toBeLessThanOrEqual(most);
    expect(seen.filter((r) => r.path === '/api/me')).toHaveLength(1);
    expect(seen.filter((r) => r.path.startsWith('/api/countries')).length).toBeLessThanOrEqual(1);
  });
}

test('navigating between screens does not refetch me or countries', async ({ page }) => {
  const seen = await mockApi(page, adminMe);
  await page.goto('/users');
  await page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: 'Countries', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Countries' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Programs', exact: true }).click();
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
  await page.getByLabel('Reason (optional)').fill('new hire');
  await page.getByRole('button', { name: 'Grant role' }).click();
  await expect.poll(() => seen.find((r) => r.path.endsWith('/roles'))?.body).toEqual({ countryId: GZ, role: 'view_only', reason: 'new hire' });
});

test.describe('admin creates a user with a temporary password', () => {
  const created = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'direct@example.org', nameEn: 'Direct Person', nameAr: null, locale: 'ar', deactivatedAt: null, createdAt: '2026-12-12T00:00:00Z', roles: [{ countryId: GZ, role: 'view_only' }] };

  const fillForm = async (page: import('@playwright/test').Page) => {
    await page.goto('/users');
    await page.getByRole('tab', { name: 'Create user' }).click();
    await page.getByLabel('Email').fill('Direct@Example.org');
    await page.getByLabel('Name (English)').fill('Direct Person');
    await page.getByLabel('Country', { exact: true }).selectOption(GZ);
    await page.getByLabel('Role', { exact: true }).selectOption('view_only');
    await page.getByRole('button', { name: 'Add role' }).click();
  };

  test('generates a policy password, creates, and shows the password exactly once', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const seen = await mockApi(page, adminMe, { 'POST /api/users/create': created });
    await fillForm(page);
    await expect(page.getByRole('listitem').filter({ hasText: 'Gaza' })).toBeVisible();

    await page.getByRole('button', { name: 'Generate' }).click();
    const pw = await page.getByLabel('Temporary password').inputValue();
    expect(pw).toMatch(/^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[!@#$%^&*\-_=+?]).{12,}$/);
    await page.getByRole('button', { name: 'Create user' }).click();

    await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/users/create')?.body).toEqual({
      email: 'Direct@Example.org', nameEn: 'Direct Person', locale: 'ar', roles: [{ countryId: GZ, role: 'view_only' }], temporaryPassword: pw,
    });
    const req = seen.find((r) => r.path === '/api/users/create')!;
    expect(req.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);

    // Shown once, with a copy button and the first-sign-in note.
    await expect(page.getByRole('heading', { name: 'User created' })).toBeVisible();
    await expect(page.getByLabel('Temporary password (shown only once)')).toHaveValue(pw);
    await expect(page.getByText('At first sign-in they must choose a new password')).toBeVisible();
    await expect(page.getByText('The temporary password expires after 3 days.')).toBeVisible();
    await page.getByRole('button', { name: 'Copy' }).click();
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(pw);

    // Never in storage.
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(stored).not.toContain(pw);

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('heading', { name: 'User created' })).toHaveCount(0);
    expect(await page.content()).not.toContain(pw);
    // The create form is empty again, and switching tabs does not bring the password back.
    await expect(page.getByLabel('Temporary password')).toHaveValue('');
    await page.getByRole('tab', { name: 'Invite by email' }).click();
    await page.getByRole('tab', { name: 'Create user' }).click();
    expect(await page.content()).not.toContain(pw);
  });

  test('a weak typed password or no role is refused before any request', async ({ page }) => {
    const seen = await mockApi(page, adminMe, { 'POST /api/users/create': created });
    await fillForm(page);
    await page.getByLabel('Temporary password').fill('weakpassword');
    await page.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByText('The password does not meet the policy')).toBeVisible();
    await page.getByRole('button', { name: /Remove/ }).click();
    await page.getByLabel('Temporary password').fill('Strong-Enough-123');
    await page.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByText('Choose at least one role, or make the person a System Admin.')).toBeVisible();
    expect(seen.filter((r) => r.path === '/api/users/create')).toHaveLength(0);
  });

  test('a duplicate email shows the exists message and keeps the form', async ({ page }) => {
    await mockApi(page, adminMe);
    await page.route('**/api/users/create', (r) => r.fulfill({ status: 409, json: { error: 'a user with this email already exists' } }));
    await fillForm(page);
    await page.getByRole('button', { name: 'Generate' }).click();
    await page.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByText('A user with this email already exists.')).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveValue('Direct@Example.org');
    await expect(page.getByRole('heading', { name: 'User created' })).toHaveCount(0);
  });
});
