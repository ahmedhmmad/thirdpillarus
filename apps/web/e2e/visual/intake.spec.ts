import { expect, type Locator, type Page } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const NAVY = 'rgb(2, 21, 90)';
const RED = 'rgb(122, 36, 20)';

const intakeMe = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cw@example.org', name_ar: 'موظف', name_en: 'Case Worker', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'intake', 'beneficiaries'] }],
};

/** One part of the name in one language ("Father's name" is also the end of "Grandfather's name"). */
const nameBox = (p: Locator, legend: string, part: string) => p.getByRole('group', { name: legend }).getByLabel(new RegExp(`^${part}`));
const person = (page: Page, i: number) => page.locator('fieldset[data-person]').nth(i);

forEachLook('intake', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const I = T.intake;
  await mockApi(page, withLang(intakeMe, lang), { 'POST /api/intake/drafts': { id: 'd1' }, 'PUT /api/intake/drafts/d1': { id: 'd1' } });
  await page.route('**/api/intake/drafts/*/submit', (route) => route.fulfill({
    status: 409,
    json: { error: 'possible_duplicate', matches: [
      { householdId: 'h9', refCode: 'TP-EG-00001', personName: LONG_AR_NAME, matchedOn: 'name_dob' },
      { householdId: 'h8', refCode: null, personName: 'Fatima', matchedOn: 'phone' },
    ] },
  }));
  await page.goto('/intake');
  await expect(page.locator('.page-header h1')).toHaveText(I.title);

  // Intake.dc.html, section 1: the family types are large selectable cards in a grid; the chosen one is navy.
  const mother = page.getByLabel(I.familyType.single_mother);
  await mother.check();
  const card = page.locator('.in-ftype', { has: mother });
  await expect(card).toHaveCSS('background-color', NAVY);
  await expect(page.locator('.in-ftype', { has: page.getByLabel(I.familyType.two_parents) })).not.toHaveCSS('background-color', NAVY);
  await expect(page.locator('.in-ftypes')).toHaveCSS('display', 'grid');

  // Each person is a tile with a header row; fields sit in a grid; required labels carry a red mark.
  const a1 = person(page, 0);
  await expect(a1).toHaveClass(/\btile\b/);
  await expect(a1.locator('.in-person-head h3')).toHaveText(I.adult.n.replace('{n}', '1'));
  await expect(a1.locator('.grid').first()).toHaveCSS('display', 'grid');
  const req = a1.locator('label', { hasText: I.person.dob }).locator('.required');
  await expect(req).toHaveCSS('color', RED);
  // The red mark is aria-hidden: screen readers learn "required" from the control (aria-required, or required radios).
  await expect(a1.getByLabel(I.person.dob)).toHaveAttribute('aria-required', 'true');
  await expect(a1.getByRole('group', { name: I.person.muslim }).getByRole('radio', { name: I.tri.yes, exact: true })).toHaveJSProperty('required', true);
  // Intake.dc.html: yes/no answers are pills (real radios); none is chosen yet, and a chosen one turns navy.
  const muslimPills = a1.getByRole('group', { name: I.person.muslim }).locator('label.pill-choice');
  await expect(muslimPills).toHaveCount(3);
  await expect(muslimPills.first()).not.toHaveCSS('background-color', NAVY);

  const fillName = async (p: Locator, nameAr: string[], nameEn: string[]) => {
    for (const [legend, parts] of [[I.person.nameAr, nameAr], [I.person.nameEn, nameEn]] as const) {
      for (const [i, part] of [I.person.part.first, I.person.part.father, I.person.part.grandfather, I.person.part.family].entries()) await nameBox(p, legend, part).fill(parts[i]!);
    }
  };
  await fillName(a1, ['فاطمة', 'محمود', 'سالم', LONG_AR_NAME.slice(0, 60)], ['Fatima', 'Mahmoud', 'Salem', 'Abu Hasan']);
  await a1.getByLabel(I.person.idNumber).fill('29801010101010');
  await a1.getByLabel(I.person.dob).fill('1990-01-01');
  await a1.getByRole('group', { name: I.person.muslim }).getByRole('radio', { name: I.tri.yes, exact: true }).check();
  await expect(muslimPills.first()).toHaveCSS('background-color', NAVY);
  await a1.getByRole('group', { name: I.person.sayyid }).getByRole('radio', { name: I.tri.no, exact: true }).check();
  await a1.getByRole('group', { name: I.wealth.ask }).getByRole('radio', { name: I.tri.no, exact: true }).check();
  await page.getByLabel(I.address.governorate).fill('Cairo');
  await page.getByLabel(I.address.area).fill('Giza');
  await page.getByLabel(I.address.housing).selectOption('renting');
  await page.getByLabel(I.father.status).selectOption('deceased');
  await page.getByRole('group', { name: I.father.sayyid }).getByRole('radio', { name: I.tri.no, exact: true }).check();
  await page.getByRole('button', { name: I.child.add }).click();
  const kid = person(page, 1);
  await fillName(kid, ['عمر', 'خالد', 'يوسف', 'أبو حسن'], ['Omar', 'Khaled', 'Yousef', 'Abu Hasan']);
  await kid.getByLabel(I.person.noId).check();
  await kid.getByLabel(I.person.noIdReason).selectOption('never_had');
  await kid.getByLabel(I.person.dob).fill('2018-05-05');
  await kid.getByLabel(I.person.gender).selectOption('male');
  await kid.getByRole('group', { name: I.person.muslimChild }).getByRole('radio', { name: I.tri.yes, exact: true }).check();
  await page.getByLabel(I.consent.wakalahAck.split('(')[0]!.trim()).check();
  const privacy = page.getByLabel(I.consent.privacyAck);
  await privacy.check();

  // The units summary is an emphasis card; the submit button is large, at the inline end.
  await expect(page.getByTestId('units-preview')).toHaveClass(/\bemphasis\b/);
  const submit = page.getByRole('button', { name: I.submit });
  await expect(submit).toHaveClass(/\blarge\b/);
  await submit.click();

  // The possible duplicates: an error notice with a table.
  const dup = page.getByTestId('duplicates');
  await expect(dup).toHaveClass(/\bnotice\b/);
  await expect(dup).toHaveClass(/\berror\b/);
  await expect(dup.locator('.table-wrap > table.table tbody tr')).toHaveCount(2);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, 'input, .tile h3, .table td');

  await expectFocusVisible(page, mother);
  await expectFocusVisible(page, nameBox(a1, I.person.nameEn, I.person.part.first));
  await expectFocusVisible(page, privacy);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `intake-${lang}-${vp}`, { fullPage: true });
});
