import { expect, type Request } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { COL2, ITEM_DUP, ITEM_OVR, ITEM_SHEET, managerMe, PAIR } from '../distribution-review-fixtures';
import { EG, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, FIXED_NOW, forEachLook, snap, withLang } from './visual';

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
// Decided an hour before the visual specs' fixed clock (FIXED_NOW): the same day, so Undo still shows, and a stable date.
const DECIDED_AT = new Date(Date.parse(FIXED_NOW) - 60 * 60_000).toISOString();
const DENIED = item('c2222222-2222-4222-8222-222222222222', { status: 'done', decidedAt: DECIDED_AT, decidedBy: 'someone-else', decision: { decision: 'deny' } });
const APPROVED = item('c1111111-1111-4111-8111-111111111111', { status: 'done', decidedAt: DECIDED_AT, decidedBy: ME_ID, decision: { decision: 'approve' } });
// NeedsReview.dc.html tints the decision panel by mode: approve #F3F5FB, waiting list warn, deny danger (tokens).
const PANEL_TINT = { approve: 'rgb(243, 245, 251)', waiting_list: 'rgb(251, 235, 211)', deny: 'rgb(251, 227, 222)' } as const;
const PANEL_LINE = { approve: 'rgb(213, 220, 240)', waiting_list: 'rgb(240, 211, 166)', deny: 'rgb(240, 194, 184)' } as const;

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

  // NeedsReview.dc.html: the kind filters are pills; the chosen one is navy; the items are rows of one card.
  const kinds = page.getByRole('group', { name: T.review.kindsLabel });
  const all = kinds.getByRole('button', { name: new RegExp(`^${T.review.allKinds} ·`) });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveCSS('background-color', NAVY);
  await expect(all).toHaveCSS('min-block-size', '40px');
  await expect(kinds.getByRole('button', { name: T.review.kinds.safeguarding_visit })).not.toHaveCSS('background-color', NAVY);
  await expect(page.getByRole('button', { name: T.review.mine })).toHaveCSS('border-radius', '999px');
  const card = page.getByTestId('review-item');
  await expect(page.locator('.card.rv-list')).toHaveCount(1);
  await expect(card.locator('.badge.compact')).toHaveText([T.review.kinds.application, T.review.overdue]);

  // The decision panel is a tile tinted by mode; the programs are pills (real checkboxes); Confirm is primary.
  const panel = page.locator('form.tile');
  for (const [mode, name] of [['waiting_list', T.review.waitingList], ['deny', T.review.deny], ['approve', T.review.approve]] as const) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(panel).toHaveAttribute('data-mode', mode);
    await expect(panel).toHaveCSS('background-color', PANEL_TINT[mode]);
    await expect(panel).toHaveCSS('border-top-color', PANEL_LINE[mode]);
  }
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
  // The clock is fixed (forEachLook) and so is the decided date, so the meta line ("Today") is in the baseline, unmasked.
  await expect(page.getByTestId('review-item').first().locator('.rv-meta')).toContainText(lang === 'ar' ? 'اليوم' : 'Today');
  await snap(page, `review-done-${lang}-${vp}`, { fullPage: true });
});

// An application sent from a phone: what the reviewer has to know stands above the decision, and blocks nothing.
forEachLook('review-phone', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const ID = 'b3333333-3333-4333-8333-333333333333';
  await mockApi(page, withLang(me, lang), {
    'GET /api/review': { items: [item(ID, { household: { ...item('x').household, source: 'staff', people: 3 }, flags: ['device_revoked', 'staff_deactivated', 'country_locked', 'clock_gap', 'medical_not_saved'], filesWaiting: 3 })], nextCursor: null },
    [`GET /api/review/${ID}/duplicates`]: { items: [] },
  });
  await page.goto('/review');
  await page.getByRole('button', { name: T.review.deny, exact: true }).click();
  const notes = page.getByRole('region', { name: T.review.phone.title });
  await expect(notes.getByRole('listitem')).toHaveCount(6);
  await expect(notes).toContainText(T.review.phone.filesWaiting.replace('{n}', '3'));
  await page.getByLabel(T.review.denyReason).selectOption('criteria');
  await expect(page.getByRole('button', { name: T.review.confirmDeny })).toBeEnabled();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rv-dup *');
  await expectContrast(page, '.rv-dup *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `review-phone-${lang}-${vp}`, { fullPage: true });
});

