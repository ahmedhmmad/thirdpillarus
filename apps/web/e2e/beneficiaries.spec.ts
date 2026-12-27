import { expect, test, type Page, type Request } from '@playwright/test';
import { EG, GZ, mockApi, type Recorded } from './helpers';

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '2018-05-05', gender: 'male', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const P1 = 'f1111111-1111-4111-8111-111111111111';
const P2 = 'f2222222-2222-4222-8222-222222222222';
const H1 = 'a1111111-1111-4111-8111-111111111111';
const DT = 'd1111111-1111-4111-8111-111111111111';

const household = (extra: Record<string, unknown> = {}) => ({
  id: H1, refCode: 'TP-EG-00418', status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z', caseWorkerId: null, caseWorker: null,
  members: [
    person(P1, { roleInHousehold: 'head', nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima', dob: '1990-01-01', gender: 'female', idLast4: '1234', phones: ['+201001234567'], wakalahScopes: ['orphan', 'rent'], determination: { status: 'eligible', reason: null, validFrom: '2026-12-01T00:00:00Z', validTo: null, expired: false } }),
    person(P2, { nameAr: 'عمر', nameEn: 'Omar', determination: { status: 'eligible', reason: null, validFrom: '2026-12-01T00:00:00Z', validTo: '2026-01-01T00:00:00Z', expired: true } }),
  ],
  links: [], notes: [{ id: 'n1', personId: null, body: 'زيارة منزلية', createdAt: '2026-12-02T10:00:00Z' }],
  documents: [{ id: 'dc1', personId: P1, documentType: { id: DT, nameAr: 'بطاقة', nameEn: 'ID card', area: 'general' }, status: 'uploaded', missingReason: null, contentType: 'application/pdf', size: 1000, uploadedAt: '2026-12-02T10:00:00Z' }],
  ...extra,
});

const meWith = (permissions: string[], locale: 'ar' | 'en' = 'ar') => ({
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cw@example.org', name_ar: 'موظف', name_en: 'Case Worker', locale, isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions }],
});
const STAFF = ['dashboard', 'beneficiaries', 'records', 'records_edit', 'intake'];
const SHELL = ['/api/me', '/api/countries', '/api/notifications'];
const screenCalls = (seen: Recorded[]) => seen.filter((r) => !SHELL.includes(r.path.split('?')[0]!));

const row = (i: number, name: string) => ({ countryId: EG, receivedYtdUsd: '150.00', lastAssistanceOn: '2026-11-20', id: `b${i}000000-0000-4000-8000-000000000000`, refCode: `TP-EG-${String(i).padStart(5, '0')}`, head: { nameAr: name, nameEn: null }, familyType: 'single_mother', dependents: 2, programs: [], zakat: 'needs_review', status: 'active', approvedAt: null, approvedOn: null, caseWorker: null as { id: string; nameEn: string; nameAr: string | null } | null });

test('typing a name sends q, renders the rows in Arabic RTL, and the page costs five calls', async ({ page }) => {
  const seen = await mockApi(page, meWith(STAFF), {
    'GET /api/households': (r: Request) => ({ items: [new URL(r.url()).searchParams.get('q') ? row(1, 'أحمد علي') : row(2, 'سارة')], nextCursor: null }),
  });
  await page.goto('/beneficiaries');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { level: 1, name: 'المستفيدون' })).toBeVisible();
  await expect(page.getByText('سارة')).toBeVisible();
  // the list, the people line with its total, the people of the Case worker filter, the program names and the Needs review badge
  expect(screenCalls(seen).map((r) => r.path).sort()).toEqual(['/api/households/case-workers', '/api/households/summary', '/api/households?limit=10', '/api/programs?limit=200', '/api/review/counts']);
  expect(screenCalls(seen).filter((r) => !r.path.startsWith('/api/programs')).every((r) => r.headers['x-country-id'] === EG)).toBe(true);

  await page.getByLabel('بحث', { exact: true }).fill('احمد');
  await expect(page.getByRole('link', { name: 'أحمد علي' })).toBeVisible();
  await expect(page).toHaveURL(/q=/);
  const withQ = seen.find((r) => r.path.includes('q='));
  expect(new URL(`http://x${withQ!.path}`).searchParams.get('q')).toBe('احمد');
  await expect(page.getByTestId('zakat-status').first()).toHaveText('يحتاج مراجعة');
});

