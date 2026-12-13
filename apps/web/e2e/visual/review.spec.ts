import { expect, type Request } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const NAVY = 'rgb(2, 21, 90)';
const ME_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const me = {
  id: ME_ID, email: 'cm@example.org', name_ar: 'مدير', name_en: 'Manager', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'records', 'approve_applications', 'programs'] }],
};
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: 'application', status: 'open',
  household: { id: 'a1111111-1111-4111-8111-111111111111', refCode: 'TP-EG-00418', status: 'pending_review', familyType: 'single_mother', head: { nameAr: LONG_AR_NAME, nameEn: LONG_AR_NAME } },
  person: null, zakat: null, assignedTo: null, createdAt: '2026-12-01T10:00:00Z', decidedAt: null, decidedBy: null, decision: null, ...over,
});
const programs = { items: [{ id: PROG, code: 'food', nameAr: 'غذاء', nameEn: 'Food', active: true, countryIds: [EG] }], nextCursor: null };
const DENIED = item('c2222222-2222-4222-8222-222222222222', { status: 'done', decidedAt: new Date().toISOString(), decidedBy: 'someone-else', decision: { decision: 'deny' } });
const APPROVED = item('c1111111-1111-4111-8111-111111111111', { status: 'done', decidedAt: new Date().toISOString(), decidedBy: ME_ID, decision: { decision: 'approve' } });

forEachLook('review', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), {
    'GET /api/review': (r: Request) => (new URL(r.url()).searchParams.get('view') === 'done'
      ? { items: [APPROVED, DENIED], nextCursor: null }
      : { items: [item('b1111111-1111-4111-8111-111111111111')], nextCursor: null }),
    'GET /api/programs': programs,
  });
  await page.goto('/review');
  await expect(page.getByTestId('review-item')).toHaveCount(1);

  // NeedsReview.dc.html: the kind filters are pills; the chosen one is navy; each item is a card.
  const all = page.getByRole('button', { name: T.review.allKinds });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveCSS('background-color', NAVY);
  await expect(all).toHaveCSS('min-block-size', '40px');
  await expect(page.getByRole('button', { name: T.review.kinds.safeguarding_visit })).not.toHaveCSS('background-color', NAVY);
  await expect(page.getByRole('button', { name: T.review.mine })).toHaveCSS('border-radius', '999px');
  const card = page.getByTestId('review-item');
  await expect(card).toHaveClass(/\bcard\b/);
  await expect(card.locator('.badge.compact')).toHaveCount(1);

  // The decision panel is a tile; the programs are pills (real checkboxes); Confirm is primary.
  await page.getByRole('button', { name: T.review.approve, exact: true }).click();
  const panel = page.locator('form.tile');
  await expect(panel).toBeVisible();
  const FOOD = lang === 'ar' ? 'غذاء' : 'Food';
  const food = panel.locator('label.pill-choice', { has: page.getByLabel(FOOD) });
  await expect(food).toHaveCount(1);
  await page.getByLabel(FOOD).check();
  await expect(food).toHaveCSS('background-color', NAVY);
  await page.getByLabel(T.review.meetingDate).fill('2026-12-10');
  await page.getByLabel(T.review.meetingMethod).selectOption('in_person');
  const confirm = page.getByRole('button', { name: T.review.confirmApprove });
  await expect(confirm).toBeEnabled();
  await expect(confirm).toHaveCSS('background-color', NAVY);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card h3, .badge, .table td');
  await expectFocusVisible(page, all);
  await expectFocusVisible(page, confirm);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `review-${lang}-${vp}`, { fullPage: true });

  // CompletedReviews.dc.html: decided items show the outcome badge; a denied one is red.
  await page.goto('/review?view=done');
  await expect(page.getByTestId('review-item')).toHaveCount(2);
  const denied = page.getByTestId('review-item').nth(1).getByTestId('review-result').locator('.badge');
  await expect(denied).toHaveText(T.review.result.deny);
  await expect(denied).toHaveCSS('background-color', 'rgb(251, 227, 222)');
  await expect(page.getByRole('button', { name: T.review.undo })).toHaveCount(1);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card h3, .badge, .table td');
  // The decided date is today's date: mask it so the baseline is stable.
  await snap(page, `review-done-${lang}-${vp}`, { fullPage: true, mask: [page.locator('.rv-meta')] });
});
