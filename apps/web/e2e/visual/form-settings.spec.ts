import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, GZ, mockApi } from '../helpers';
import { expectContrast } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const editor = { ...adminMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'form_editor'] }] };
const version = (o: object) => ({ id: '00000000-0000-4000-8000-000000000001', version: 3, status: 'published', overrides: {}, note: null, createdBy: adminMe.id, createdAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00.000001Z', ...o });
const settings = {
  published: version({ note: 'Reworded the housing question' }),
  draft: version({ id: '00000000-0000-4000-8000-000000000004', version: 4, status: 'draft', publishedAt: null, overrides: { housing: { labelEn: 'Where does your family sleep now?' }, area: { required: false }, 'member.schooling': { required: true } } }),
  history: [version({ note: 'Reworded the housing question' }), version({ id: '00000000-0000-4000-8000-000000000002', version: 2, status: 'archived', note: null, createdBy: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })],
};

forEachLook('form-settings', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(editor, lang), { [`GET /api/form-settings/${GZ}`]: settings });
  await page.goto('/form-settings');
  await expect(page.locator('.page-header h1')).toHaveText(T.formSettings.title);
  await expect(page.locator('.fs-row').first()).toBeVisible();
  await page.getByRole('button', { name: T.formSettings.preview }).click();
  await expect(page.locator('.fs-preview')).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.fs-row *, .fs-draft *, .fs-history *, .fs-where *, .badge');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `form-settings-${lang}-${vp}`, { fullPage: true });
});