// The Money view (no mockup page: it reuses the Needs review card, chip, tile and pill classes; plan call 16).
const moneyMe = { ...me, countries: [{ countryId: EG, code: 'EG', roles: ['country_manager', 'finance'], permissions: [...me.countries[0]!.permissions, 'approve_overrides', 'ledger_record_spend'] }] };
const MONEY_PERSON = { id: 'a2222222-2222-4222-8222-222222222222', nameAr: LONG_AR_NAME, nameEn: LONG_AR_NAME, householdRefCode: 'TP-EG-00418' };
const heldReversal = {
  id: 'c2222222-2222-4222-8222-222222222222', status: 'open', target: 'event', targetId: 'e1', reason: 'Logged against the wrong family; the aid went to the neighbour.',
  original: { kind: 'event', fundingSource: 'held_trust', amount: '-555.00', currency: 'EGP', usdAmount: '11.10', date: '2026-12-01', person: MONEY_PERSON },
  needs: ['country_manager', 'finance'], waitingFor: ['finance'], approvals: { manager: { by: ME_ID, at: '2026-12-11T10:00:00Z' }, finance: null },
  rejected: null, requestedBy: 'someone-else', reversalEventId: null, reversalJournalId: null, createdAt: '2026-12-05T10:00:00Z', updatedAt: '2026-12-05T10:00:00Z',
};
const poolReversal = {
  ...heldReversal, id: 'c1111111-1111-4111-8111-111111111111', original: { ...heldReversal.original, fundingSource: 'pool' },
  needs: ['country_manager'], waitingFor: ['country_manager'], approvals: { manager: null, finance: null },
};
const flaggedEvent = (id: string, flags: string[]) => ({
  id, type: 'food_parcel', typeOther: null, amount: '555.00', currency: 'EGP', usdAmount: '11.10', fundingSource: 'pool', eventDate: '2026-12-01', flags,
  createdBy: 'someone-else', person: { id: MONEY_PERSON.id, nameAr: LONG_AR_NAME, nameEn: LONG_AR_NAME }, householdRefCode: 'TP-EG-00418', program: { id: PROG, nameAr: 'غذاء', nameEn: 'Food' }, reviewReasons: [], recordedBy: null, clockGap: false,
});

// A family's reply: the "New reply" card links to the household's Communications tab and can be marked handled (by whoever may answer it).
const replyMe = { ...me, countries: me.countries.map((c) => ({ ...c, permissions: [...c.permissions, 'records_edit'] })) };
forEachLook('review-reply', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const reply = item('b2222222-2222-4222-8222-222222222222', { kind: 'reply', household: { ...item('x').household, status: 'active' } });
  await mockApi(page, withLang(replyMe, lang), { 'GET /api/review': { items: [reply], nextCursor: null } });
  await page.goto('/review');
  const card = page.getByTestId('review-item');
  await expect(card).toHaveAttribute('data-kind', 'reply');
  await expect(card.locator('.badge.compact')).toHaveText([T.review.kinds.reply, T.review.overdue]);
  await expect(card.getByRole('link', { name: T.review.readReply })).toHaveAttribute('href', /tab=reach/);
  await expect(card.getByRole('button', { name: T.review.markHandled })).toHaveCSS('background-color', NAVY);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rv-item h3, .rv-item .badge, .rv-actions a, .rv-actions button');
  await snap(page, `review-reply-${lang}-${vp}`, { fullPage: true });
});

