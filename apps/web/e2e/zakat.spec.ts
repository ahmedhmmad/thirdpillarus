import { expect, test, type Page, type Request } from '@playwright/test';
import { EG, mockApi } from './helpers';
import { wordingDraft, wordingV01, wordingV1 } from './wakalah-fixture';

const P1 = 'f1111111-1111-4111-8111-111111111111';
const P2 = 'f2222222-2222-4222-8222-222222222222';
const H1 = 'a1111111-1111-4111-8111-111111111111';

const meWith = (permissions: string[], locale: 'ar' | 'en' = 'en') => ({
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'u@example.org', name_ar: 'موظف', name_en: 'Staff', locale, isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['x'], permissions }],
});
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '2018-05-05', gender: 'male', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const household = {
  id: H1, refCode: 'TP-EG-00418', status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  members: [
    person(P1, { roleInHousehold: 'head', nameEn: 'Fatima', dob: '1990-01-01', gender: 'female' }),
    person(P2, { nameEn: 'Omar' }),
  ],
  links: [], notes: [], documents: [],
};
const settingsNow = {
  id: 's1', countryId: null, goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', priceSource: 'global', banuHashimMayReceive: false,
  reassessMonths: 12, childRule: 'follow_guardian', reason: 'r', reference: 'ref', effectiveFrom: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};

