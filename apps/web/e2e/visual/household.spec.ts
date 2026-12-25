import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, EG, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { history, money } from '../assistance-fixtures';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectInlineOrder, expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const STAFF = ['dashboard', 'beneficiaries', 'records', 'records_edit', 'intake', 'assistance_log'];
const me = { ...caseWorkerMe, countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: STAFF }] };

// The household fixture of e2e/beneficiaries.spec.ts, with the long Arabic head name, the sample ref and one missing document.
const P1 = 'f1111111-1111-4111-8111-111111111111';
const P2 = 'f2222222-2222-4222-8222-222222222222';
const H1 = 'a1111111-1111-4111-8111-111111111111';
const DT = 'd1111111-1111-4111-8111-111111111111';
const DT2 = 'd2222222-2222-4222-8222-222222222222';
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '2018-05-05', gender: 'male', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const household = {
  id: H1, refCode: REF, status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  caseWorkerId: 'c1111111-1111-4111-8111-111111111111', caseWorker: { id: 'c1111111-1111-4111-8111-111111111111', nameEn: 'Amina Rahman', nameAr: 'أمينة رحمن', active: true },
  members: [
    person(P1, { roleInHousehold: 'head', nameAr: LONG_AR_NAME, nameEn: null, dob: '1990-01-01', gender: 'female', idLast4: '1234', phones: ['+201001234567'], wakalahScopes: ['orphan', 'rent'], determination: { status: 'eligible', reason: null, validFrom: '2026-12-01T00:00:00Z', validTo: null, expired: false } }),
    person(P2, { nameAr: 'عمر', nameEn: 'Omar', determination: { status: 'eligible', reason: null, validFrom: '2026-12-01T00:00:00Z', validTo: '2026-01-01T00:00:00Z', expired: true } }),
  ],
  links: [], notes: [{ id: 'n1', personId: null, body: 'زيارة منزلية', createdAt: '2026-12-02T10:00:00Z' }],
  documents: [
    { id: 'dc1', personId: P1, documentType: { id: DT, nameAr: 'بطاقة', nameEn: 'ID card', area: 'general' }, status: 'uploaded', missingReason: null, contentType: 'application/pdf', size: 1000, uploadedAt: '2026-12-02T10:00:00Z' },
    { id: 'dc2', personId: P2, documentType: { id: DT2, nameAr: 'شهادة ميلاد', nameEn: 'Birth certificate', area: 'general' }, status: 'missing', missingReason: 'lost', contentType: null, size: null, uploadedAt: null },
  ],
};

