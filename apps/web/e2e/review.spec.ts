import { expect, test, type Page, type Request } from '@playwright/test';
import { EG, mockApi } from './helpers';

const ME_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const meWith = (permissions: string[], locale: 'ar' | 'en' = 'en') => ({
  id: ME_ID, email: 'cm@example.org', name_ar: 'مدير', name_en: 'Manager', locale, isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions }],
});
const APPROVER = ['dashboard', 'beneficiaries', 'records', 'approve_applications', 'programs'];

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: 'application', status: 'open', household: { id: 'a1111111-1111-4111-8111-111111111111', refCode: null, status: 'pending_review', familyType: 'single_mother', head: { nameAr: null, nameEn: 'Fatima' } },
  person: null, zakat: null, assignedTo: null, createdAt: '2026-12-01T10:00:00Z', decidedAt: null, decidedBy: null, decision: null, ...over,
});
const I1 = 'b1111111-1111-4111-8111-111111111111';
const programs = { items: [{ id: PROG, code: 'food', nameAr: 'غذاء', nameEn: 'Food', active: true, countryIds: [EG] }], nextCursor: null };

async function failDecision(page: Page, status: number, body: unknown) {
  await page.route('**/api/review/*/decision', (r) => r.fulfill({ status, json: body }));
}

test('Confirm approval stays disabled until a program and the meeting date are chosen', async ({ page }) => {
  const seen = await mockApi(page, meWith(APPROVER), { 'GET /api/review': { items: [item(I1)], nextCursor: null }, 'GET /api/programs': programs, [`POST /api/review/${I1}/decision`]: { id: I1, status: 'done' } });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Confirm approval' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Food').check();
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Date of Assessment Meeting').fill('2026-12-10');
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Assessment Meeting method').selectOption('in_person');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect.poll(() => seen.some((r) => r.path === `/api/review/${I1}/decision`)).toBe(true);
  const call = seen.find((r) => r.path === `/api/review/${I1}/decision`)!;
  expect(call.body).toEqual({ decision: 'approve', programIds: [PROG], meeting: { date: '2026-12-10', method: 'in_person' } });
  expect(call.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(call.headers['x-country-id']).toBe(EG);
});

test('a 403 own_intake shows the translated message, in Arabic too', async ({ page }) => {
  await mockApi(page, meWith(APPROVER, 'ar'), { 'GET /api/review': { items: [item(I1)], nextCursor: null }, 'GET /api/programs': programs });
  await failDecision(page, 403, { error: 'own_intake', message: 'You cannot decide an application you created' });
  await page.goto('/review');
  await page.getByRole('button', { name: 'رفض', exact: true }).click();
  await page.getByLabel('السبب').selectOption('duplicate');
  await page.getByRole('button', { name: 'تأكيد الرفض' }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'لا يمكنك البت في طلب أنشأتَه بنفسك' });
  await expect(alert).toBeVisible();
  await expect(page.getByText('You cannot decide')).toHaveCount(0);
});

test('own_intake in English, and deny needs a comment for Other', async ({ page }) => {
  await mockApi(page, meWith(APPROVER), { 'GET /api/review': { items: [item(I1)], nextCursor: null } });
  await failDecision(page, 403, { error: 'own_intake' });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Deny', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Confirm denial' });
  await page.getByLabel('Reason', { exact: true }).selectOption('other');
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Comments (required)').fill('details');
  await confirm.click();
  await expect(page.getByRole('alert').filter({ hasText: 'You cannot decide an application you created yourself' })).toBeVisible();
});

