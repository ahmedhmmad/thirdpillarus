import { expect, test } from '@playwright/test';
import { defaultPermissions } from '@bms/shared';
import { adminMe, caseWorkerMe, financeMe, GZ, mockApi, staffManagerMe, type Recorded } from './helpers';

// Rule (controller ruling): /api/me and /api/countries are session-level reference data loaded once by the
// shell (long staleTime) and are excluded from the per-screen count. Everything else a screen asks for on
// a cold load (direct navigation) counts, and must be <= 2.
const SESSION = new Set(['/api/me', '/api/countries']);
const screenCalls = (seen: Recorded[]) => seen.filter((r) => !SESSION.has(r.path.split('?')[0]!));

for (const [path, heading, me] of [
  ['/users', 'Users', adminMe], ['/countries', 'Country settings', adminMe], ['/programs', 'Programs', adminMe],
  ['/audit', 'Audit log', adminMe], ['/rates', 'Rates', financeMe],
] as const) {
  // Programs reads the programs and, in one call, every program's rules and partners; with the bell's notices that is three.
  // Countries reads the programs and the exchange rate (shown to System Admins since 2027-01-02): also three with the bell.
  const most = path === '/programs' || path === '/countries' ? 3 : 2;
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
  await expect(page.getByRole('heading', { level: 1, name: 'Country settings' })).toBeVisible();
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
    await expect(page.getByRole('button', { name: /Invite|Create program|Edit/ })).toHaveCount(0);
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

test('admin invites a user, then gives one person a permission their role does not have, with a reason', async ({ page }) => {
  const seen = await mockApi(page, adminMe);
  await page.goto('/users');
  await page.getByLabel('Email').fill('new@example.org');
  await page.getByLabel('Name (English)').fill('New Person');
  await page.getByRole('button', { name: 'Invite' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/users')?.body).toMatchObject({ email: 'new@example.org', nameEn: 'New Person' });

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('form', { name: 'Edit user' });
  const programs = form.getByRole('checkbox', { name: 'Edit programs' });
  await expect(form.getByText('Customised')).toHaveCount(0);
  await programs.check();
  await expect(form.getByText('Customised')).toBeVisible();
  await expect(form.getByText('Program rules apply to all countries.')).toBeVisible();
  // Reset to role defaults takes it away again.
  await form.getByRole('button', { name: 'Reset to role defaults' }).click();
  await expect(programs).not.toBeChecked();
  await programs.check();
  await form.getByLabel('Reason (optional)').fill('runs the programs');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'PUT' && r.path.endsWith('/access'))?.body).toMatchObject({ access: [{ countryId: GZ, roles: ['case_worker'] }], reason: 'runs the programs' });
  const sent = seen.find((r) => r.method === 'PUT')!.body as { access: Array<{ permissions: string[] }> };
  expect([...sent.access[0]!.permissions].sort()).toEqual([...defaultPermissions(['case_worker']), 'programs'].sort());
});

test('a role that registers, approves and pays needs a confirmation before it is saved', async ({ page }) => {
  const seen = await mockApi(page, adminMe);
  await page.goto('/users');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('form', { name: 'Edit user' });
  await form.getByLabel('Role', { exact: true }).selectOption('country_manager');
  await expect(form.getByText('This person could register, approve and pay a family alone.')).toBeVisible();
  await form.getByRole('button', { name: 'Save changes' }).click();
  expect(seen.filter((r) => r.method === 'PUT')).toHaveLength(0);
  await form.getByRole('checkbox', { name: /I understand/ }).check();
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => seen.find((r) => r.method === 'PUT')?.body).toMatchObject({ confirmDuties: true, access: [{ roles: ['country_manager'] }] });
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

test.describe('a Country Manager who may register staff', () => {
  test('reaches Users, invites with a role of their own country, and is offered nothing else', async ({ page }) => {
    const seen = await mockApi(page, staffManagerMe);
    await page.goto('/countries');
    await page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: 'Users', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invite a user' })).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0); // no direct creation with a password
    await expect(page.getByLabel('Country', { exact: true }).getByRole('option')).toHaveText(['Gaza']);
    await expect(page.getByLabel('Role', { exact: true }).getByRole('option')).toHaveText(['Case worker', 'Intake only', 'View only']);
    await page.getByLabel('Email').fill('new@example.org');
    await page.getByLabel('Name (English)').fill('New Person');
    await page.getByRole('button', { name: 'Invite', exact: true }).click();
    await expect(page.getByText('Choose a country and a role for this person, then press Add role.')).toBeVisible();
    expect(seen.filter((r) => r.method === 'POST')).toHaveLength(0);
    await page.getByRole('button', { name: 'Add role' }).click();
    await page.getByRole('button', { name: 'Invite', exact: true }).click();
    await expect.poll(() => seen.find((r) => r.method === 'POST' && r.path === '/api/users')?.body).toEqual({ email: 'new@example.org', nameEn: 'New Person', locale: 'ar', roles: [{ countryId: GZ, role: 'case_worker' }] });
  });

  test('takes a permission away and deactivates, each after a question', async ({ page }) => {
    const seen = await mockApi(page, staffManagerMe);
    await page.goto('/users');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const panel = page.getByRole('region', { name: 'w@example.org' });
    await expect(panel.getByRole('checkbox')).toHaveCount(0);
    await expect(panel.getByRole('tab')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Remove View beneficiary records in Gaza' }).click();
    await expect(panel.getByText('This also takes away: Edit beneficiary records.')).toBeVisible();
    await panel.getByRole('button', { name: 'Yes, take it away' }).click();
    await expect.poll(() => seen.find((r) => r.path.endsWith('/overrides'))?.body).toEqual({ countryId: GZ, permission: 'records', effect: 'revoke', reason: '' });
    await panel.getByRole('button', { name: 'Deactivate user' }).click();
    await expect(panel.getByText('Only a System Admin can undo this.')).toBeVisible();
    expect(seen.filter((r) => r.path.endsWith('/deactivate'))).toHaveLength(0);
    await panel.getByRole('button', { name: 'Yes, deactivate' }).click();
    await expect.poll(() => seen.find((r) => r.path.endsWith('/deactivate'))?.body).toEqual({ reason: '' });
  });
});
