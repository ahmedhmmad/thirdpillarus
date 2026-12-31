import { expect, test, type Page } from '@playwright/test';
import { EG, mockApi } from './helpers';
import { filler, person } from './intake-fill';

const intakeMe = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cw@example.org', name_ar: 'موظف', name_en: 'Case Worker', locale: 'ar', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'intake', 'beneficiaries'] }],
};

/** Fills a valid single-mother form in Arabic. */
async function fillSingleMother(page: Page) {
  await filler(page, 'ar').singleMother({ mother: 'فاطمة', family: 'حسن', son: 'عمر' });
  await page.getByLabel(/قرأت إشعار الخصوصية/).check();
}

test('the intake page is right-to-left in Arabic, and a user without the medical permission is asked only whether anyone needs support', async ({ page }) => {
  await mockApi(page, intakeMe);
  await page.goto('/intake');
  await expect(page.getByRole('heading', { level: 1, name: 'استمارة مستفيد جديد' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByLabel('أم وحيدة مع أطفال').check();
  const F = filler(page, 'ar');
  await F.pill(page, F.words('medicalNeed'), F.choice('medicalNeed', 'yes'));
  await expect(page.getByText(F.T.field.intake.medicalNotAsked)).toBeVisible();
  await expect(page.getByText(F.words('conditions'))).toHaveCount(0);
  await expect(person(page, 0).getByLabel('الجنس')).toHaveValue('female');
});

test('a 409 lists the possible duplicates, and Submit anyway resubmits with confirmDuplicates', async ({ page }) => {
  const seen = await mockApi(page, intakeMe, { 'POST /api/intake/drafts': { id: 'd1' } });
  const bodies: unknown[] = [];
  let n = 0;
  await page.route('**/api/intake/drafts/*/submit', async (route) => {
    bodies.push(route.request().postDataJSON());
    if (n++ === 0) {
      return route.fulfill({ status: 409, json: { error: 'possible_duplicate', matches: [{ householdId: 'h9', refCode: 'TP-EG-00001', personName: 'فاطمة', matchedOn: 'id' }] } });
    }
    return route.fulfill({ status: 201, json: { householdIds: ['h1'] } });
  });
  await page.goto('/intake');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await fillSingleMother(page);
  await person(page, 0).getByLabel('رقم الهوية / جواز السفر').fill('٢٩٨٠١٠١٠١٠١٠١');
  await expect(person(page, 0).getByLabel('رقم الهوية / جواز السفر')).toHaveValue('2980101010101');

  await page.getByRole('button', { name: 'إرسال الاستمارة' }).click();
  const list = page.getByTestId('duplicates');
  await expect(list).toBeVisible();
  await expect(list).toContainText('TP-EG-00001');
  await expect(list).toContainText('فاطمة');
  // the draft was saved (with the ID as Latin digits) before the submit. An autosave can create the draft (POST)
  // before the ID is typed, so read the last draft save (POST or PUT; the submit itself is routed above, not recorded).
  const saves = seen.filter((r) => (r.method === 'POST' && r.path === '/api/intake/drafts') || (r.method === 'PUT' && /^\/api\/intake\/drafts\/[^/?]+$/.test(r.path)));
  const saved = saves[saves.length - 1];
  expect(saved?.headers['x-country-id']).toBe(EG);
  expect(JSON.stringify(saved?.body)).toContain('"idNumber":"2980101010101"');
  expect(bodies[0]).toEqual({});

  await list.getByRole('button', { name: 'إرسال على أي حال' }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toEqual({ confirmDuplicates: true });
  await expect(page.getByRole('status')).toContainText('وحدة أسرية');
});

test('the submit button stays disabled while a person\'s consent is unticked', async ({ page }) => {
  await mockApi(page, intakeMe, { 'POST /api/intake/drafts': { id: 'd1' } });
  await page.goto('/intake');
  await fillSingleMother(page);
  const submit = page.getByRole('button', { name: 'إرسال الاستمارة' });
  await expect(submit).toBeEnabled();
  await page.locator('input[data-consent]').last().uncheck();
  await expect(submit).toBeDisabled();
});

test('Submit names every field that is still needed, and sends nothing', async ({ page }) => {
  const seen = await mockApi(page, intakeMe, { 'POST /api/intake/drafts': { id: 'd1' } });
  await page.goto('/intake');
  await fillSingleMother(page);
  const F = filler(page, 'ar');
  await F.text(page, 'buildingNumber', '');
  await person(page, 1).getByLabel(F.I.person.dob).fill('');
  await page.getByRole('button', { name: 'إرسال الاستمارة' }).click();
  const list = page.getByTestId('problems').getByRole('listitem');
  await expect(list).toHaveCount(2);
  await expect(list.filter({ hasText: F.words('buildingNumber') })).toHaveCount(1);
  await expect(list.filter({ hasText: F.I.person.dob })).toContainText('عمر');
  expect(seen.filter((r) => r.path.endsWith('/submit'))).toHaveLength(0);
});
