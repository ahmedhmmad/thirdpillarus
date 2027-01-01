import { expect, test, type Page } from '@playwright/test';
import { expectNoClippedText, expectNoPageOverflow, snap } from './visual';

const PAGE = `/apply.html?country=e#tp1.${'A'.repeat(43)}`;

for (const lang of ['ar', 'en'] as const) {
  test.describe(`unsubscribe page ${lang}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    const look = async (page: Page, name: string): Promise<void> => {
      await expectNoPageOverflow(page);
      await expectNoClippedText(page, '.apl-card *');
      await snap(page, `stop-emails-${name}-${lang}-390`, { fullPage: true });
    };

    test(`unsubscribe: ask, then done ${lang} @visual`, async ({ page }) => {
      await page.route('**/api/public/apply/email/*', (route) => route.fulfill({ status: 200, json: { language: lang, stopped: route.request().url().endsWith('/stop') } }));
      await page.goto(PAGE);
      await page.getByTestId('stop-ask').waitFor();
      await look(page, 'ask');
      await page.locator('.apl-primary').click();
      await expect(page.getByTestId('stop-done')).toBeVisible();
      await look(page, 'done');
    });
  });
}