async function openPanel(page: Page, permissions: string[], extra: Record<string, unknown> = {}, before?: () => Promise<unknown>) {
  const seen = await mockApi(page, meWith(permissions), {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/wakalah`]: [],
    [`GET /api/persons/${P1}/assessments`]: { current: null, items: [] },
    'GET /api/zakat/settings': { current: settingsNow, versions: [settingsNow] },
    ...extra,
  });
  await before?.();
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('row').nth(1).getByRole('button', { name: 'Details' }).click();
  return seen;
}

test('settings: Save stays disabled until every field is filled and the preview has been viewed; an edit after the preview invalidates it', async ({ page }) => {
  const seen = await mockApi(page, meWith(['zakat_settings']), {
    'GET /api/zakat/settings': { current: null, versions: [] },
    'POST /api/zakat/settings': (r: Request) => (new URL(r.url()).searchParams.get('preview') === 'true' ? { becomeEligible: 3, becomeIneligible: 2, ineligibleWithBalance: 0 } : { id: 's9' }),
  });
  await page.goto('/zakat-settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Zakat settings' })).toBeVisible();
  // no defaults
  for (const l of ['Gold nisab (grams)', 'Silver nisab (grams)', 'Threshold metal', 'Metal price source', 'May Banu Hashim (Sayyid) receive zakat?', 'Reassess every', 'Children rule', 'Reason for this version', 'Reference (scholar or fatwa)']) {
    await expect(page.getByLabel(l)).toHaveValue('');
  }
  const save = page.getByRole('button', { name: 'Save zakat settings' });
  const preview = page.getByRole('button', { name: 'Preview the effect' });
  await expect(save).toBeDisabled();
  await expect(preview).toBeDisabled();

  await page.getByLabel('Gold nisab (grams)').fill('87.48');
  await page.getByLabel('Silver nisab (grams)').fill('612.36');
  await page.getByLabel('Threshold metal').selectOption('gold');
  await page.getByLabel('Metal price source').selectOption('local');
  await expect(page.getByText(/needs the country's own confirmed metal rates/)).toBeVisible();
  await page.getByLabel('May Banu Hashim (Sayyid) receive zakat?').selectOption('no');
  await page.getByLabel('Reassess every').selectOption('adhoc');
  await page.getByLabel('Children rule').selectOption('follow_guardian');
  await expect(preview).toBeDisabled(); // reason and reference still empty
  await page.getByLabel('Reason for this version').fill('Scholar ruling');
  await page.getByLabel('Reference (scholar or fatwa)').fill('Fatwa 12');
  await expect(preview).toBeEnabled();
  await expect(save).toBeDisabled();

  await preview.click();
  await expect(page.getByTestId('settings-preview')).toContainText('3 people would become eligible');
  await expect(page.getByTestId('settings-preview')).toContainText('2 people would stop being eligible');
  await expect(save).toBeEnabled();
  const pv = seen.find((r) => r.method === 'POST')!;
  expect(pv.path).toBe('/api/zakat/settings?preview=true');
  expect(pv.body).toEqual({
    countryId: null, goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', priceSource: 'local', banuHashimMayReceive: false,
    reassessMonths: null, childRule: 'follow_guardian', reason: 'Scholar ruling', reference: 'Fatwa 12',
  });

  await page.getByLabel('Reference (scholar or fatwa)').fill('Fatwa 13');
  await expect(save).toBeDisabled();
  await expect(page.getByTestId('settings-preview')).toHaveCount(0);
  await preview.click();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText(/Saved\. The people affected/)).toBeVisible();
  const posts = seen.filter((r) => r.method === 'POST');
  expect(posts.at(-1)!.path).toBe('/api/zakat/settings');
  expect((posts.at(-1)!.body as { reference: string }).reference).toBe('Fatwa 13');
});

test('settings: the version history is listed from the API', async ({ page }) => {
  await mockApi(page, meWith(['zakat_settings']), { 'GET /api/zakat/settings': { current: settingsNow, versions: [settingsNow] } });
  await page.goto('/zakat-settings');
  await expect(page.getByRole('table').getByText('Scholar ruling')).toHaveCount(0);
  await expect(page.getByRole('table').getByRole('cell', { name: 'ref' })).toBeVisible();
});

test('a Case Worker (no zakat_settings) has no Zakat settings nav item and the route is closed', async ({ page }) => {
  const seen = await mockApi(page, meWith(['dashboard', 'beneficiaries', 'records', 'intake', 'zakat_assessment']));
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Beneficiaries' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Zakat settings' })).toHaveCount(0);
  await page.goto('/zakat-settings');
  await expect(page.getByRole('alert')).toContainText('You do not have permission');
  expect(seen.some((r) => r.path.startsWith('/api/zakat/settings'))).toBe(false);
});

test('a user with zakat_settings sees the nav item', async ({ page }) => {
  await mockApi(page, meWith(['dashboard', 'zakat_settings']));
  await page.goto('/countries');
  await expect(page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: 'Zakat settings' })).toBeVisible();
});

test('assessment: an unsure answer shows Needs review live, never eligible; the form is prefilled from the last answers', async ({ page }) => {
  const last = { id: 'a1', answers: { muslim: 'yes', sayyid: 'no', wealth: { currency: 'EGP', monthlyIncome: '1000', cash: '500', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' } }, outcome: 'eligible', reasons: [], closeToNisab: false, kind: 'intake', detail: null, createdAt: '2026-12-01T00:00:00Z', createdBy: null };
  await openPanel(page, ['dashboard', 'beneficiaries', 'records', 'zakat_assessment'], {
    [`GET /api/persons/${P1}/assessments`]: { current: null, items: [last] },
    'GET /api/rates/for': (r: Request) => ({ id: 'e', usdPerUnit: new URL(r.url()).searchParams.get('currency') === 'XAU' ? '100.0000000000' : '0.0200000000', stale: false }),
  });
  const form = page.getByRole('form', { name: 'Zakat assessment' });
  await expect(form.getByRole('group', { name: 'Is this person Muslim?' }).getByRole('radio', { name: 'Yes', exact: true })).toBeChecked();
  await expect(form.getByLabel('Cash on hand and in bank')).toHaveValue('500');
  await expect(form.getByTestId('zakat-badge')).toHaveAttribute('data-state', 'eligible');
  await form.getByRole('group', { name: 'Is this person Muslim?' }).getByRole('radio', { name: 'Not sure' }).check();
  await expect(form.getByTestId('zakat-badge')).toHaveAttribute('data-state', 'needs_review');
  await expect(form.getByTestId('zakat-badge')).toContainText('needs review');
  await expect(page.getByRole('table', { name: 'Assessment history' })).toBeVisible();
});

test('assessment: a user who cannot read settings sees a neutral live state; a reason kind and detail are required; save posts the answers', async ({ page }) => {
  await openPanel(page, ['dashboard', 'beneficiaries', 'records', 'zakat_assessment'], {
    [`POST /api/persons/${P1}/assessments`]: { assessmentId: 'x', outcome: 'needs_review', reasons: ['unsure_answer'], closeToNisab: false },
  }, () => page.route('**/api/zakat/settings*', (r) => r.fulfill({ status: 403, json: { message: 'Forbidden' } })));
  const form = page.getByRole('form', { name: 'Zakat assessment' });
  await form.getByRole('group', { name: 'Is this person Muslim?' }).getByRole('radio', { name: 'Yes', exact: true }).check();
  await form.getByRole('group', { name: 'Is this person Sayyid / Sharif (Banu Hashim)?' }).getByRole('radio', { name: 'No', exact: true }).check();
  await expect(form.getByTestId('zakat-badge')).toHaveAttribute('data-state', 'neutral');
  await form.getByRole('button', { name: 'Save assessment' }).click();
  await expect(form.getByRole('alert').first()).toBeVisible();
  await form.getByLabel('Reason for this assessment').selectOption('change');
  await form.getByLabel('What changed?').fill('Started working');
  const rec = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes(`/api/persons/${P1}/assessments`));
  await form.getByRole('button', { name: 'Save assessment' }).click();
  const req = await rec;
  expect(req.postDataJSON()).toEqual({ answers: { muslim: 'yes', sayyid: 'no' }, kind: 'change', detail: 'Started working' });
  expect(req.headers()['x-country-id']).toBe(EG);
});

test('assessment history is readable with zakat_review alone, without the form', async ({ page }) => {
  await openPanel(page, ['dashboard', 'beneficiaries', 'records', 'zakat_review']);
  await expect(page.getByRole('form', { name: 'Zakat assessment' })).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Assessment history' }).or(page.getByText('No assessments yet.'))).toBeVisible();
});

test('wakalah: verbal_witness requires two witness names; guardian mode shows the children and the bilingual wording with the version badge', async ({ page }) => {
  const seen = await openPanel(page, ['dashboard', 'beneficiaries', 'records', 'records_edit']);
  const form = page.getByRole('form', { name: 'Record wakalah terms for this person' });
  await expect(form.getByTestId('wakalah-version')).toHaveText('Wording v0.1');
  await expect(form.getByTestId('wording-en')).toContainText('for myself, appoint Third Pillar');
  await expect(form.getByTestId('wording-ar')).toContainText('وكالةً شرعيةً');
  await expect(form.getByTestId('wording-ar')).toHaveAttribute('dir', 'rtl');
  await form.getByLabel('For themselves and their minor children').check();
  await expect(form.getByTestId('wording-en')).toContainText('as guardian of my minor children');
  await form.getByLabel('Orphan sponsorship').check();
  await expect(form.getByTestId('wording-en')).toContainText('a monthly sponsorship stipend');
  await form.getByRole('group', { name: 'How consent was given' }).getByRole('radio', { name: 'Verbal agreement with witnesses' }).check();
  await form.getByLabel('First witness name').fill('Khaled');
  await form.getByRole('button', { name: 'Record wakalah' }).click();
  await expect(form.getByText('Verbal consent needs two witness names.')).toBeVisible();
  expect(seen.some((r) => r.method === 'POST' && r.path.endsWith('/wakalah'))).toBe(false);
  await form.getByLabel('Second witness name').fill('Mona');
  await form.getByLabel('Omar').check();
  await form.getByRole('button', { name: 'Record wakalah' }).click();
  await expect.poll(() => seen.some((r) => r.method === 'POST' && r.path === `/api/persons/${P1}/wakalah`)).toBe(true);
  const post = seen.find((r) => r.method === 'POST' && r.path === `/api/persons/${P1}/wakalah`)!;
  expect(post.body).toEqual({ scopes: ['orphan'], consentMethod: 'verbal_witness', wordingVersion: 'v0.1', onBehalfOf: [P2], witnessName: 'Khaled', witnessName2: 'Mona' });
});

test('wakalah wording: a tab beside the rules shows the text in use, saves a draft and approves it with a reference', async ({ page }) => {
  let state: Record<string, unknown> = { current: wordingV01(), draft: null, versions: [wordingV01()] };
  const seen = await mockApi(page, meWith(['zakat_settings']), {
    'GET /api/zakat/settings': { current: settingsNow, versions: [settingsNow] },
    'GET /api/wakalah/wording/versions': () => state,
    'PUT /api/wakalah/wording/draft': () => { state = { ...state, draft: wordingDraft() }; return wordingDraft(); },
    'POST /api/wakalah/wording/approve': () => { state = { current: wordingV1(), draft: null, versions: [wordingV1(), wordingV01()] }; return wordingV1(); },
  });
  await page.goto('/zakat-settings');
  await page.getByRole('tab', { name: 'Wakalah wording' }).click();
  const use = page.getByTestId('wording-in-use');
  await expect(use).toContainText('v0.1');
  await expect(use).toContainText('Not yet approved');
  await expect(use).toContainText('I appoint Third Pillar as my authorized agent');
  await expect(use).toContainText('أوكّل مؤسسة الركيزة الثالثة');

  const statement = page.getByRole('group', { name: 'Statement on the registration form' });
  await statement.getByLabel('English').fill('New statement for the form.');
  await statement.getByLabel('Arabic').fill('إقرار جديد للاستمارة.');
  // Typed text survives a look at the rules.
  await page.getByRole('tab', { name: 'Zakat rules' }).click();
  await expect(page.getByLabel('Gold nisab (grams)')).toBeVisible();
  await page.getByRole('tab', { name: 'Zakat rules' }).press('ArrowRight');
  await expect(statement.getByLabel('English')).toHaveValue('New statement for the form.');

  const approval = page.getByRole('form', { name: 'Approve the draft' });
  await expect(approval.getByRole('button', { name: 'Approve' })).toBeDisabled();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Draft saved. The forms keep the wording in use until it is approved.')).toBeVisible();
  await expect(approval.getByRole('button', { name: 'Approve' })).toBeDisabled(); // no reference yet
  await approval.getByLabel('Reference (scholar or fatwa)').fill('Fatwa 12');
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved. v1.0 is now the wording in use.')).toBeVisible();
  await expect(use).toContainText('Fatwa 12');
  await page.getByTestId('wording-v0.1').locator('summary').click();
  await expect(page.getByTestId('wording-v0.1')).toContainText('I appoint Third Pillar as my authorized agent');

  expect(seen.find((r) => r.method === 'PUT')!.body).toMatchObject({ textEn: { statement: 'New statement for the form.' }, textAr: { statement: 'إقرار جديد للاستمارة.' } });
  expect(seen.find((r) => r.method === 'POST')!.body).toEqual({ reference: 'Fatwa 12', editedAt: wordingDraft().editedAt });
});
