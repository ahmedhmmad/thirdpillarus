import { expect, test } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';
import { manager } from '../distributions-fixtures';
import { LONG_AR_NAME, REF } from './fixtures';
import { FIXED_NOW, expectNoClippedText, expectNoPageOverflow, forEachLook, settle, snap, withLang } from './visual';

const HID = 'a2000000-0000-4000-8000-000000000001';
const staff = { ...manager, countries: [{ ...manager.countries[0]!, permissions: ['dashboard', 'beneficiaries', 'records', 'records_edit', 'distributions'] }] };
// A stand-in portrait drawn here (not the mockup's photo): a data URI, so the pixels are stable.
const PORTRAIT = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 92 112"><rect width="92" height="112" fill="#E8DCCB"/><path d="M14 112C16 78 30 68 46 68S76 78 78 112Z" fill="#5B4A6B"/><ellipse cx="46" cy="50" rx="17" ry="20" fill="#C99A72"/></svg>');
const DOC = 'e0000000-0000-4000-8000-000000000001';
const holder = (personId: string, role: 'head' | 'spouse', name: string) => ({ personId, role, name });
const cards = [
  { tokenId: 't1', token: 'tp1.visual-test-token-0123456789abcdefghijklmnop', ref: REF, issuedAt: '2026-12-12T09:00:00Z', holder: holder('p1', 'head', LONG_AR_NAME) },
  { tokenId: 't2', token: 'tp1.visual-test-spouse-0123456789abcdefghijklmn', ref: REF, issuedAt: '2026-12-12T09:00:00Z', holder: holder('p2', 'spouse', 'عمر أبو حسن') },
];
const household = {
  id: HID, refCode: REF, status: 'active', approvedAt: '2026-02-14T00:00:00Z', familyType: null, intakeSource: 'staff', createdAt: '2026-02-01T00:00:00Z',
  members: [{ id: 'p1', roleInHousehold: 'head', nameEn: 'Fatima Abu Hasan', nameAr: LONG_AR_NAME, dob: null, gender: 'female', maritalStatus: null, idLast4: null, deceased: false, relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [] },
    { id: 'p2', roleInHousehold: 'spouse', nameEn: 'Omar Abu Hasan', nameAr: 'عمر أبو حسن', dob: null, gender: 'male', maritalStatus: null, idLast4: null, deceased: false, relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [] }],
  links: [], notes: [],
  documents: [{ id: DOC, personId: 'p1', documentType: { id: 'dt', nameAr: 'صورة للبطاقة الشخصية', nameEn: 'Photo for ID Card', area: 'general' }, status: 'uploaded', missingReason: null, contentType: 'image/png', size: 10, uploadedAt: '2026-02-01T00:00:00Z' }],
};
// IDCard.dc.html: front and back at 85.6 x 54 mm. The QR image comes from a fixed token, so the pixels are stable.
forEachLook('id-card', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(staff, lang), {
    [`GET /api/households/${HID}`]: household,
    [`POST /api/households/${HID}/family-token`]: { ...cards[0]!, cards },
    [`GET /api/documents/${DOC}/url`]: { url: PORTRAIT },
    'GET /api/document-types': { items: [{ id: 'dt', nameEn: 'Portrait', nameAr: 'صورة', area: 'general', active: true, defaultFor: ['portrait_photo'] }], nextCursor: null },
  });
  await page.goto(`/households/${HID}/id-card?country=${EG}`);
  await page.getByRole('button', { name: T.idCard.issue }).click();
  await page.getByRole('button', { name: T.idCard.confirm }).click();
    await expect(page.locator('.idc-qr img').first()).toHaveJSProperty('complete', true);
  await expect(page.getByTestId('card-front')).toHaveCount(2);
  await expect(page.locator('.idc-photo img')).toHaveJSProperty('complete', true);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.idc-front *');
  await snap(page, `id-card-${lang}-${vp}`, { fullPage: true });
});

// The 300 dpi look of the card itself (3.125 x the CSS pixel), the scale of the printed scan: the spouse front and the back, side by side.
for (const lang of ['en', 'ar'] as const) {
  test.describe(`id-card print scale ${lang}`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 300 / 96, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    test(`id-card print scale ${lang} @visual`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(FIXED_NOW));
      await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
      await mockApi(page, withLang(staff, lang), {
        [`GET /api/households/${HID}`]: household,
        [`POST /api/households/${HID}/family-token`]: { ...cards[0]!, cards },
        [`GET /api/documents/${DOC}/url`]: { url: PORTRAIT },
    'GET /api/document-types': { items: [{ id: 'dt', nameEn: 'Portrait', nameAr: 'صورة', area: 'general', active: true, defaultFor: ['portrait_photo'] }], nextCursor: null },
      });
      await page.goto(`/households/${HID}/id-card?country=${EG}`);
      await page.getByRole('button', { name: (lang === 'ar' ? ar : en).idCard.issue }).click();
      await page.getByRole('button', { name: (lang === 'ar' ? ar : en).idCard.confirm }).click();
      await expect(page.locator('.idc-photo img')).toHaveJSProperty('complete', true);
      if (process.platform !== 'linux') return;
      await settle(page);
      await expect(page.getByTestId('card-front').nth(1)).toHaveScreenshot(`id-card-spouse-front-300dpi-${lang}.png`);
      await expect(page.getByTestId('card-back').first()).toHaveScreenshot(`id-card-back-300dpi-${lang}.png`);
    });
  });
}