test('Next asks for the next page with cursor=, Previous goes back, and a new filter starts at the first page', async ({ page }) => {
  const seen = await mockApi(page, meWith(STAFF, 'en'), {
    'GET /api/households': (r: Request) => (new URL(r.url()).searchParams.get('cursor') ? { items: [row(2, 'Second')], nextCursor: null } : { items: [row(1, 'First')], nextCursor: 'CUR1' }),
    'GET /api/households/summary': { adults: 20, dependents: 30, total: 12 },
  });
  await page.goto('/beneficiaries');
  await expect(page.getByText('First')).toBeVisible();
  await expect(page.getByText('Showing 1–1 of 12')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Second')).toBeVisible();
  await expect(page.getByText('Showing 11–11 of 12')).toBeVisible();
  await expect(page.getByText('First')).toHaveCount(0);
  expect(seen.some((r) => r.path.includes('cursor=CUR1'))).toBe(true);
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(page.getByText('First')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Second')).toBeVisible();
  await page.getByLabel('Status', { exact: true }).selectOption('active');
  await expect(page.getByText('First')).toBeVisible();
  expect(seen.filter((r) => r.path.includes('status=active')).every((r) => !r.path.includes('cursor='))).toBe(true);
});

const ALL = ['dashboard', 'beneficiaries', 'records', 'export', 'invitations', 'intake'];
const hq = (gz: string[] = ALL) => ({ ...meWith(ALL, 'en'), countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ALL }, { countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: gz }] });

test('under All countries one list covers every country the user reads, a row opens in its own country, and Country narrows it', async ({ page }) => {
  const seen = await mockApi(page, hq(), {
    'GET /api/households': { items: [row(1, 'Mona'), { ...row(2, 'Nour'), countryId: GZ }], nextCursor: null },
    'GET /api/households/summary': { adults: 1284, dependents: 3417, total: 2 },
  });
  await page.goto('/beneficiaries');
  await expect(page.getByText('1,284 adults · 3,417 dependents')).toBeVisible();
  await expect(page.getByRole('row', { name: /Mona/ })).toContainText('Egypt');
  await expect(page.getByRole('row', { name: /Mona/ })).toContainText('$150');
  await expect(page.getByRole('row', { name: /Nour/ })).toContainText('Gaza');
  await expect(page.getByRole('link', { name: 'Nour' })).toHaveAttribute('href', new RegExp(`country=${GZ}`));
  const first = seen.find((r) => r.path.startsWith('/api/households?'))!;
  expect(new URL(`http://x${first.path}`).searchParams.get('countryIds')).toBe(`${EG},${GZ}`);

  await page.getByRole('search').getByLabel('Country', { exact: true }).selectOption(GZ);
  await expect.poll(() => seen.some((r) => r.path.startsWith('/api/households?') && !r.path.includes('countryIds') && r.headers['x-country-id'] === GZ)).toBe(true);
  // the filter is not the workspace
  await expect(page.getByRole('combobox', { name: 'Country workspace' })).toHaveValue('all');
});

test('Export CSV sends the filter and is offered only when every shown country allows it', async ({ page }) => {
  const seen = await mockApi(page, hq(['dashboard', 'beneficiaries']), { 'GET /api/households': { items: [row(1, 'Mona')], nextCursor: null } });
  await page.goto('/beneficiaries?status=active');
  await expect(page.getByText('Mona')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  await page.getByRole('search').getByLabel('Country', { exact: true }).selectOption(EG);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toBe('beneficiaries.csv');
  const call = seen.find((r) => r.path.startsWith('/api/households.csv'))!;
  expect(call.path).toContain('status=active');
  expect(call.headers['x-country-id']).toBe(EG);
});

test('Invite to apply opens above the tabs; under All countries it asks for the country, and says why when applications are closed', async ({ page }) => {
  await mockApi(page, hq(), { 'GET /api/households': { items: [row(1, 'Mona')], nextCursor: null } });
  await page.goto('/beneficiaries');
  await page.getByRole('button', { name: 'Invite to apply' }).click();
  const panel = page.getByRole('region', { name: 'Invite someone to apply' });
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel('Name')).toHaveCount(0);
  await panel.getByLabel('Country').selectOption(GZ);
  await expect(panel.getByRole('alert')).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
});

