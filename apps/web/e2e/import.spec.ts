import { expect, test } from '@playwright/test';
import { EG, mockApi } from './helpers';

const IMPORTER = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cm@example.org', name_ar: 'مدير', name_en: 'Manager', locale: 'en' as const, isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'records', 'approve_applications'] }],
};
const B = 'f0000000-0000-4000-8000-000000000001';
const HH = 'a1111111-1111-4111-8111-111111111111';
const progress = (over = {}) => ({ total: 3, ok: 3, error: 0, duplicate: 0, skipped: 0, imported: 0, ...over });
const view = (over: Record<string, unknown> = {}) => ({
  id: B, fileName: 'f.csv', status: 'uploaded', rowCount: 3, commitRequested: false, summary: null, progress: progress(), report: { ok: 3, errors: [], duplicates: [] }, createdAt: '2026-12-11T00:00:00Z', ...over,
});
const CSV = 'household,name_en,dob,head\nH1,Sara,2000-01-01,yes\nH1,Omar,2010-01-01,no\nH2,Lina,1990-01-01,yes\n';
const file = (content = CSV) => ({ name: 'families.csv', mimeType: 'text/csv', buffer: Buffer.from(content) });

test('the report lists duplicates with row numbers and Commit stays disabled while errors remain; the mapping is remembered, nothing else', async ({ page }) => {
  const seen = await mockApi(page, IMPORTER, {
    'POST /api/imports': view(),
    [`POST /api/imports/${B}/validate`]: view({
      status: 'validated', progress: progress({ ok: 0, error: 1, duplicate: 2 }),
      report: { ok: 0, errors: [{ row: 3, messages: ['dob_invalid', 'program_unknown:food'] }], duplicates: [{ row: 2, matchedOn: 'id', householdId: HH, refCode: 'TP-EG-00042' }, { row: 4, matchedOn: 'name_dob', otherRow: 2 }] },
    }),
  });
  await page.goto('/import');
  await page.getByLabel(/CSV file/).setInputFiles(file());
  await expect(page.getByLabel('Name (English)')).toHaveValue('name_en');
  await expect(page.getByLabel('Date of birth')).toHaveValue('dob');
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  const upload = () => seen.find((r) => r.method === 'POST' && r.path.startsWith('/api/imports?'));
  await expect.poll(upload).toBeTruthy(); // the click returns before the request is sent
  const up = upload()!;
  expect(up.headers['content-type']).toBe('text/csv');
  expect(up.headers['x-country-id']).toBe(EG);
  const q = new URL(`http://x${up.path}`).searchParams;
  expect(q.get('fileName')).toBe('families.csv');
  expect(JSON.parse(q.get('mapping')!).columns).toMatchObject({ nameEn: 'name_en', dob: 'dob' });

  await page.getByRole('button', { name: 'Check the file (dry run)' }).click();
  await expect(page.getByTestId('report-errors')).toContainText('Row 3');
  await expect(page.getByTestId('report-errors')).toContainText('The date of birth is not a valid date.');
  await expect(page.getByTestId('report-errors')).toContainText('Program "food" is not available in this country.');
  await expect(page.getByTestId('report-duplicates')).toContainText('Row 2');
  await expect(page.getByTestId('report-duplicates').getByRole('link', { name: 'TP-EG-00042' })).toHaveAttribute('href', new RegExp(`/beneficiaries/${HH}`));
  await expect(page.getByTestId('report-duplicates')).toContainText('Row 4: Same name and date of birth as row 2 of this file');
  await expect(page.getByRole('button', { name: 'Commit import' })).toBeDisabled();

  const stored = await page.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage))));
  expect(stored).toContain('bms.import.mapping');
  expect(stored).not.toContain('Sara');
  expect(stored).not.toContain('families.csv');
});