forEachLook('review-money', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(moneyMe, lang), {
    'GET /api/money/flagged': { items: [flaggedEvent('b1111111-1111-4111-8111-111111111111', ['duplicate']), flaggedEvent('b2222222-2222-4222-8222-222222222222', ['pending_rate'])], nextCursor: null },
    'GET /api/reversals': { items: [poolReversal, heldReversal], nextCursor: null },
  });
  await page.goto('/review?view=money');
  await expect(page.getByTestId('money-reversal-item')).toHaveCount(2);
  await expect(page.getByRole('navigation', { name: T.nav.viewsLabel }).getByRole('link', { name: T.nav.review })).toHaveAttribute('aria-current', 'page');

  // The Money tab uses the same card, tile and compact badge classes as the queue; approvals are chips.
  await expect(page.getByTestId('money-flagged-item').first()).toHaveClass(/\bcard\b/);
  await expect(page.getByTestId('money-reversal-item').first().locator('.badge.compact')).not.toHaveCount(0);
  const approved = page.getByTestId('money-reversal-item').nth(1).locator('.badge', { hasText: T.review.money.state.given_by_you });
  await expect(approved).toHaveCSS('background-color', NAVY);
  await expect(page.getByTestId('money-reversal-item').nth(1).locator('.badge', { hasText: T.review.money.state.waiting })).toHaveCSS('background-color', 'rgb(251, 235, 211)');

  await page.getByRole('button', { name: T.review.money.resolve, exact: true }).click();
  await page.getByRole('button', { name: T.review.money.reject, exact: true }).first().click();
  const panels = page.locator('form.tile');
  await expect(panels).toHaveCount(2);
  await expect(panels.last()).toHaveCSS('background-color', 'rgb(251, 227, 222)');
  const confirm = page.getByRole('button', { name: T.review.money.confirmResolve });
  await expect(confirm).toHaveCSS('background-color', NAVY);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card h3, .badge');
  await expectFocusVisible(page, confirm);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `review-money-${lang}-${vp}`, { fullPage: true });
});

// The Distributions tab (no mockup page for the pair: it reuses the Needs review card, chip, tile and pill classes; the "Signed sheet missing"
// card is NeedsReview.dc.html's). Three sections; Decide opens the two handovers side by side and the outcome and reason pills.
forEachLook('review-distributions', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const D = T.review.distributions;
  await mockApi(page, withLang(managerMe, lang), {
    'GET /api/distribution-review': { items: [ITEM_SHEET, { ...ITEM_OVR, headNameEn: LONG_AR_NAME, headNameAr: LONG_AR_NAME }, ITEM_DUP], nextCursor: null },
    [`GET /api/distribution-review/duplicates/${COL2}`]: PAIR,
  });
  await page.goto('/review?view=distributions');
  await expect(page.getByTestId('distribution-review-item')).toHaveCount(3);
  for (const k of ['duplicate', 'override', 'missing_sheet'] as const) await expect(page.getByRole('heading', { level: 2, name: D.sections[k] })).toBeVisible();
  // Its pill is the pressed one in Needs review; the missing-sheet chip is the warn tone, the added family's is info.
  await expect(page.getByRole('group', { name: T.review.kindsLabel }).getByRole('button', { name: T.review.views.distributions, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('distribution-missing_sheet').locator('.badge')).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(page.getByTestId('distribution-override').getByRole('button', { name: D.acknowledge })).toHaveClass(/primary/);

  await page.getByRole('button', { name: D.decide }).click();
  const first = page.getByTestId('handover-first');
  const second = page.getByTestId('handover-second');
  await expect(second).toHaveCSS('border-top-width', '2px');
  await expect(second).toHaveCSS('border-top-color', NAVY);
  await expect(first).toHaveCSS('border-top-width', '1px');
  const a = (await first.boundingBox())!;
  const b = (await second.boundingBox())!;
  // Side by side on a desktop, stacked on a phone.
  if (vp === 'desktop') expect(Math.abs(a.y - b.y)).toBeLessThan(4);
  else expect(b.y).toBeGreaterThan(a.y + a.height - 1);
  const reverse = page.getByRole('group', { name: D.outcome.legend }).locator('label.pill-choice', { has: page.getByLabel(D.outcome.reverse) });
  await page.getByLabel(D.outcome.reverse).check();
  await expect(reverse).toHaveCSS('background-color', NAVY);
  await page.getByLabel(D.reason.other).check();
  await page.getByLabel(D.note.label).fill(lang === 'ar' ? 'سُلّمت المساعدة مرتين عن طريق الخطأ' : 'Gave it twice by mistake');
  const confirm = page.getByRole('button', { name: D.confirm });
  await expect(confirm).toBeEnabled();
  await expect(confirm).toHaveCSS('background-color', NAVY);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card h3, .badge, .rv-handover *');
  await expectFocusVisible(page, confirm);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `review-distributions-${lang}-${vp}`, { fullPage: true });
});

