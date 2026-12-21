import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, GZ, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const sysAdmin = { ...adminMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['dashboard', 'document_types', 'users'] }] };
const items = [
  { id: 'd1', nameEn: 'Lease Agreement', nameAr: 'عقد الإيجار', area: 'general', active: true, defaultFor: ['lease'] },
  { id: 'd2', nameEn: 'Photo for ID Card', nameAr: 'صورة للبطاقة', area: 'general', active: true, defaultFor: ['portrait_photo'] },
  { id: 'd3', nameEn: 'Old Utility Bill', nameAr: 'فاتورة قديمة', area: 'general', active: false, defaultFor: [] },
  { id: 'd4', nameEn: 'Surgical Records', nameAr: 'السجلات الجراحية', area: 'medical', active: true, defaultFor: [] },
];

forEachLook('document-types', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(sysAdmin, lang), { 'GET /api/document-types': { items, nextCursor: null } });
  await page.goto('/document-types');
  await expect(page.locator('.page-header h1')).toHaveText(T.documentTypes.title);
  await expect(page.locator('.dt-list tbody tr')).toHaveCount(4);
  await page.getByRole('button', { name: T.documentTypes.new }).click();
  await page.getByLabel(T.documentTypes.nameEn).fill('Utility bill');
  await page.getByRole('switch').first().click();
  await expect(page.getByRole('alertdialog')).toContainText(T.documentTypes.confirmText);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dt-list *:not(.dt-vh), .dt-form *, .dt-confirm *, .badge');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.common.cancel, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `document-types-${lang}-${vp}`, { fullPage: true });
});
