import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const me = { ...caseWorkerMe, countries: caseWorkerMe.countries.map((c) => ({ ...c, permissions: ['dashboard', 'beneficiaries', 'records_edit'] })) };
const fam = (n: string, nameEn: string, nameAr: string, details: string, at: string, sharesWith: string | null) => ({
  id: `a${n}000000-0000-4000-8000-000000000000`, refCode: `TP-GZ-00${n}`, headNameEn: nameEn, headNameAr: nameAr, address: { governorate: 'Gaza', area: 'Deir al-Balah', details },
  people: 5, registeredAt: at, sharesWith, caseWorker: 'Amal Haddad',
});
const VIEW = {
  totals: { waiting: 2, linkedThisMonth: 12, familiesSharing: 87 },
  items: [
    { id: 'b1000000-0000-4000-8000-000000000001', strength: 'high', reasons: ['same_area', 'same_name', 'same_units', 'both_share'], status: 'open', assignedTo: null, decidedAt: null,
      families: [fam('418', 'Fatima A.', LONG_AR_NAME, 'UNRWA school, Classroom 4', '2026-02-14T00:00:00Z', 'unrelated'), fam('611', 'Nour S.', 'نور س.', 'UNRWA school, Classroom 4', '2026-10-24T00:00:00Z', 'unrelated')] },
    { id: 'b1000000-0000-4000-8000-000000000002', strength: 'high', reasons: ['same_area', 'same_name', 'same_units'], status: 'visit', assignedTo: 'Amal Haddad', decidedAt: '2026-12-20T00:00:00Z',
      families: [fam('502', 'Samira H.', 'سميرة ح.', 'عمارة الأمل ط3 شقة 7', '2026-03-02T00:00:00Z', 'related'), fam('590', 'Huda K.', 'هدى ك.', 'بناية الامل الطابق 3 شقه 7', '2026-09-18T00:00:00Z', null)] },
    { id: 'b1000000-0000-4000-8000-000000000003', strength: 'medium', reasons: ['same_area', 'same_name', 'unit_digits_swapped'], status: 'dismissed', assignedTo: null, decidedAt: '2026-12-19T00:00:00Z',
      families: [fam('233', 'Ibrahim Q.', 'إبراهيم ق.', 'Mawasi camp, Tent B-12', '2026-01-11T00:00:00Z', 'none'), fam('290', 'Reem A.', 'ريم أ.', 'Mawasi camp, Tent B-21', '2026-02-06T00:00:00Z', 'none')] },
  ],
};

forEachLook('home matches', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/home-matches': VIEW });
  await page.goto('/home-matches');
  await expect(page.locator('.page-header h1')).toHaveText(T.homeMatches.title);
  await expect(page.locator('.hm-kpi')).toHaveCount(3);
  await expect(page.locator('.hm-card')).toHaveCount(3);
  await expect(page.locator('.hm-card').first().getByRole('button', { name: T.homeMatches.action.link })).toBeVisible();
  await expect(page.locator('.hm-result-visit')).toHaveText(T.homeMatches.result.visit.replace('{name}', 'Amal Haddad'));
  await expect(page.locator('a[aria-current="page"]', { hasText: T.nav.beneficiaries })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.hm-card p, .hm-card button, .badge');
  await expectFocusVisible(page, page.locator('.hm-card button').first());
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `home-matches-${lang}-${vp}`);
});
