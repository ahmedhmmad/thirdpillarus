import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, EG, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectInlineOrder, expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const STAFF = ['dashboard', 'beneficiaries', 'records', 'records_edit', 'intake'];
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
  await mockApi(page, withLang(me, lang), { [`GET /api/households/${H1}`]: household, [`GET /api/persons/${P1}/wakalah`]: [] });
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
  await expectNoClippedText(page, '.table td, [role="tab"], .badge, h1');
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
