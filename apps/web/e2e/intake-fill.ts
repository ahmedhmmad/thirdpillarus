import type { Locator, Page } from '@playwright/test';
import { INTAKE_CHOICES, INTAKE_QUESTION } from '@bms/shared';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };

type Lang = 'ar' | 'en';
type Scope = Page | Locator;
export const person = (page: Page, i: number) => page.locator('fieldset[data-person]').nth(i);

/** Fills the staff form by the words on it, in either language. */
export function filler(page: Page, lang: Lang) {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const I = T.intake;
  const words = (id: string) => INTAKE_QUESTION.get(id)!.label[lang];
  const choice = (id: string, v: string) => INTAKE_CHOICES[INTAKE_QUESTION.get(id)!.choices!]![v]![lang];
  const pill = (s: Scope, question: string, option: string) => s.getByRole('group', { name: question, exact: true }).getByRole('radio', { name: option, exact: true }).check();
  const text = (s: Scope, id: string, v: string) => s.getByLabel(words(id), { exact: true }).fill(v);
  /** Every required document still open: "I don't have this now", being issued. */
  const noPapers = async () => {
    const boxes = page.getByLabel(T.field.intake.docNotNow, { exact: true });
    for (let i = 0, n = await boxes.count(); i < n; i += 1) await boxes.nth(i).check();
    const why = page.locator('[data-doc] select');
    for (let i = 0, n = await why.count(); i < n; i += 1) await why.nth(i).selectOption('being_issued');
  };
  const name = async (p: Locator, first: string, family: string) => {
    const box = p.getByRole('group', { name: lang === 'ar' ? I.person.nameAr : I.person.nameEn });
    await box.getByLabel(I.person.part.first).fill(first);
    await box.getByLabel(I.person.part.family).fill(family);
  };
  /** A widow in Egypt and her son, who both agree, with everything the form asks for but the privacy notice. */
  const singleMother = async (o: { mother: string; family: string; son: string }) => {
    await page.getByLabel(I.familyType.single_mother).check();
    await text(page, 'adultsInHome', '1');
    await text(page, 'otherFamilies', '0');
    const mother = person(page, 0);
    await name(mother, o.mother, o.family);
    await mother.getByLabel(I.person.idNumber).fill('29801010101010');
    await mother.getByLabel(I.person.dob).fill('1990-01-01');
    await mother.getByLabel(I.person.phone).fill('01001234567');
    await mother.getByLabel(I.person.marital).selectOption('widowed');
    await pill(mother, I.person.muslim, I.tri.yes);
    await pill(mother, I.person.sayyid, I.tri.no);
    await pill(mother, words('cameFromGaza'), choice('cameFromGaza', 'yes'));
    await text(mother, 'arrivalDate', '2024-02-02');
    await pill(mother, I.wealth.ask, I.tri.no);
    await page.getByLabel(I.address.governorate).fill(lang === 'ar' ? 'القاهرة' : 'Cairo');
    await page.getByLabel(I.address.area).fill(lang === 'ar' ? 'الجيزة' : 'Giza');
    await text(page, 'buildingName', lang === 'ar' ? 'شارع النيل' : 'Nile Street');
    await text(page, 'buildingNumber', '12');
    await text(page, 'apartment', '4');
    await page.getByLabel(I.address.housing).selectOption('renting');
    await text(page, 'rent', '3500');
    await text(page, 'rentingSince', '2024-03-01');
    await text(page, 'ownChildren', '1');
    await text(page, 'otherChildren', '0');
    // the father's status follows from "widowed"
    await pill(page, I.father.sayyid, I.tri.no);
    await text(page, 'fatherName', lang === 'ar' ? 'خالد حسن' : 'Khaled Hasan');
    await text(page, 'fatherDeathDate', '2024-01-10');
    await pill(page, words('fatherDeathPlace'), choice('fatherDeathPlace', Object.keys(INTAKE_CHOICES[INTAKE_QUESTION.get('fatherDeathPlace')!.choices!]!)[0]!));
    await page.getByLabel(words('fatherDeathCause'), { exact: true }).selectOption({ index: 1 });
    await page.getByRole('button', { name: I.child.add }).click();
    const kid = person(page, 1);
    await name(kid, o.son, o.family);
    await kid.getByLabel(I.person.dob).fill('2018-05-05');
    await kid.getByLabel(I.person.relation).selectOption('son');
    await kid.getByLabel(I.child.schooling).selectOption('not_in_school');
    await pill(kid, I.person.muslimChild, I.tri.yes);
    await pill(kid, I.wealth.askChild, I.tri.no);
    const gaza = kid.getByRole('group', { name: words('cameFromGaza'), exact: true });
    if (await gaza.count()) await gaza.getByRole('radio', { name: choice('cameFromGaza', 'yes'), exact: true }).check();
    await pill(page, words('medicalNeed'), choice('medicalNeed', 'no'));
    await pill(page, words('aidReceived'), choice('aidReceived', 'no'));
    await noPapers();
    for (const box of await page.locator('input[data-consent]').all()) await box.check();
    await page.locator('label', { hasText: I.consent.wakalahAck.split('(')[0]!.trim() }).getByRole('checkbox').check();
  };
  return { T, I, words, choice, pill, text, name, noPapers, singleMother };
}