forEachLook('household', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { [`GET /api/households/${H1}`]: household, [`GET /api/persons/${P1}/wakalah`]: [],
    [`GET /api/persons/${P1}/money`]: money({ totals: { usd: '1860.00', byCurrency: [{ currency: 'EGP', amount: '6882.00' }], events: 14, lastEventDate: '2026-10-26', pendingRateCount: 0 }, held: [{ currency: 'EGP', held: '576.00', payoutDue: '0.00', closed: false }], heldUsdApprox: '155.68' }),
    [`GET /api/households/${H1}/assistance`]: history,
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);

  // The frame (Profile.dc.html): back link, h1 = the head's name, a summary line of badges.
  const back = page.locator('main a.back-link');
  await expect(back).toHaveText(T.nav.allBeneficiaries);
  await expect(back).toHaveCSS('font-size', '14px');
  await expect(back).toHaveCSS('text-decoration-line', 'none');
  const flip = await back.locator('.chevron').evaluate((e) => getComputedStyle(e).transform);
  expect(flip).toBe(lang === 'ar' ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none');

  const h1 = page.locator('.page-header h1');
  await expect(h1).toHaveText(LONG_AR_NAME);
  await expect(h1).toHaveAttribute('dir', 'auto');
  if (vp === 'mobile') {
    const line = await h1.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect((await h1.boundingBox())!.height, 'the long name wraps').toBeGreaterThan(line * 1.5);
  }
  const summary = page.locator('.hh-summary');
  const ref = summary.locator('.badge bdi');
  await expect(ref).toHaveText(REF);
  await expect(ref).toHaveCSS('direction', 'ltr');
  await expect(summary.locator('.badge.tone-info')).toHaveText(T.beneficiaries.statuses.active);
  await expect(summary.locator('.badge.tone-tag')).toHaveText(T.intake.familyType.single_mother);
  await expect(summary.getByTestId('zakat-status').locator('.badge.tone-solid')).toBeVisible();

  // Profile.dc.html "Case worker": the name, and no button for someone who cannot change it.
  await expect(summary.getByTestId('case-worker')).toHaveText(`${T.beneficiaries.worker.label}: ${lang === 'ar' ? 'أمينة رحمن' : 'Amina Rahman'}`);
  await expect(summary.getByRole('button')).toHaveCount(0);

  // Totals (Profile.dc.html "Totals"): white tiles, 1 px line, radius 12, padding 18; 14 px label, 28 px navy figure.
  const totals = page.getByRole('region', { name: T.profileMoney.totals });
  const received = totals.getByTestId('total-received');
  await expect(received).toContainText('EGP 6,882.00');
  await expect(received).toContainText('≈ $1,860.00');
  await expect(received).toContainText(T.profileMoney.sinceIntake);
  await expect(received).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(received).toHaveCSS('border-top-width', '1px');
  await expect(received).toHaveCSS('border-top-left-radius', '12px');
  await expect(received).toHaveCSS('padding-top', '18px');
  await expect(received.locator('.hh-total-label')).toHaveCSS('font-size', '14px');
  await expect(received.locator('.hh-total-figure')).toHaveCSS('font-size', '28px');
  await expect(received.locator('.hh-total-figure')).toHaveCSS('font-weight', lang === 'ar' ? '700' : '800');
  await expect(received.locator('.hh-total-figure')).toHaveCSS('color', 'rgb(2, 21, 90)');
  await expect(received.locator('.hh-total-figure bdi')).toHaveCSS('direction', 'ltr');
  await expect(totals.getByTestId('total-events')).toContainText('14');
  await expect(totals.getByTestId('held-line')).toContainText(T.profileMoney.held);
  // "Log assistance" (Profile.dc.html:45): in the header action row, sand (#EFD3B0) with navy 700 text and a 16 px plus, 44 px tall, radius 8.
  await expect(totals.getByRole('link', { name: T.profileMoney.logAssistance })).toHaveCount(0);
  const log = page.locator('.page-header-actions').getByRole('link', { name: T.profileMoney.logAssistance });
  await expect(log).toHaveAttribute('href', `/assistance/new?personId=${P1}`);
  await expect(log).toHaveCSS('background-color', 'rgb(239, 211, 176)');
  await expect(log).toHaveCSS('color', 'rgb(2, 21, 90)');
  await expect(log).toHaveCSS('font-weight', '700');
  await expect(log).toHaveCSS('height', '44px');
  await expect(log).toHaveCSS('border-top-left-radius', '8px');
  await expect(log.locator('svg')).toHaveAttribute('width', '16');
  const lb = (await log.boundingBox())!;
  const hb = (await page.locator('.page-header').boundingBox())!;
  expect(lb.y, 'the button sits in the header').toBeGreaterThanOrEqual(hb.y - 1);
  expect(lb.y + lb.height, 'the button sits in the header').toBeLessThanOrEqual(hb.y + hb.height + 1);

  // Section tabs: underline style on a 1 px --c-line rail; the selected tab has a 3 px navy underline.
  const tablist = page.getByRole('tablist');
  await expect(tablist).toHaveCSS('border-bottom-width', '1px');
  await expect(tablist).toHaveCSS('border-bottom-color', 'rgb(230, 222, 208)');
  const selected = page.getByRole('tab', { selected: true });
  await expect(selected).toHaveText(T.beneficiaries.tabs.family);
  await expect(selected).toHaveCSS('border-bottom-width', '3px');
  await expect(selected).toHaveCSS('border-bottom-color', 'rgb(2, 21, 90)');

  // Family tab (HouseholdView.dc.html): the members table in a card, the selected member's panel beside it (below on phones).
  const table = page.locator('.hh-members');
  await expect(table.locator('.table-wrap')).toHaveCSS('overflow-x', 'auto');
  await page.getByRole('row').nth(1).getByRole('button', { name: T.beneficiaries.person.open }).click();
  const panel = page.getByTestId('person-panel');
  await expect(panel).toHaveClass(/emphasis/);
  const masked = panel.locator('.hh-id bdi');
  await expect(masked).toHaveText('••••1234');
  await expect(masked).toHaveCSS('direction', 'ltr');
  if (vp === 'desktop') {
    await expectInlineOrder(page, table, panel);
    // Every member's select button is visible beside the panel, with no sideways scrolling of the list.
    const wrap = table.locator('.table-wrap');
    const scroll = await wrap.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(scroll.scroll, 'the members list needs no horizontal scroll').toBeLessThanOrEqual(scroll.client);
    const w = (await wrap.boundingBox())!;
    const buttons = table.getByRole('button', { name: T.beneficiaries.person.open });
    await expect(buttons).toHaveCount(household.members.length);
    for (const b of await buttons.all()) {
      const box = (await b.boundingBox())!;
      expect(box.x, 'select button starts inside the list').toBeGreaterThanOrEqual(w.x - 1);
      expect(box.x + box.width, 'select button ends inside the list').toBeLessThanOrEqual(w.x + w.width + 1);
      expect(box.x + box.width, 'select button is inside the viewport').toBeLessThanOrEqual(page.viewportSize()!.width);
    }
  } else {
    const t = (await table.boundingBox())!;
    const p = (await panel.boundingBox())!;
    expect(p.y, 'the panel is below the table on phones').toBeGreaterThanOrEqual(t.y + t.height);
  }

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, [role="tab"], .badge, h1, .hh-total');
  await expectFocusVisible(page, page.getByRole('tab', { name: T.beneficiaries.tabs.documents }));
  await expectFocusVisible(page, page.getByRole('button', { name: T.beneficiaries.person.showId }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-family-${lang}-${vp}`, { fullPage: true });

  // Documents tab: a card with the table; missing documents are a warn tile.
  await page.getByRole('tab', { name: T.beneficiaries.tabs.documents }).click();
  await expect(page.locator('.card .table')).toBeVisible();
  const missing = page.locator('.tile.tone-warn');
  await expect(missing).toContainText(T.intake.docs.reasons.lost);
  await expect(missing).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, [role="tab"], .badge, h1');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-documents-${lang}-${vp}`);
});

// The Assistance history tab (Profile.dc.html "Assistance history"): a card with the wide table; a reversed event struck through.
forEachLook('household-history', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  // Profile.dc.html: one event was collected at a distribution (its name is a link), the others are manual entries; the family collected twice.
  const withDistribution = { items: history.items.map((r) => (r.id === 'e-ok' ? { ...r, distributionId: DT, distributionTitle: lang === 'ar' ? 'توزيع الطرود الغذائية الشتوية – دير البلح' : 'Winter food parcels – Deir al-Balah' } : r)), nextCursor: null };
  const opener = { ...me, countries: [{ ...me.countries[0]!, permissions: [...STAFF, 'distributions'] }] };
  await mockApi(page, withLang(opener, lang), {
    [`GET /api/households/${H1}`]: { ...household, collectedTwice: true }, [`GET /api/persons/${P1}/wakalah`]: [],
    [`GET /api/persons/${P1}/money`]: money({ totals: { usd: '150.00', byCurrency: [{ currency: 'EGP', amount: '720.00' }], events: 2, lastEventDate: '2026-10-26', pendingRateCount: 2 } }),
    [`GET /api/households/${H1}/assistance`]: withDistribution,
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await expect(page.getByTestId('pending-rate')).toBeVisible();
  await page.getByRole('tab', { name: T.history.tab }).click();
  const card = page.locator('.hh-history');
  await expect(card.getByRole('heading', { level: 2 })).toHaveText(T.history.title);
  await expect(card).toHaveCSS('border-top-left-radius', '12px');
  await expect(card.locator('.table-wrap')).toHaveCSS('overflow-x', 'auto');
  await expect(card.locator('.table th').first()).toHaveText(T.history.col.date);
  await expect(page.locator('.hh-summary .badge').filter({ hasText: T.beneficiaries.collectedTwice })).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  const distLink = page.getByTestId('event-e-ok').locator('td.hh-dist a');
  await expect(distLink).toHaveAttribute('href', `/distributions/${DT}`);
  await expect(distLink).toHaveCSS('font-weight', '600');
  await expect(page.getByTestId('event-e-held').locator('td.hh-muted')).toHaveText(T.history.manual);
  const old = page.getByTestId('event-e-old');
  await expect(old).toContainText(T.history.reversed);
  await expect(old.locator('td').first()).toHaveCSS('text-decoration-line', 'line-through');
  await expect(page.getByTestId('event-e-ok')).toContainText(T.history.flag.pending_rate);
  await expect(page.getByTestId('event-e-ok').locator('td.num bdi').first()).toHaveCSS('direction', 'ltr');
  await page.getByTestId('event-e-ok').getByRole('button', { name: T.history.requestReversal }).click();
  const panel = page.getByTestId('reverse-panel');
  await expect(panel).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, [role="tab"], .badge, h1, .hh-total, .hh-reverse');
  await expectFocusVisible(page, panel.getByRole('button', { name: T.reversal.submit }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-history-${lang}-${vp}`, { fullPage: true });
});

// Changing the case worker in place, for an approver.
forEachLook('household-case-worker', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const approver = { ...me, countries: [{ ...me.countries[0]!, permissions: [...STAFF, 'approve_applications'] }] };
  await mockApi(page, withLang(approver, lang), {
    [`GET /api/households/${H1}`]: household, [`GET /api/persons/${P1}/wakalah`]: [], [`GET /api/persons/${P1}/money`]: money({}),
    'GET /api/households/case-workers': [{ ...household.caseWorker, families: 1, eligible: true }],
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  const summary = page.locator('.hh-summary');
  await summary.getByRole('button', { name: T.beneficiaries.worker.change, exact: true }).click();
  const select = summary.getByLabel(T.beneficiaries.worker.assignTo);
  await expect(select).toBeFocused();
  await expect(select.locator('option')).toHaveCount(3);
  await expect(summary).toContainText(T.beneficiaries.worker.help);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.hh-summary *');
  await expectContrast(page, '.hh-summary *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-case-worker-${lang}-${vp}`);
});

// Deleting the family's personal data. No mockup page: the shared card, form and buttons.
const ERASURE = { id: 'e1', status: 'waiting', requestedAt: '2026-12-25T08:00:00.000Z', requestedBy: { nameEn: 'Amina Rahman', nameAr: 'أمينة رحمن' }, runAfter: '2027-01-01T08:00:00.000Z', blockers: [], erasedAt: null };
forEachLook('household-erasure', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const manager = { ...me, countries: [{ ...me.countries[0]!, permissions: [...STAFF, 'approve_applications'] }] };
  const data: Record<string, unknown> = {
    [`GET /api/households/${H1}`]: household, [`GET /api/persons/${P1}/wakalah`]: [], [`GET /api/persons/${P1}/money`]: money({}), [`GET /api/households/${H1}/assistance`]: history,
  };
  await mockApi(page, withLang(manager, lang), data);
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  const card = page.locator('section.card').filter({ has: page.getByRole('heading', { name: T.erasure.title }) });
  await card.getByRole('button', { name: T.erasure.start }).click();
  await card.getByRole('button', { name: T.erasure.submit }).click();
  await expect(card.getByText(T.erasure.err.refMismatch)).toBeVisible();
  await expect(card.getByLabel(T.erasure.typeCode)).toHaveCSS('direction', 'ltr');
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card p, .label, .field-error, button');
  await expectFocusVisible(page, card.getByRole('button', { name: T.erasure.submit }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-erasure-form-${lang}-${vp}`, { fullPage: true });

  // While it waits, with something that came up meanwhile
  data[`GET /api/households/${H1}`] = { ...household, erasure: { ...ERASURE, blockers: [{ code: 'open_distribution', clearsOn: null }, { code: 'recent_distribution', clearsOn: '2027-01-08' }] } };
  await mockApi(page, withLang(manager, lang), data);
  await page.reload();
  await expect(page.getByRole('button', { name: T.erasure.cancel })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card p, .card li, button');
  await snap(page, `household-erasure-waiting-${lang}-${vp}`);

  // Done: the notice, the code and the aid history
  data[`GET /api/households/${H1}`] = {
    ...household, status: 'inactive', familyType: null, links: [], notes: [], documents: [], erasure: { ...ERASURE, status: 'done', erasedAt: '2027-01-01T22:00:05.000Z' },
    members: [person(P1, { roleInHousehold: 'head', nameAr: 'محذوف', nameEn: 'Removed', dob: null, gender: null })],
  };
  await mockApi(page, withLang(manager, lang), data);
  await page.reload();
  await expect(page.getByRole('tab')).toHaveCount(1);
  await expect(page.locator('.hh-history')).toBeVisible();
  await expectNoPageOverflow(page);
  await snap(page, `household-erasure-done-${lang}-${vp}`);
});
