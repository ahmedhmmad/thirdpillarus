import { expect, test, type Locator, type Page } from '@playwright/test';
import { EG, mockApi } from './helpers';

const intakeMe = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cw@example.org', name_ar: 'موظف', name_en: 'Case Worker', locale: 'ar', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'intake', 'beneficiaries'] }],
};

const person = (page: Page, i: number) => page.locator('fieldset[data-person]').nth(i);

/** The name in both languages, four parts each. */
async function fillName(p: Locator, nameAr: string[], nameEn: string[]) {
  for (const [legend, parts] of [['الاسم (بالعربية)', nameAr], ['الاسم (بالإنجليزية)', nameEn]] as const) {
    const group = p.getByRole('group', { name: legend });
    for (const [i, label] of ['الاسم الأول', 'الأب', 'الجد', 'العائلة'].entries()) await group.getByLabel(label).fill(parts[i]!);
  }
}

/** Fills a valid single-mother form in Arabic. */
async function fillSingleMother(page: Page) {
  await page.getByLabel('أم وحيدة مع أطفال').check();
  const mother = person(page, 0);
  await fillName(mother, ['فاطمة', 'محمود', 'سالم', 'حسن'], ['Fatima', 'Mahmoud', 'Salem', 'Hasan']);
  await mother.getByLabel('رقم الهوية / جواز السفر').fill('29801010101010');
  await mother.getByLabel('تاريخ الميلاد').fill('1990-01-01');
  await mother.getByRole('group', { name: 'هل هذا الشخص مسلم؟' }).getByRole('radio', { name: 'نعم', exact: true }).check();
  await mother.getByRole('group', { name: 'هل هذا الشخص سيد / شريف (من نسل النبي ﷺ)؟' }).getByRole('radio', { name: 'لا', exact: true }).check();
  await mother.getByRole('group', { name: 'هل لدى هذا الشخص دخل أو أصول؟' }).getByRole('radio', { name: 'لا', exact: true }).check();
  await page.getByLabel('المحافظة / المدينة').fill('القاهرة');
  await page.getByLabel('المنطقة / الحي').fill('الجيزة');
  await page.getByLabel('وضع السكن الحالي').selectOption('renting');
  await page.getByLabel('الحالة الحالية للوالد الآخر').selectOption('deceased');
  await page.getByRole('group', { name: 'هل أبو الأطفال سيد / شريف (من بني هاشم)؟' }).getByRole('radio', { name: 'لا', exact: true }).check();
  await page.getByRole('button', { name: 'إضافة طفل أو معال' }).click();
  const kid = person(page, 1);
  await fillName(kid, ['عمر', 'خالد', 'يوسف', 'حسن'], ['Omar', 'Khaled', 'Yousef', 'Hasan']);
  await kid.getByLabel('لا يوجد رقم هوية').check();
  await kid.getByLabel('لماذا لا يوجد رقم هوية؟').selectOption('never_had');
  await kid.getByLabel('تاريخ الميلاد').fill('2018-05-05');
  await kid.getByLabel('الجنس').selectOption('male');
  await kid.getByRole('group', { name: 'هل هذا الطفل مسلم؟' }).getByRole('radio', { name: 'نعم', exact: true }).check();
  await page.getByLabel(/قرأت الوكالة/).check();
  await page.getByLabel(/قرأت إشعار الخصوصية/).check();
}


test('the intake page is right-to-left in Arabic, and a user without the medical permission gets no medical section', async ({ page }) => {
  await mockApi(page, intakeMe);
  await page.goto('/intake');
  await expect(page.getByRole('heading', { level: 1, name: 'استمارة مستفيد جديد' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByLabel('أم وحيدة مع أطفال').check();
  await expect(page.getByRole('heading', { name: /الاحتياجات الطبية/ })).toHaveCount(0);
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
