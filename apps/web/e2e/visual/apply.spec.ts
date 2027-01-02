import { test, type Page } from '@playwright/test';
import { SAVED, mockApply } from '../apply-fixtures';
import { FIXED_NOW, expectNoClippedText, expectNoPageOverflow, snap } from './visual';

const PAGE = '/apply.html?country=GZ';
const STEPS = ['household', 'people', 'contact', 'review'] as const;

async function open(page: Page, lang: 'ar' | 'en', o: Parameters<typeof mockApply>[1] = {}): Promise<void> {
  await page.clock.setFixedTime(new Date(FIXED_NOW));
  await mockApply(page, o);
  await page.goto(PAGE);
  await page.locator('.apl-progress, [data-testid^="notice-"], [data-testid="submitted"]').first().waitFor();
}

for (const lang of ['ar', 'en'] as const) {
  test.describe(`apply ${lang}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });

    STEPS.forEach((name, step) => {
      test(`apply ${name} ${lang} @visual`, async ({ page }) => {
        // step 0 is the blank form; the others resume a saved draft at their step (a mother with two children, her ID number kept as its last four)
        await open(page, lang, { draft: step === 0 ? null : { ...SAVED, lang, step } });
        await expectNoPageOverflow(page);
        await expectNoClippedText(page, '.apl-card *, .apl-nav *');
        await snap(page, `apply-${name}-${lang}-390`, { fullPage: true });
      });
    });

    test(`apply household of a caretaker ${lang} @visual`, async ({ page }) => {
      await open(page, lang, { draft: { ...SAVED, lang, step: 0, familyType: 'nonkin', otherParentStatus: undefined, caretaker: { description: lang === 'ar' ? 'جيران الأسرة' : 'Neighbours of the family', careSince: '2025-02-01', expectedLength: 'long_term', fatherStatus: 'missing', motherStatus: 'deceased' } } });
      await expectNoPageOverflow(page);
      await expectNoClippedText(page, '.apl-card *, .apl-nav *');
      await snap(page, `apply-caretaker-${lang}-390`, { fullPage: true });
    });

    test(`apply household with errors ${lang} @visual`, async ({ page }) => {
      await open(page, lang);
      await page.locator('.apl-primary').click();
      await page.locator('.apl-err').first().waitFor();
      await expectNoPageOverflow(page);
      await snap(page, `apply-errors-${lang}-390`, { fullPage: true });
    });

    test(`apply contact at 320 ${lang} @visual`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 740 });
      await open(page, lang, { draft: { ...SAVED, lang, step: 2 } });
      await expectNoPageOverflow(page);
      await snap(page, `apply-contact-${lang}-320`, { fullPage: true });
    });

    test(`apply notices ${lang} @visual`, async ({ page }) => {
      await open(page, lang, { config: { applicationsOpen: false, pausedMessage: { en: 'Applications are paused until the new term. Please try again next month.', ar: 'استقبال الطلبات متوقف حتى بداية الفصل الجديد. يرجى المحاولة في الشهر القادم.' } } });
      await snap(page, `apply-closed-${lang}-390`, { fullPage: true });
    });

    test(`apply expired ${lang} @visual`, async ({ page }) => {
      await open(page, lang, { draftStatus: 410 });
      await snap(page, `apply-expired-${lang}-390`, { fullPage: true });
    });

    test(`apply submitted ${lang} @visual`, async ({ page }) => {
      await open(page, lang, { draft: { ...SAVED, lang, step: 3 } });
      await page.locator('.apl-primary').click();
      await page.getByTestId('submitted').waitFor();
      await expectNoPageOverflow(page);
      await snap(page, `apply-submitted-${lang}-390`, { fullPage: true });
    });
  });
}
