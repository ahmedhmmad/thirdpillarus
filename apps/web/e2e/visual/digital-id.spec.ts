import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { FIXED_NOW, expectNoClippedText, expectNoPageOverflow, settle, snap } from './visual';

const TOKEN = 'tp1.visual-test-digital-0123456789abcdefghijklmnop';
const card = (egypt: boolean) => ({
  household: egypt
    ? { refCode: 'TP-EG-00142', displayName: 'منى خليل', size: 4, country: { code: 'EG', nameAr: 'مصر', nameEn: 'Egypt' } }
    : { refCode: 'TP-GZ-00418', displayName: 'فاطمة أبو حسن', size: 5, country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza' } },
  holder: egypt ? { name: 'منى خليل', nameAr: 'منى خليل', nameEn: 'Mona Khalil', role: 'head' } : { name: 'فاطمة أبو حسن', nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head' },
  members: egypt ? [{ nameAr: 'يوسف', nameEn: 'Youssef' }, { nameAr: 'هناء', nameEn: 'Hana' }, { nameAr: 'كريم', nameEn: 'Karim' }]
    : [{ nameAr: 'عمر', nameEn: 'Omar' }, { nameAr: 'مريم', nameEn: 'Maryam' }, { nameAr: 'يحيى', nameEn: 'Yahya' }, { nameAr: 'سلمى', nameEn: 'Salma' }],
  programs: egypt ? [{ nameAr: 'مساعدة نقدية عامة – أرامل', nameEn: 'General Cash Assistance – Widows' }, { nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship' }]
    : [{ nameAr: 'دعم الأرامل', nameEn: 'Widow Support' }, { nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship' }],
  beneficiarySince: egypt ? '2026-03-03' : '2026-02-14',
  nextDistributions: [egypt
    ? { name: 'Monthly Cash Assistance', date: '2026-12-07', start: '10:00', end: '14:00', location: { name: 'Al-Rahma community hall, 7th District', address: 'Nasr City, Cairo' } }
    : { name: 'Winter Food Parcels', date: '2026-10-30', start: '09:00', end: '15:00', location: { name: 'Community centre, Block 4', address: 'Deir al-Balah' } }],
  qrToken: TOKEN,
});

async function open(page: Page, body: unknown, status = 200) {
  await page.route('**/api/public/digital-id', (route) => route.fulfill({ status, json: body }));
  await page.goto(`/id.html#${TOKEN}`);
}

for (const [variant, egypt] of [['default', false], ['egypt', true]] as const) {
  for (const lang of ['en', 'ar'] as const) {
    test.describe(`digital-id ${variant} ${lang}`, () => {
      test.use({ viewport: { width: 390, height: 844 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
      test(`digital-id ${variant} ${lang} @visual`, async ({ page }) => {
        await page.clock.setFixedTime(new Date(FIXED_NOW));
        await open(page, card(egypt));
        await expect(page.getByTestId('digital-id')).toBeVisible();
        await expectNoPageOverflow(page);
        await expectNoClippedText(page, '.pid-card *');
        await snap(page, `digital-id-${variant}-${lang}`, { fullPage: true });
      });
    });
  }
}

test.describe('digital id phones', () => {
  for (const width of [320, 360, 390, 412, 430]) {
    test(`no sideways scroll at ${width} px, and the QR is in view at 360 wide`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await open(page, card(false));
      await expect(page.getByTestId('digital-id')).toBeVisible();
      await expectNoPageOverflow(page);
      const qr = await page.locator('.pid-qr').boundingBox();
      expect(qr!.width).toBeGreaterThanOrEqual(width === 320 ? 160 : 184);
      if (width === 360) {
        // visible without scrolling at 360 x 740
        expect(qr!.y + qr!.height).toBeLessThanOrEqual(740);
      }
    });
  }

  test('Save to phone downloads a PNG 1080 px wide', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, card(false));
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Save to phone|حفظ على الهاتف/ }).click()]);
    expect(download.suggestedFilename()).toBe('family-id-TP-GZ-00418.png');
    const png = readFileSync((await download.path())!);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1080); // IHDR width
  });

  test('an invalid link shows the neutral page and makes no staff request', async ({ page }) => {
    const seen: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/api/')) seen.push(new URL(r.url()).pathname); });
    await open(page, { code: 'link_not_valid' }, 404);
    await expect(page.getByTestId('notice-invalid')).toBeVisible();
    expect(seen).toEqual(['/api/public/digital-id']);
  });

  test('makes no request outside the site', async ({ page }) => {
    const external: string[] = [];
    page.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== 'http://localhost:4173') external.push(r.url()); });
    await open(page, card(true));
    await settle(page);
    expect(external).toEqual([]);
  });
});
