import { expect, test, type Page } from '@playwright/test';
import { mockApply, UPLOAD_VIEW } from '../apply-fixtures';
import { expectNoClippedText, expectNoPageOverflow, snap } from './visual';

const PAGE = `/apply.html?country=u#tp1.${'A'.repeat(43)}`;
const file = { name: 'birth-certificate.pdf', mimeType: 'application/pdf', buffer: Buffer.from('1234') };

for (const lang of ['ar', 'en'] as const) {
  test.describe(`upload page ${lang}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    const look = async (page: Page, name: string): Promise<void> => {
      await expectNoPageOverflow(page);
      await expectNoClippedText(page, '.apl-card *, .apl-nav *');
      await snap(page, `upload-${name}-${lang}-390`, { fullPage: true });
    };

    test(`upload list, then all sent ${lang} @visual`, async ({ page }) => {
      await mockApply(page, { documents: { status: 200, body: { ...UPLOAD_VIEW, language: lang } } });
      await page.goto(PAGE);
      await page.getByTestId('upload-list').waitFor();
      await page.locator('input[type="file"]').first().setInputFiles(file);
      await look(page, 'list');
      await page.locator('input[type="file"]').first().setInputFiles(file);
      await page.locator('.apl-primary').click();
      await expect(page.getByTestId('upload-done')).toBeVisible();
      await look(page, 'done');
    });

    test(`upload link expired ${lang} @visual`, async ({ page }) => {
      await mockApply(page, { documents: { status: 410, body: { code: 'link_expired', language: lang, helpline: '+970 59 000 0000', message: { en: 'This link has expired: it worked for 14 days. Ask Third Pillar for a new link.', ar: 'انتهت صلاحية هذا الرابط، فقد كان صالحًا لمدة 14 يومًا. اطلب رابطًا جديدًا من ثيرد بيلر.' } } } });
      await page.goto(PAGE);
      await page.getByTestId('notice-refused').waitFor();
      await look(page, 'expired');
    });
  });
}
