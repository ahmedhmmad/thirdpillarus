import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';
import { manager } from '../distributions-fixtures';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const HID = 'a2000000-0000-4000-8000-000000000001';
const staff = { ...manager, countries: [{ ...manager.countries[0]!, permissions: ['dashboard', 'beneficiaries', 'records', 'records_edit', 'distributions'] }] };
const household = {
  id: HID, refCode: REF, status: 'active', approvedAt: '2026-02-14T00:00:00Z', familyType: null, intakeSource: 'staff', createdAt: '2026-02-01T00:00:00Z',
  members: [{ id: 'p1', roleInHousehold: 'head', nameEn: 'Fatima Abu Hasan', nameAr: LONG_AR_NAME, dob: null, gender: 'female', maritalStatus: null, idLast4: null, deceased: false, relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [] }],
  links: [], notes: [], documents: [],
};
// IDCard.dc.html: front and back at 85.6 x 54 mm. The QR image comes from a fixed token, so the pixels are stable.
forEachLook('id-card', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(staff, lang), {
    [`GET /api/households/${HID}`]: household,
    [`POST /api/households/${HID}/family-token`]: { tokenId: 't1', token: 'tp1.visual-test-token-0123456789abcdefghijklmnop', ref: REF, issuedAt: '2026-12-12T09:00:00Z' },
  });
  await page.goto(`/households/${HID}/id-card?country=${EG}`);
  await page.getByRole('button', { name: T.idCard.issue }).click();
  await page.getByRole('button', { name: T.idCard.confirm }).click();
  await expect(page.getByTestId('card-front')).toBeVisible();
  await expect(page.locator('.idc-qr img')).toHaveJSProperty('complete', true);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.idc-front *');
  await snap(page, `id-card-${lang}-${vp}`, { fullPage: true });
});