// NeedsReview.dc.html: program suggestion, call needed (with the next distribution and Log call), application needed, outside aid review.
forEachLook('review-kinds', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const staff = { ...me, countries: [{ ...me.countries[0]!, permissions: [...me.countries[0]!.permissions, 'records_edit', 'intake', 'invitations', 'messages'] }] };
  const household = { ...item('x').household, status: 'active', source: 'staff', people: 4 };
  const recent = new Date(Date.parse(FIXED_NOW) - 2 * 86_400_000).toISOString();
  const row = (n: number, over: Record<string, unknown>) => item(`d${n}111111-1111-4111-8111-111111111111`, { household, createdAt: recent, ...over });
  await mockApi(page, withLang(staff, lang), {
    'GET /api/review': { items: [
      row(1, { kind: 'program_suggestion', program: { id: PROG, nameAr: 'دعم السكن', nameEn: 'Housing Support', extras: null, ready: false } }),
      row(2, {
        kind: 'message_problem',
        nextDistribution: { title: lang === 'ar' ? 'طرود الشتاء' : 'Winter food parcels', date: '2026-12-16', startTime: '09:00', endTime: '15:00', lateUntil: '2026-12-23', place: lang === 'ar' ? 'المركز المجتمعي' : 'Community centre', address: lang === 'ar' ? 'بلوك 4' : 'Block 4' },
        calls: [{ id: 'k1', at: recent, by: { nameAr: 'أمينة', nameEn: 'Amina' }, reached: false, note: null }],
      }),
      row(3, { kind: 'application_needed', person: { id: 'p1', nameAr: 'أحمد', nameEn: 'Ahmad' }, note: lang === 'ar' ? 'يفضل الاتصال مساءً' : 'best reached in the evening' }),
      row(4, { kind: 'outside_aid', outsideAid: { reviewedOn: '2025-11-20', dueOn: '2026-11-20', days: -21, current: [{ organisation: lang === 'ar' ? 'لجنة الزكاة' : 'Zakat committee', aidType: lang === 'ar' ? 'طرود غذائية' : 'Food parcels' }] },
        programMatches: [{ id: 'm1', nameEn: 'Housing Support', nameAr: 'دعم السكن', inReview: false }, { id: 'm2', nameEn: 'Food Parcels', nameAr: 'طرود غذائية', inReview: true }] }),
    ], nextCursor: null },
  });
  await page.goto('/review');
  const rows = page.getByTestId('review-item');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(3).locator('.badge.compact')).toHaveText([T.review.kinds.outside_aid, T.review.overdue]);
  await expect(rows.nth(3).getByRole('link', { name: T.programBacklog.fit })).toBeVisible();
  await expect(rows.nth(1).getByRole('group', { name: T.review.call.next })).toContainText('09:00–15:00');
  await rows.nth(1).getByRole('button', { name: T.review.call.log }).click();
  await page.getByLabel(T.review.call.notReached).check();
  const save = page.getByRole('button', { name: T.review.call.save });
  await expect(save).toHaveCSS('background-color', NAVY);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rv-item h3, .rv-item .badge, .rv-actions a, .rv-actions button, .rv-next *');
  await expectFocusVisible(page, save);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `review-kinds-${lang}-${vp}`, { fullPage: true });
});
