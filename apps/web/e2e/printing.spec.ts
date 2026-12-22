import { expect, test } from '@playwright/test';
import { EG, mockApi } from './helpers';
import { DET_ID, DET_LIVE, DET_RECIPIENTS, manager, PRINT_ID, printSheet } from './distributions-fixtures';

const TOKEN = 'tp1.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const HID = 'a2000000-0000-4000-8000-000000000001';
const household = {
  id: HID, refCode: 'TP-GZ-00418', status: 'active', approvedAt: '2026-02-14T00:00:00Z', familyType: null, intakeSource: 'staff', createdAt: '2026-02-01T00:00:00Z',
  members: [{ id: 'p1', roleInHousehold: 'head', nameEn: 'Fatima Abu Hasan', nameAr: 'فاطمة أبو حسن', dob: null, gender: 'female', maritalStatus: null, idLast4: null, deceased: false, relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [] }],
  links: [], notes: [], documents: [],
};
const staff = { ...manager, countries: [{ ...manager.countries[0]!, permissions: ['dashboard', 'beneficiaries', 'records', 'records_edit', 'distributions'] }] };
const issueRoutes = {
  'GET /api/document-types': { items: [{ id: 'dt', nameEn: 'Portrait', nameAr: 'صورة', area: 'general', active: true, defaultFor: ['portrait_photo'] }], nextCursor: null },
  [`GET /api/households/${HID}`]: household,
  [`POST /api/households/${HID}/family-token`]: { tokenId: 't1', token: TOKEN, ref: 'TP-GZ-00418', issuedAt: '2026-12-15T00:00:00Z', holder: { personId: 'p1', name: 'فاطمة أبو حسن', role: 'head' },
    cards: [{ tokenId: 't1', token: TOKEN, ref: 'TP-GZ-00418', issuedAt: '2026-12-15T00:00:00Z', holder: { personId: 'p1', name: 'فاطمة أبو حسن', role: 'head' } }] },
};

test('the sign sheet for 500 rows: header repeats, rows do not split, 12+ pages, Arabic names keep their order', async ({ page }) => {
  const sheet = printSheet(500);
  const seen = await mockApi(page, manager, { [`GET /api/distributions/${PRINT_ID}/sheet`]: sheet });
  await page.goto(`/distributions/${PRINT_ID}/print`);
  await expect(page.getByTestId('print-sheet').locator('tbody tr')).toHaveCount(500);
  await page.emulateMedia({ media: 'print' });
  // neutral columns
  const heads = await page.locator('.ps-table th').allTextContents();
  expect(heads.join(' ')).not.toMatch(/الأم(?!ر)|اليتيم|mother|orphan/i);
  expect(heads).toHaveLength(5);
  // repeated header and unsplit rows (print CSS)
  await expect(page.locator('.ps-table thead')).toHaveCSS('display', 'table-header-group');
  await expect(page.locator('.ps-table tbody tr').first()).toHaveCSS('break-inside', 'avoid');
  // the app chrome and the toolbar are gone in print
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('.pr-toolbar')).toBeHidden();
  // an Arabic name with Latin digits is isolated, so the page direction never reorders it
  const cell = page.locator('.ps-table tbody tr').nth(2).locator('td').nth(2);
  await expect(cell).toHaveText(sheet.rows[2]!.beneficiaryName);
  await expect(cell.locator('bdi')).toHaveCSS('unicode-bidi', 'isolate');
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) ?? []).length;
  expect(pages).toBeGreaterThanOrEqual(12);
  // A4 portrait: 595 x 842 pt
  expect(pdf.toString('latin1')).toMatch(/\/MediaBox \[0 0 59[45]\.\d+ 841\.\d+\]/);
  // one open is one print: the audited sheet request is made once
  expect(seen.filter((r) => r.method === 'GET' && r.path === `/api/distributions/${PRINT_ID}/sheet`)).toHaveLength(1);
});

test('a per-person sheet has a guardian and a beneficiary column, not mother or orphan', async ({ page }) => {
  await mockApi(page, manager, { [`GET /api/distributions/${PRINT_ID}/sheet`]: printSheet(6, 'person') });
  await page.goto(`/distributions/${PRINT_ID}/print`);
  await expect(page.locator('.ps-table th')).toHaveText(['#', 'رقم المستفيد', 'اسم ولي الأمر', 'اسم المستفيد', 'رقم الجوال', 'التوقيع']);
});

