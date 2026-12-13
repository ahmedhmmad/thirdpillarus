import { expect, test, type Locator, type Page } from '@playwright/test';
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';

// Windows High Contrast (forced colours) replaces backgrounds and border colours with system colours, so a checked
// pill drawn only by its navy fill looks like an unchecked one. Each selected state must still differ visibly there.
test.use({ colorScheme: 'light' });

const intakeMe = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cw@example.org', name_ar: 'موظف', name_en: 'Case Worker', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'intake', 'beneficiaries'] }],
};

/** What forced colours leave to tell two states apart: the painted fill, text, border and outline. */
const look = (l: Locator) => l.evaluate((el) => {
  const s = getComputedStyle(el);
  return { background: s.backgroundColor, color: s.color, border: `${s.borderTopStyle} ${s.borderTopWidth} ${s.borderTopColor}`, outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` };
});

async function expectSelectedDiffers(page: Page, on: Locator, off: Locator): Promise<void> {
  expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), 'forced colours are emulated').toBe(true);
  const [a, b] = [await look(on), await look(off)];
  expect(a, `selected ${JSON.stringify(a)} looks the same as unselected ${JSON.stringify(b)}`).not.toEqual(b);
  // Forced colours map both fills to Canvas unless the selected one opts out: require a different (Highlight) fill.
  expect(a.background, 'the selected fill differs').not.toEqual(b.background);
}

test('in forced colours, a checked answer pill and family-type card differ from unchecked ones', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await mockApi(page, intakeMe);
  await page.goto('/intake');
  const I = en.intake;

  const mother = page.getByLabel(I.familyType.single_mother);
  await mother.check();
  await expectSelectedDiffers(page, page.locator('.in-ftype', { has: mother }), page.locator('.in-ftype', { has: page.getByLabel(I.familyType.two_parents) }));

  const muslim = page.locator('fieldset[data-person]').first().getByRole('group', { name: I.person.muslim });
  await muslim.getByRole('radio', { name: I.tri.yes, exact: true }).check();
  const pills = muslim.locator('label.pill-choice');
  await expectSelectedDiffers(page, pills.first(), pills.nth(1));
});

test('in forced colours, a pressed toggle pill and a selected pill tab differ from unselected ones', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/__ui');
  await expectSelectedDiffers(page, page.locator('.pill[aria-pressed="true"]').first(), page.locator('.pill[aria-pressed="false"]').first());
  const tabs = page.locator('.tabs-pills [role="tab"]');
  await expectSelectedDiffers(page, tabs.and(page.locator('[aria-selected="true"]')), tabs.and(page.locator('[aria-selected="false"]')));
});