test('safeguarding_pending is translated; the done view offers Undo only for my decision made today', async ({ page }) => {
  const now = new Date().toISOString();
  const seen = await mockApi(page, meWith(APPROVER), {
    'GET /api/review': (r: Request) => {
      const u = new URL(r.url());
      if (u.searchParams.get('view') === 'done') {
        return { items: [
          item('c1111111-1111-4111-8111-111111111111', { status: 'done', decidedAt: now, decidedBy: ME_ID, decision: { decision: 'approve' } }),
          item('c2222222-2222-4222-8222-222222222222', { status: 'done', decidedAt: now, decidedBy: 'someone-else', decision: { decision: 'deny' } }),
          item('c3333333-3333-4333-8333-333333333333', { status: 'done', decidedAt: '2026-01-01T10:00:00Z', decidedBy: ME_ID, decision: { decision: 'approve' } }),
        ], nextCursor: null };
      }
      return { items: [item(I1)], nextCursor: null };
    },
    'GET /api/programs': programs,
  });
  await failDecision(page, 422, { error: 'safeguarding_pending' });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Waiting list', exact: true }).click();
  await page.getByLabel('Food').check();
  await page.getByLabel('Date of Assessment Meeting').fill('2026-12-10');
  await page.getByLabel('Assessment Meeting method').selectOption('video');
  await page.getByRole('button', { name: 'Add to waiting list' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'safeguarding visit has not been recorded' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Beneficiary views' }).getByRole('link', { name: 'Completed reviews', exact: true }).click();
  await expect(page.getByTestId('review-item')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => seen.some((r) => r.path === '/api/review/c1111111-1111-4111-8111-111111111111/undo')).toBe(true);
});

test('Load more sends the composite cursor, kind chips filter and Assigned to me sets mine', async ({ page }) => {
  const seen = await mockApi(page, meWith(APPROVER), {
    'GET /api/review': (r: Request) => (new URL(r.url()).searchParams.get('cursor') ? { items: [item('b2222222-2222-4222-8222-222222222222', { household: { id: 'x', refCode: null, status: 'pending_review', familyType: null, head: { nameAr: null, nameEn: 'Second' } } })], nextCursor: null } : { items: [item(I1)], nextCursor: '2026-12-01T10:00:00Z|b1111111' }),
  });
  await page.goto('/review');
  await expect(page.getByText('Fatima')).toBeVisible();
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.getByText('Second')).toBeVisible();
  expect(seen.some((r) => r.path.includes('cursor=2026-12-01T10%3A00%3A00Z%7Cb1111111'))).toBe(true);
  await page.getByRole('button', { name: 'Assigned to me' }).click();
  await expect.poll(() => seen.some((r) => r.path.includes('mine=true'))).toBe(true);
  await page.getByRole('button', { name: 'Safeguarding visit' }).click();
  await expect.poll(() => seen.some((r) => r.path.includes('kind=safeguarding_visit'))).toBe(true);
});

test('?kind=<kind> in the address preselects that kind and asks for it', async ({ page }) => {
  const seen = await mockApi(page, meWith(APPROVER), { 'GET /api/review': { items: [item(I1)], nextCursor: null } });
  await page.goto('/review?kind=missing_documents');
  await expect(page.getByRole('button', { name: 'Missing documents' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => seen.some((r) => r.path.startsWith('/api/review?') && r.path.includes('kind=missing_documents'))).toBe(true);
});

test('a Sharia Reviewer sees zakat items and handles no_settings', async ({ page }) => {
  const Z = 'b3333333-3333-4333-8333-333333333333';
  await mockApi(page, meWith(['zakat_review', 'zakat_settings']), {
    'GET /api/review': { items: [item(Z, { kind: 'zakat_review', person: { id: 'p1', nameAr: null, nameEn: 'Omar' }, zakat: { status: 'needs_review', reason: 'no_settings' } })], nextCursor: null },
  });
  await page.route(`**/api/review/${Z}/zakat`, (r) => r.fulfill({ status: 422, json: { error: 'no_settings' } }));
  await page.goto('/review');
  await expect(page.getByRole('link', { name: 'Needs review' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Decide zakat' }).click();
  await page.getByLabel('Zakat outcome').selectOption('eligible');
  await page.getByLabel('Reason', { exact: true }).fill('documents seen');
  await page.getByRole('button', { name: 'Save zakat decision' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Eligible cannot be chosen while no zakat settings' })).toBeVisible();
});

test('a country manager without the programs permission can approve (programs are read through approve_applications)', async ({ page }) => {
  await mockApi(page, meWith(['beneficiaries', 'approve_applications']), { 'GET /api/review': { items: [item(I1)], nextCursor: null }, 'GET /api/programs': programs });
  await page.goto('/review');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByLabel('Food').check();
  await page.getByLabel('Date of Assessment Meeting').fill('2026-12-10');
  await page.getByLabel('Assessment Meeting method').selectOption('video');
  await expect(page.getByRole('button', { name: 'Confirm approval' })).toBeEnabled();
});

test('a 403 on the program list says it is unavailable and keeps Confirm disabled', async ({ page }) => {
  await mockApi(page, meWith(['beneficiaries', 'approve_applications']), { 'GET /api/review': { items: [item(I1)], nextCursor: null } });
  await page.route('**/api/programs*', (r) => r.fulfill({ status: 403, json: { error: 'Forbidden' } }));
  await page.goto('/review');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('program list is not available')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm approval' })).toBeDisabled();
});

const EDITOR = ['dashboard', 'beneficiaries', 'records', 'records_edit', 'approve_applications', 'intake', 'invitations', 'programs'];
const active = { id: 'a1111111-1111-4111-8111-111111111111', refCode: 'TP-EG-00418', status: 'active', familyType: null, source: 'staff', people: 4, head: { nameAr: 'فاطمة', nameEn: 'Fatima' } };

test('Log call: Not reached is sent with the note and the next distribution is on the row', async ({ page }) => {
  const seen = await mockApi(page, meWith(EDITOR), {
    'GET /api/review': { items: [item(I1, { kind: 'message_problem', household: active, calls: [], nextDistribution: { title: 'Winter parcels', date: '2026-12-16', startTime: '09:00', endTime: '15:00', lateUntil: '2026-12-23', place: 'Community centre', address: 'Block 4' } })], nextCursor: null },
    [`POST /api/review/${I1}/calls`]: { id: I1, status: 'open' },
  });
  await page.goto('/review');
  await expect(page.getByRole('group', { name: 'Next distribution' })).toContainText('16 Dec 2026 · 09:00–15:00');
  await page.getByRole('button', { name: 'Log call' }).click();
  await expect(page.getByRole('button', { name: 'Save call' })).toBeDisabled();
  await page.getByLabel('Not reached').check();
  await page.getByLabel('Note (optional)').fill('Rang out');
  await page.getByRole('button', { name: 'Save call' }).click();
  await expect.poll(() => seen.find((r) => r.path === `/api/review/${I1}/calls`)?.body).toEqual({ reached: false, note: 'Rang out' });
});

test('a program suggestion is approved in one click; one that asks for details opens Program fit', async ({ page }) => {
  const I2 = 'b2222222-2222-4222-8222-222222222222';
  const program = { id: PROG, nameEn: 'Housing', nameAr: 'السكن', extras: null, ready: false };
  const seen = await mockApi(page, meWith(EDITOR), {
    'GET /api/review': { items: [item(I1, { kind: 'program_suggestion', household: active, program }), item(I2, { kind: 'program_suggestion', household: active, program: { ...program, nameEn: 'Orphans', extras: 'orphan' } })], nextCursor: null },
    [`POST /api/review/${I1}/suggestion`]: { id: I1, status: 'done' },
  });
  await page.goto('/review');
  await expect(page.getByText('Suggested for Housing')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Approve', exact: true })).toHaveAttribute('href', `/intake/program-fit/${active.id}`);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect.poll(() => seen.find((r) => r.path === `/api/review/${I1}/suggestion`)?.body).toEqual({ decision: 'approve' });
});
