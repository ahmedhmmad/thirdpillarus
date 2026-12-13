import { expect, type Page } from '@playwright/test';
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

  await a1.getByLabel(I.person.nameAr).fill(LONG_AR_NAME);
  await a1.getByLabel(I.person.dob).fill('1990-01-01');
  await a1.getByLabel(I.person.muslim).selectOption('yes');
  await a1.getByLabel(I.person.sayyid).selectOption('no');
  await a1.getByLabel(I.wealth.ask).selectOption('no');
  await page.getByLabel(I.address.governorate).fill('Cairo');
  await page.getByLabel(I.address.area).fill('Giza');
  await page.getByLabel(I.address.housing).selectOption('renting');
  await page.getByLabel(I.father.status).selectOption('deceased');
  await page.getByLabel(I.father.sayyid).selectOption('no');
  await page.getByRole('button', { name: I.child.add }).click();
  const kid = person(page, 1);
  await kid.getByLabel(I.person.nameEn).fill('Omar');
  await kid.getByLabel(I.person.dob).fill('2018-05-05');
  await kid.getByLabel(I.person.gender).selectOption('male');
  await kid.getByLabel(I.person.muslimChild).selectOption('yes');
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
  await expectFocusVisible(page, a1.getByLabel(I.person.nameEn));
  await expectFocusVisible(page, privacy);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `intake-${lang}-${vp}`, { fullPage: true });
});
