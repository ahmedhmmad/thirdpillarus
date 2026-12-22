import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, countries, EG, GZ, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// Program matches (behind "More"): the families of one country that match a program they are not in, in the look of Needs review.
const perms = ['dashboard', 'beneficiaries', 'records', 'intake'];
const me = { ...caseWorkerMe, countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: perms }, { countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: perms }] };
const P = {
  housing: { id: 'c1111111-1111-4111-8111-111111111111', nameEn: 'Housing Support', nameAr: 'دعم السكن' },
  food: { id: 'c2222222-2222-4222-8222-222222222222', nameEn: 'Food Parcels', nameAr: 'طرود غذائية' },
};
const family = (n: number, nameEn: string, nameAr: string, people: number, programs: object[]) => ({ householdId: `a${n}111111-1111-4111-8111-111111111111`, refCode: `TP-GZ-0021${n}`, head: { nameEn, nameAr }, people, programs });
const BACKLOG = {
  items: [
    family(1, 'Fatima Al-Masri', 'فاطمة المصري', 6, [{ ...P.food, inReview: true }, { ...P.housing, inReview: false }]),
    family(2, LONG_AR_NAME, LONG_AR_NAME, 1, [{ ...P.housing, inReview: false }]),
    family(3, 'Samir Odeh', 'سمير عودة', 4, [{ ...P.food, inReview: false }]),
  ],
  nextCursor: 'more', families: 63, programs: [{ ...P.food, families: 41 }, { ...P.housing, families: 28 }],
};

forEachLook('program backlog', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/countries': countries, 'GET /api/program-backlog': BACKLOG });
  await page.goto(`/program-backlog?in=${GZ}`);
  await expect(page.locator('.page-header h1')).toHaveText(T.programBacklog.title);
  await expect(page.getByTestId('backlog-family')).toHaveCount(3);
  await expect(page.getByRole('group', { name: T.programBacklog.filter }).getByRole('button')).toHaveText([`${T.programBacklog.all} · 63`, /41$/, /28$/]);
  await expect(page.locator('.section-nav-more > button')).toHaveAttribute('data-current', 'true');
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rv-item h2, .rv-item .badge, .rv-actions a, .pill');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.locator('.rv-actions a').first());
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `program-backlog-${lang}-${vp}`, { fullPage: true });
});