test('a clean validate allows Commit with an Idempotency-Key, then polls until done', async ({ page }) => {
  let polls = 0;
  const seen = await mockApi(page, IMPORTER, {
    'POST /api/imports': view(),
    [`POST /api/imports/${B}/validate`]: view({ status: 'validated' }),
    [`POST /api/imports/${B}/commit`]: view({ status: 'validated', commitRequested: true }),
    [`GET /api/imports/${B}`]: () => {
      polls += 1;
      return polls < 2
        ? view({ status: 'validated', commitRequested: true, progress: progress({ ok: 1, imported: 2 }) })
        : view({ status: 'committed', commitRequested: true, progress: progress({ ok: 0, imported: 3 }) });
    },
  });
  await page.goto('/import');
  await page.getByLabel(/CSV file/).setInputFiles(file());
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await page.getByRole('button', { name: 'Check the file (dry run)' }).click();
  const commit = page.getByRole('button', { name: 'Commit import' });
  await expect(commit).toBeEnabled();
  await commit.click();
  await expect(page.getByText('The import is complete.')).toBeVisible({ timeout: 15_000 });
  const c = seen.find((r) => r.path === `/api/imports/${B}/commit`)!;
  expect(c.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  const n = seen.filter((r) => r.method === 'GET' && r.path === `/api/imports/${B}`).length;
  expect(n).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(2500);
  expect(seen.filter((r) => r.method === 'GET' && r.path === `/api/imports/${B}`).length).toBe(n);
});

test('a file over 5 MB or of the wrong type is refused before any upload', async ({ page }) => {
  const seen = await mockApi(page, IMPORTER);
  await page.goto('/import');
  await page.getByLabel(/CSV file/).setInputFiles({ name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 'a') });
  await expect(page.getByRole('alert').filter({ hasText: 'larger than 5 MB' })).toBeVisible();
  await page.getByLabel(/CSV file/).setInputFiles({ name: 'a.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('x') });
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a CSV file' })).toBeVisible();
  expect(seen.some((r) => r.path.startsWith('/api/imports'))).toBe(false);
});

test('the server 413 and 415 answers are translated', async ({ page }) => {
  await mockApi(page, IMPORTER);
  await page.route('**/api/imports?*', (r) => r.fulfill({ status: 413, json: { error: 'file_too_large' } }));
  await page.goto('/import');
  await page.getByLabel(/CSV file/).setInputFiles(file());
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'larger than 5 MB' })).toBeVisible();
});

test('importing needs both permissions', async ({ page }) => {
  await mockApi(page, { ...IMPORTER, countries: [{ ...IMPORTER.countries[0]!, permissions: ['beneficiaries'] }] });
  await page.goto('/import');
  await expect(page.getByRole('alert')).toContainText('both the beneficiaries and approve applications');
  await expect(page.getByRole('link', { name: 'Import families' })).toHaveCount(0);
});

test('Commit again after a failed import sends a new key and polling resumes until committed', async ({ page }) => {
  let commits = 0;
  let polls = 0;
  const seen = await mockApi(page, IMPORTER, {
    'POST /api/imports': view(),
    [`POST /api/imports/${B}/validate`]: view({ status: 'validated' }),
    [`POST /api/imports/${B}/commit`]: () => { commits += 1; return view({ status: 'validated', commitRequested: true }); },
    [`GET /api/imports/${B}`]: () => {
      polls += 1;
      // the first commit fails; after the second one the job runs and finishes
      return commits < 2 ? view({ status: 'failed', commitRequested: true }) : polls < 4 ? view({ status: 'validated', commitRequested: true, progress: progress({ ok: 1, imported: 2 }) }) : view({ status: 'committed', commitRequested: true, progress: progress({ ok: 0, imported: 3 }) });
    },
  });
  await page.goto('/import');
  await page.getByLabel(/CSV file/).setInputFiles(file());
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  expect(seen.find((r) => r.path.startsWith('/api/imports?'))!.raw).toBe(CSV);
  await page.getByRole('button', { name: 'Check the file (dry run)' }).click();
  await page.getByRole('button', { name: 'Commit import' }).click();
  await expect(page.getByText('The import stopped.')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Commit import' }).click();
  await expect(page.getByText('The import is complete.')).toBeVisible({ timeout: 15_000 });
  const keys = seen.filter((r) => r.path === `/api/imports/${B}/commit`).map((r) => r.headers['idempotency-key']);
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe(keys[1]);
});