async function openHousehold(page: Page, me: unknown, extra: Record<string, unknown> = {}) {
  const seen = await mockApi(page, me, { [`GET /api/households/${H1}`]: household(), [`GET /api/persons/${P1}/wakalah`]: [], ...extra });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  return seen;
}

test('a user without medical sees no Medical tab; with medical the tab shows the API data', async ({ page }) => {
  const seen = await openHousehold(page, meWith(STAFF, 'en'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fatima');
  await expect(page.getByRole('tab', { name: 'Documents' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Medical' })).toHaveCount(0);
  // the household, the head's money and (Phase 4b) the household's reach block: digital ID, consent and message history
  expect(screenCalls(seen).map((r) => r.path)).toEqual([`/api/households/${H1}`, `/api/persons/${P1}/money`, `/api/households/${H1}/reach`]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  const med = { id: 'm1', personId: P2, conditions: ['asthma'], diagnosis: 'Asthma', treatment: 'Inhaler', urgency: 'urgent', mobility: null, evacuated: false, monthlyCost: { minor: '15000', currency: 'EGP' } };
  await mockApi(page, meWith([...STAFF, 'medical'], 'en'), { [`GET /api/households/${H1}`]: household({ medicalNeeds: [med] }) });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('tab', { name: 'Medical' }).click();
  await expect(page.getByText('Inhaler')).toBeVisible();
  await expect(page.getByText('150.00 EGP')).toBeVisible();
});

test('the family tab shows zakat as the API says (expired reads needs review) and each member\'s wakalah scopes', async ({ page }) => {
  await openHousehold(page, meWith(STAFF, 'en'));
  const rows = page.locator('tbody tr');
  await expect(rows.nth(0).getByTestId('zakat-status')).toHaveText('eligible');
  await expect(rows.nth(1).getByTestId('zakat-status')).toHaveText('needs review');
  await expect(rows.nth(0).getByTestId('wakalah-scopes')).toHaveText('Orphan sponsorship, Rent and housing');
  await expect(rows.nth(0)).toContainText('••••1234');
});

test('Show ID number displays the number, sends no Idempotency-Key, and hides it again after 30 seconds', async ({ page }) => {
  await page.clock.install();
  const seen = await openHousehold(page, meWith(STAFF, 'en'), { [`POST /api/persons/${P1}/id-number`]: { idNumber: '29801010101011' } });
  await page.getByRole('row').nth(1).getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Show ID number' }).click();
  await expect(page.getByTestId('id-number')).toHaveText('29801010101011');
  const call = seen.find((r) => r.path === `/api/persons/${P1}/id-number`)!;
  expect(call.method).toBe('POST');
  expect(call.headers['idempotency-key']).toBeUndefined();
  expect(call.headers['x-country-id']).toBe(EG);
  // never stored where it could outlive the screen
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('29801010101011');

  await page.clock.fastForward(29_000);
  await expect(page.getByTestId('id-number')).toBeVisible();
  await page.clock.fastForward(2_000);
  await expect(page.getByTestId('id-number')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show ID number' })).toBeVisible();
});

test('a View Only user (no records_edit) sees the record but none of the edit controls, and can still show an ID', async ({ page }) => {
  await openHousehold(page, meWith(['dashboard', 'beneficiaries', 'records'], 'en'));
  await expect(page.getByRole('button', { name: 'Add a family member' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Change head' })).toHaveCount(0);
  await page.getByRole('row').nth(1).getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('button', { name: 'Show ID number' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit details' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: /Record wakalah/ })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Case notes' }).click();
  await expect(page.getByText('زيارة منزلية')).toBeVisible();
  await expect(page.getByRole('form', { name: 'Add a case note' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Documents' }).click();
  await expect(page.getByRole('button', { name: 'Upload a document' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mark a document as missing' })).toHaveCount(0);
});

test('an upload asks for a presigned URL, PUTs the file with only Content-Type, then confirms', async ({ page }) => {
  const types = { items: [{ id: DT, nameAr: 'بطاقة', nameEn: 'ID card', area: 'general', active: true, defaultFor: [] }], nextCursor: null };
  const puts: Array<{ headers: Record<string, string>; size: number }> = [];
  await page.route('https://files.example.org/**', async (route) => {
    puts.push({ headers: route.request().headers(), size: route.request().postDataBuffer()?.length ?? 0 });
    return route.fulfill({ status: 200, body: '' });
  });
  const seen = await openHousehold(page, meWith(STAFF, 'en'), {
    'GET /api/document-types': types,
    [`POST /api/persons/${P1}/documents`]: { documentId: 'dc9', uploadUrl: 'https://files.example.org/up?sig=1' },
    'POST /api/documents/dc9/confirm': { documentId: 'dc9', status: 'uploaded', sha256: 'x', size: 4 },
  });
  await page.getByRole('tab', { name: 'Documents' }).click();
  await page.getByRole('button', { name: 'Upload a document' }).click();
  await page.getByLabel('Document', { exact: true }).selectOption(DT);
  await page.getByLabel('File').setInputFiles({ name: 'id.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  const post = seen.find((r) => r.path === `/api/persons/${P1}/documents`)!;
  expect(post.body).toEqual({ documentTypeId: DT, contentType: 'application/pdf', size: 4 });
  expect(puts).toHaveLength(1);
  expect(puts[0]!.headers['content-type']).toBe('application/pdf');
  expect(puts[0]!.size).toBe(4);
  expect(Object.keys(puts[0]!.headers).filter((h) => /^(x-|authorization|cookie|idempotency)/.test(h))).toEqual([]);
  expect(seen.map((r) => r.path).filter((p) => p.startsWith('/api/documents/'))).toEqual(['/api/documents/dc9/confirm']);
});

test('View shows a document inside the page: nothing is downloaded and no tab opens', async ({ page }) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.route('https://files.example.org/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'content-disposition': 'inline' }, body: png }));
  const surprises: string[] = [];
  page.on('download', () => surprises.push('download'));
  page.on('popup', () => surprises.push('popup'));
  const uploaded = household().documents[0]!;
  const seen = await openHousehold(page, meWith(STAFF, 'ar'), {
    [`GET /api/households/${H1}`]: household({ documents: [{ ...uploaded, contentType: 'image/png' }] }),
    'GET /api/documents/dc1/url': { url: 'https://files.example.org/save', viewUrl: 'https://files.example.org/show', expiresInSeconds: 300 },
  });
  await page.getByRole('tab', { name: 'المستندات' }).click();
  await page.getByRole('button', { name: 'عرض', exact: true }).click();
  const image = page.getByRole('dialog').getByRole('img');
  await expect(image).toHaveAttribute('src', 'https://files.example.org/show');
  await expect.poll(() => image.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'عرض', exact: true })).toBeFocused();
  expect(seen.filter((r) => r.path === '/api/documents/dc1/url')).toHaveLength(1);
  expect(surprises).toEqual([]);
});

test('a confirm 409 shows a translated message, never the English code; a wrong file type is refused before any call', async ({ page }) => {
  const types = { items: [{ id: DT, nameAr: 'بطاقة', nameEn: 'ID card', area: 'general', active: true, defaultFor: [] }], nextCursor: null };
  await page.route('https://files.example.org/**', (route) => route.fulfill({ status: 200, body: '' }));
  const seen = await openHousehold(page, meWith(STAFF, 'ar'), {
    'GET /api/document-types': types,
    [`POST /api/persons/${P1}/documents`]: { documentId: 'dc9', uploadUrl: 'https://files.example.org/up?sig=1' },
  });
  await page.route('**/api/documents/dc9/confirm', (route) => route.fulfill({ status: 409, json: { error: 'content_type_mismatch' } }));
  await page.getByRole('tab', { name: 'المستندات' }).click();
  await page.getByRole('button', { name: 'رفع مستند' }).click();
  await page.getByLabel('المستند', { exact: true }).selectOption(DT);
  await page.getByLabel('الملف').setInputFiles({ name: 'a.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') });
  await expect(page.getByRole('alert')).toContainText('JPEG');
  expect(seen.some((r) => r.path.endsWith('/documents'))).toBe(false);
  await page.getByLabel('الملف').setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
  await page.getByRole('button', { name: 'حفظ' }).click();
  await expect(page.getByRole('alert')).toContainText('نوع الملف المرفوع غير مطابق');
  await expect(page.getByRole('alert')).not.toContainText('content_type_mismatch');
});

test('the bell shows the unread count, marks a notification read, and links to its household', async ({ page }) => {
  let read = false;
  const seen = await mockApi(page, meWith(STAFF, 'en'), {
    'GET /api/notifications': () => ({ items: [{ id: 'nn1', kind: 'zakat_changes', payload: { householdId: H1 }, readAt: read ? '2026-12-11T00:00:00Z' : null, createdAt: '2026-12-10T00:00:00Z' }], unread: read ? 0 : 1 }),
    'POST /api/notifications/nn1/read': () => { read = true; return { id: 'nn1', readAt: '2026-12-11T00:00:00Z' }; },
    [`GET /api/households/${H1}`]: household(),
  });
  await page.goto('/');
  await expect(page.getByTestId('bell-count')).toHaveText('1');
  await page.getByTestId('bell').click();
  await page.getByRole('link', { name: 'Zakat status changes need a look' }).click();
  await expect(page).toHaveURL(new RegExp(`/beneficiaries/${H1}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fatima');
  expect(seen.some((r) => r.method === 'POST' && r.path === '/api/notifications/nn1/read')).toBe(true);
  await expect(page.getByTestId('bell-count')).toHaveCount(0);
  // no country in the link: the page found the household with one call for the user's one country
  expect(seen.filter((r) => r.path === `/api/households/${H1}`)).toHaveLength(1);
});

const PROGRAMS = { items: [{ id: 'c1111111-1111-4111-8111-111111111111', code: 'food', nameAr: 'غذاء', nameEn: 'Food', active: true, countryIds: [EG] }], nextCursor: null };
const withProgram = { ...row(1, 'First'), programs: [{ id: 'c1111111-1111-4111-8111-111111111111', status: 'active' }] };

test('the list shows program names and a programId filter to everyone who reads beneficiaries', async ({ page }) => {
  const seen = await mockApi(page, meWith(STAFF, 'en'), { 'GET /api/households': { items: [withProgram], nextCursor: null }, 'GET /api/programs': PROGRAMS });
  await page.goto('/beneficiaries');
  await expect(page.getByTestId('programs-cell')).toHaveText('Food');
  await page.getByLabel('Program').selectOption('c1111111-1111-4111-8111-111111111111');
  await expect(page).toHaveURL(/programId=c1111111/);
  await expect.poll(() => seen.some((r) => r.path.includes('/api/households') && r.path.includes('programId=c1111111-1111-4111-8111-111111111111'))).toBe(true);
});

test('a program not offered in the chosen country stops filtering, as the dropdown shows', async ({ page }) => {
  const seen = await mockApi(page, hq(), { 'GET /api/households': { items: [row(1, 'Mona')], nextCursor: null }, 'GET /api/programs': PROGRAMS });
  await page.goto('/beneficiaries');
  const search = page.getByRole('search');
  await search.getByLabel('Program').selectOption('c1111111-1111-4111-8111-111111111111');
  await expect.poll(() => seen.some((r) => r.path.startsWith('/api/households?') && r.path.includes('programId='))).toBe(true);
  await search.getByLabel('Country', { exact: true }).selectOption(GZ); // Food is offered in Egypt only
  await expect(search.getByLabel('Program')).toHaveValue('');
  await expect.poll(() => seen.filter((r) => r.path.startsWith('/api/households?')).at(-1)!.headers['x-country-id']).toBe(GZ);
  expect(seen.filter((r) => r.headers['x-country-id'] === GZ && r.path.includes('programId='))).toEqual([]);
});

test('a refused CSV says why and what to do', async ({ page }) => {
  await mockApi(page, hq(), { 'GET /api/households': { items: [row(1, 'Mona')], nextCursor: null } });
  await page.route('**/api/households.csv**', (r) => r.fulfill({ status: 422, json: { error: 'export_too_large', message: 'x', params: { max: '10,000' } } }));
  await page.goto('/beneficiaries');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  await expect(page.getByRole('alert')).toContainText('One CSV file holds at most 10,000 families');
});

test('a notification with a countryId opens the household with ?country= and makes no failed lookups for a multi-country user', async ({ page }) => {
  const GZ_ID = '11111111-1111-4111-8111-111111111111';
  const me = { ...meWith(STAFF, 'en'), countries: [{ countryId: GZ_ID, code: 'GZ', roles: ['case_worker'], permissions: STAFF }, { countryId: EG, code: 'EG', roles: ['case_worker'], permissions: STAFF }] };
  const statuses: number[] = [];
  await mockApi(page, me, {
    'GET /api/notifications': { items: [{ id: 'nn1', countryId: EG, kind: 'zakat_changes', payload: { householdId: H1 }, readAt: null, createdAt: '2026-12-10T00:00:00Z' }], unread: 1 },
  });
  await page.route(`**/api/households/${H1}`, (route) => {
    const ok = route.request().headers()['x-country-id'] === EG;
    statuses.push(ok ? 200 : 404);
    return ok ? route.fulfill({ json: household() }) : route.fulfill({ status: 404, json: { error: 'household not found' } });
  });
  await page.goto('/');
  await page.getByTestId('bell').click();
  await page.getByRole('link', { name: 'Zakat status changes need a look' }).click();
  await expect(page).toHaveURL(new RegExp(`/beneficiaries/${H1}\\?country=${EG}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fatima');
  expect(statuses).toEqual([200]);
});

test('without a country in the link, the page tries each country until one has the household', async ({ page }) => {
  const GZ_ID = '11111111-1111-4111-8111-111111111111';
  await mockApi(page, { ...meWith(STAFF, 'en'), countries: [{ countryId: GZ_ID, code: 'GZ', roles: ['case_worker'], permissions: STAFF }, { countryId: EG, code: 'EG', roles: ['case_worker'], permissions: STAFF }] });
  await page.route(`**/api/households/${H1}`, (route) => (route.request().headers()['x-country-id'] === EG ? route.fulfill({ json: household() }) : route.fulfill({ status: 404, json: { error: 'household not found' } })));
  await page.goto(`/beneficiaries/${H1}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fatima');
});

test('a route id that is not a UUID shows not-found and makes no household call', async ({ page }) => {
  const seen = await mockApi(page, meWith(STAFF, 'en'));
  await page.goto('/beneficiaries/not-a-uuid');
  await expect(page.getByRole('alert')).toHaveText('This record was not found.');
  await page.waitForLoadState('networkidle');
  expect(screenCalls(seen)).toEqual([]);
});

test('editing a person sends only the changed fields', async ({ page }) => {
  const seen = await openHousehold(page, meWith(STAFF, 'en'), { [`PATCH /api/persons/${P1}`]: { id: P1 } });
  await page.getByRole('row').nth(1).getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('Name (English)').fill('Fatimah');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => seen.some((r) => r.method === 'PATCH')).toBe(true);
  const patch = seen.find((r) => r.method === 'PATCH')!;
  expect(patch.path).toBe(`/api/persons/${P1}`);
  expect(patch.body).toEqual({ nameEn: 'Fatimah' });
  expect(patch.headers['x-country-id']).toBe(EG);
});

test('recording a wakalah sends scopes, consent method, wording version and onBehalfOf', async ({ page }) => {
  const seen = await openHousehold(page, meWith(STAFF, 'en'), { [`POST /api/persons/${P1}/wakalah`]: [] });
  await page.getByRole('row').nth(1).getByRole('button', { name: 'Details' }).click();
  const form = page.getByRole('form', { name: 'Record wakalah terms for this person' });
  await form.getByLabel('Rent and housing').check();
  await form.getByLabel('For themselves and their minor children').check();
  await form.getByRole('group', { name: 'How consent was given' }).getByRole('radio', { name: 'Signature' }).check();
  await form.getByLabel('Omar').check();
  await form.getByRole('button', { name: 'Record wakalah' }).click();
  await expect.poll(() => seen.some((r) => r.method === 'POST' && r.path === `/api/persons/${P1}/wakalah`)).toBe(true);
  const post = seen.find((r) => r.method === 'POST' && r.path === `/api/persons/${P1}/wakalah`)!;
  expect(post.body).toEqual({ scopes: ['rent'], consentMethod: 'signature', wordingVersion: 'v0.1', onBehalfOf: [P2] });
});

// ---- The case worker: who follows a family up ----
const AMINA = { id: 'c1111111-1111-4111-8111-111111111111', nameEn: 'Amina Rahman', nameAr: 'أمينة رحمن' };
const LEFT = { id: 'c2222222-2222-4222-8222-222222222222', nameEn: 'Left Person', nameAr: null };
const WORKERS = [{ ...AMINA, families: 1, eligible: true }, { ...LEFT, families: 12, eligible: false }];
const APPROVER = [...STAFF, 'approve_applications'];

test('a leaver\'s families: filtered from the Users link, all chosen at once and given to someone else', async ({ page }) => {
  let moved = false;
  const seen = await mockApi(page, meWith(APPROVER, 'en'), {
    'GET /api/households': () => ({ items: [{ ...row(1, 'Mona'), caseWorker: moved ? AMINA : LEFT }], nextCursor: null }),
    'GET /api/households/summary': { adults: 20, dependents: 30, total: 12 },
    'GET /api/households/case-workers': () => (moved ? [{ ...AMINA, families: 13, eligible: true }] : WORKERS),
    'POST /api/households/case-worker': () => { moved = true; return { changed: 12 }; },
  });
  await page.goto(`/beneficiaries?country=${EG}&worker=${LEFT.id}`);
  await expect(page.getByLabel('Case worker', { exact: true })).toHaveValue(LEFT.id);
  await expect(page.getByRole('row', { name: /Mona/ })).toContainText('Left Person');
  await page.getByRole('button', { name: 'Choose all (12)' }).click();
  await page.getByLabel('Assign to').selectOption({ label: 'Amina Rahman' });
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByText('Families reassigned: 12')).toBeVisible();
  const call = seen.find((r) => r.method === 'POST')!;
  expect(call.path).toBe('/api/households/case-worker');
  expect(call.body).toEqual({ caseWorkerId: AMINA.id, allOf: LEFT.id, expected: 12 });
  expect(call.headers['x-country-id']).toBe(EG);
  await expect(page.getByRole('row', { name: /Mona/ })).toContainText('Amina Rahman');
});

test('chosen families stay chosen across pages; a refusal says why, in Arabic', async ({ page }) => {
  await mockApi(page, meWith(APPROVER), {
    'GET /api/households': (r: Request) => (new URL(r.url()).searchParams.get('cursor') ? { items: [row(2, 'نور')], nextCursor: null } : { items: [row(1, 'منى')], nextCursor: 'CUR1' }),
    'GET /api/households/case-workers': WORKERS,
  });
  await page.route('**/api/households/case-worker', (r) => r.fulfill({ status: 422, json: { error: 'case_worker_not_eligible', message: 'English for logs', params: { name: 'أمينة رحمن' } } }));
  await page.goto('/beneficiaries');
  await page.getByRole('checkbox', { name: 'اختيار أسرة منى' }).check();
  await page.getByRole('button', { name: 'التالي' }).click();
  await page.getByRole('checkbox', { name: 'اختيار أسرة نور' }).check();
  await expect(page.getByText('الأسر المختارة: 2')).toBeVisible();
  await page.getByLabel('إسناد إلى').selectOption({ label: 'أمينة رحمن' });
  await page.getByRole('button', { name: 'إسناد', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('لا يمكن لـأمينة رحمن متابعة الأسر هنا');
  await expect(page.getByText('الأسر المختارة: 2')).toBeVisible();
});

test('the profile names the case worker; only an approver can change it', async ({ page }) => {
  const withWorker = { [`GET /api/households/${H1}`]: household({ caseWorkerId: AMINA.id, caseWorker: { ...AMINA, active: true } }) };
  await openHousehold(page, meWith(STAFF, 'en'), withWorker);
  await expect(page.getByTestId('case-worker')).toHaveText('Case worker: Amina Rahman');
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  const seen = await openHousehold(page, meWith(APPROVER, 'en'), { ...withWorker, 'GET /api/households/case-workers': WORKERS, 'POST /api/households/case-worker': { changed: 1 } });
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(page.getByLabel('Assign to')).toBeFocused();
  await page.getByLabel('Assign to').selectOption({ label: 'Nobody' });
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toBeFocused();
  expect(seen.find((r) => r.method === 'POST')!.body).toEqual({ caseWorkerId: null, families: [{ id: H1, from: AMINA.id }] });
});