test('a refused sheet says why and who is needed', async ({ page }) => {
  const noDist = { ...manager, countries: [{ ...manager.countries[0]!, permissions: ['dashboard'] }] };
  await mockApi(page, noDist);
  await page.goto(`/distributions/${PRINT_ID}/print`);
  await expect(page.getByRole('alert')).toContainText('the Edit distributions permission');
  await expect(page.locator('main')).not.toContainText('distributions_');
});

test('the family card: asks first, prints the family ref, never keeps the token', async ({ page }) => {
  const seen = await mockApi(page, staff, issueRoutes);
  await page.goto(`/households/${HID}/id-card?country=${EG}`);
  await page.getByRole('button', { name: 'Issue and print card' }).click();
  await expect(page.getByText(/the old card stops working at once/)).toBeVisible();
  expect(seen.some((r) => r.method === 'POST')).toBe(false);
  await page.getByRole('button', { name: 'Issue the card' }).click();
  await expect(page.getByTestId('card-ref')).toHaveText('TP-GZ-00418');
  await expect(page.locator('.idc-qr img')).toHaveAttribute('src', /^data:image\/png/);
  expect(await page.locator('.idc-front').evaluate((e) => e.getBoundingClientRect().width)).toBe(498);
  expect(await page.content()).not.toContain(TOKEN);
  expect(seen.filter((r) => r.method === 'POST')).toHaveLength(1);
  // a reload shows no card and no token; issuing again asks again
  await page.reload();
  await expect(page.getByTestId('card-front')).toHaveCount(0);
  expect(await page.content()).not.toContain(TOKEN);
  await expect(page.getByRole('button', { name: 'Issue and print card' })).toBeVisible();
});

test('the card prints at 85.6 x 54 mm', async ({ page }) => {
  await mockApi(page, staff, issueRoutes);
  await page.goto(`/households/${HID}/id-card?country=${EG}`);
  await page.getByRole('button', { name: 'Issue and print card' }).click();
  await page.getByRole('button', { name: 'Issue the card' }).click();
  await expect(page.getByTestId('card-front')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  const mm = await page.getByTestId('card-front').evaluate((e) => { const r = e.getBoundingClientRect(); return [r.width / 96 * 25.4, r.height / 96 * 25.4]; });
  expect(mm[0]).toBeCloseTo(85.6, 0);
  expect(mm[1]).toBeCloseTo(54, 0);
});

test('Household offers "Print ID card" for an active household', async ({ page }) => {
  await mockApi(page, staff, { [`GET /api/households/${HID}`]: household, [`GET /api/persons/p1/wakalah`]: [] });
  await page.goto(`/beneficiaries/${HID}?country=${EG}`);
  await expect(page.getByRole('link', { name: 'Print ID card' })).toHaveAttribute('href', `/households/${HID}/id-card?country=${EG}`);
});

test('distribution cards: issue once, print from memory, a reload shows nothing', async ({ page }) => {
  const dist = { ...DET_LIVE };
  const seen = await mockApi(page, manager, {
    [`GET /api/distributions/${DET_ID}`]: dist, [`GET /api/distributions/${DET_ID}/recipients`]: DET_RECIPIENTS,
    [`POST /api/distributions/${DET_ID}/tokens`]: { items: [{ recipientId: DET_RECIPIENTS.items[0]!.id, householdId: DET_RECIPIENTS.items[0]!.householdId, token: TOKEN }], warnOfflinePhones: false },
  });
  await page.goto(`/distributions/${DET_ID}/tokens/print`);
  const issue = page.getByRole('button', { name: 'Issue and print cards' });
  await expect(issue).toBeEnabled();
  await issue.click();
  await expect(page.getByText(/Any card already issued for this distribution stops working/)).toBeVisible();
  await page.getByRole('button', { name: 'Issue the cards' }).click();
  await expect(page.getByTestId('token-cards').locator('.idc-front')).toHaveCount(1);
  expect(seen.find((r) => r.method === 'POST')!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(await page.content()).not.toContain(TOKEN);
  await page.reload();
  await expect(page.getByTestId('token-cards')).toHaveCount(0);
  expect(await page.content()).not.toContain(TOKEN);
});
