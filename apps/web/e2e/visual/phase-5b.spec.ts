import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { dashboard, figures, fullMe, RECENT } from '../dashboard-fixtures';
import { adminMe, caseWorkerMe, countries, EG, GZ, mockApi } from '../helpers';
import { allRules, catalogue, orphanSettings } from '../program-fixtures';
import { expectContrast } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The Phase 5b screens, checked in en and ar at desktop and mobile widths: the tags screen and the program settings page, the evacuation edit
// and the outside aid tab on the profile, the program fit step of intake, and the dashboard's By tag / Outside aid / Possible same home blocks.
// (Possible same home has its own spec, home-matches.spec.ts.)
const PROG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const tag = (id: string, key: string, nameEn: string, nameAr: string, rules: unknown[], count: number, active = true) => ({ id, key, nameEn, nameAr, scope: 'person', rules, active, updatedAt: '2026-12-01T00:00:00Z', count });
const TAGS = [
  tag('a1000000-0000-4000-8000-000000000001', 'widow', 'Widow', 'أرملة', [{ field: 'sex', op: 'is', value: 'female' }, { field: 'marital', op: 'is', value: 'widowed' }, { field: 'ageYears', op: 'more_than', value: 17 }], 146),
  tag('a1000000-0000-4000-8000-000000000002', 'orphan', 'Orphan', 'يتيم', [{ field: 'fatherDeceased', op: 'is', value: true }, { field: 'ageYears', op: 'at_most', value: 17 }], 212),
  tag('a1000000-0000-4000-8000-000000000003', 'cancer_patient', 'Cancer Patient', 'مريض سرطان', [{ field: 'hasCondition', op: 'is', value: true }, { field: 'conditions', op: 'includes', value: 'cancer' }], 38),
  tag('a1000000-0000-4000-8000-000000000004', 'amputee', 'Amputee', 'مبتور الأطراف', [{ field: 'conditions', op: 'includes', value: 'amputee' }], 21, false),
];
const programsList = { items: [{ id: PROG, code: 'gca_w', nameEn: 'General Cash - Widows', nameAr: 'نقد عام للأرامل', active: true, countryIds: [GZ] }], nextCursor: null };
const tagsMe = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: [...adminMe.countries[0]!.permissions, 'tags', 'beneficiaries', 'records', 'partners', 'locations'] }] };

forEachLook('tags screen', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(tagsMe, lang), {
    'GET /api/tags': TAGS, 'GET /api/programs': programsList, 'GET /api/countries': countries,
    [`GET /api/programs/${PROG}/rules`]: { programId: PROG, rules: [{ field: 'tags', op: 'includes', value: 'widow' }], updatedAt: null },
  });
  await page.goto('/tags');
  await expect(page.locator('.page-header h1')).toHaveText(T.tags.title);
  await expect(page.locator('.tg-tab')).toHaveCount(4);
  await expect(page.getByTestId('rule-row')).toHaveCount(3);
  await expect(page.locator('a[aria-current="page"]', { hasText: T.nav.tags })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.tg-page h2, .tg-tab, .tg-fact, .tg-note, .tg-page label, .tg-save');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `tags-${lang}-${vp}`, { fullPage: true });
});

forEachLook('program settings', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const seen = await mockApi(page, withLang(tagsMe, lang), {
    'GET /api/programs': catalogue, 'GET /api/programs/rules': allRules, 'GET /api/tags': TAGS, 'GET /api/countries': countries,
    [`GET /api/programs/${PROG}/rules`]: { programId: PROG, rules: [{ field: 'tags', op: 'includes', value: 'orphan' }, { field: 'memberCount', op: 'more_than', value: 2 }], updatedAt: null },
    [`GET /api/programs/${PROG}/settings`]: orphanSettings,
    'GET /api/partners': { items: [{ id: 'm1', name: 'Masjid Al-Noor', status: 'active', programIds: [PROG] }, { id: 'm2', name: 'Hope Relief', status: 'active', programIds: [] }], nextCursor: null },
    'GET /api/locations': { items: [{ id: orphanSettings.schedule.locationId, name: 'Gaza City office', active: true }], nextCursor: null },
  });
  await page.goto(`/program-settings?in=${GZ}&program=${PROG}`);
  await expect(page.locator('.page-header h1')).toHaveText(T.programs.settings.title);
  await expect(page.locator('a[aria-current="page"]', { hasText: T.nav.programSettings })).toBeVisible();
  await expect(page.getByTestId('rule-row')).toHaveCount(2);
  await expect(page.locator('.ps-next li')).toHaveCount(4);
  await expect(page.locator('.ps-swatch')).toHaveCount(8);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.tg-card label, .tg-card h2, .ps-tile *, .ps-next li, .ps-funder');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `program-settings-${lang}-${vp}`, { fullPage: true });
  expect(seen.filter((r) => r.method !== 'GET')).toEqual([]); // looking changes nothing
});

forEachLook('new program', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(tagsMe, lang), { 'GET /api/programs': catalogue, 'GET /api/programs/rules': allRules, 'GET /api/countries': countries, 'GET /api/tags': TAGS, 'GET /api/partners': { items: [], nextCursor: null }, 'GET /api/locations': { items: [], nextCursor: null } });
  await page.goto(`/program-settings?in=${GZ}&new=1`);
  await expect(page.locator('form.pg-create')).toBeVisible();
  await expect(page.locator('.page-header h1')).toHaveText(T.programs.settings.title);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.pg-create label, .pg-create h2');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `program-new-${lang}-${vp}`, { fullPage: true });
});

// The profile: the household fixture of household.spec.ts, trimmed to the head and one child with a medical need.
const P1 = 'f1111111-1111-4111-8111-111111111111';
const P2 = 'f2222222-2222-4222-8222-222222222222';
const H1 = 'a1111111-1111-4111-8111-111111111111';
const person = (id: string, over: Record<string, unknown>) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '2018-05-05', gender: 'male', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const household = {
  id: H1, refCode: REF, status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  members: [person(P1, { roleInHousehold: 'head', nameAr: LONG_AR_NAME, nameEn: null, dob: '1990-01-01', gender: 'female' }), person(P2, { nameAr: 'عمر', nameEn: 'Omar' })],
  links: [], notes: [], documents: [],
  medicalNeeds: [{ id: 'm1', personId: P2, conditions: ['asthma'], diagnosis: 'Asthma', treatment: 'Inhaler', urgency: 'urgent', mobility: null, evacuated: true, evacuatedOn: null, monthlyCost: { minor: '15000', currency: 'EGP' } }],
};
const profileMe = { ...caseWorkerMe, countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'beneficiaries', 'records', 'records_edit', 'medical'] }] };
const profileRoutes = { [`GET /api/households/${H1}`]: household, [`GET /api/persons/${P1}/money`]: { totals: { usd: '0.00', byCurrency: [], events: 0, lastEventDate: null, pendingRateCount: 0 }, held: [], heldUsdApprox: '0.00' } };

forEachLook('evacuation edit', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(profileMe, lang), profileRoutes);
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('tab', { name: T.beneficiaries.tabs.medical }).click();
  await expect(page.getByText(T.beneficiaries.medical.evacuationMissing).first()).toBeVisible();
  await page.getByRole('button', { name: /./, exact: false }).filter({ hasText: T.beneficiaries.medical.editEvacuation }).first().click();
  await expect(page.locator('.hh-evac-edit')).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.hh-evac-edit *, .table th, .badge');
  await snap(page, `evacuation-edit-${lang}-${vp}`, { fullPage: true });
});

const AID = {
  items: [
    { id: 'e1', organisation: 'Red Crescent', aidType: 'Food parcel', amount: '150.50', currency: 'USD', fromDate: '2026-01-10', toDate: null, note: 'Monthly', createdAt: '2026-01-10T08:00:00Z' },
    { id: 'e2', organisation: 'UNRWA', aidType: 'Cash', amount: null, currency: null, fromDate: '2026-03-01', toDate: '2026-09-30', note: null, createdAt: '2026-03-01T08:00:00Z' },
  ],
};
forEachLook('outside aid', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(profileMe, lang), { ...profileRoutes, [`GET /api/households/${H1}/outside-aid`]: AID });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('tab', { name: T.outsideAid.tab }).click();
  await expect(page.getByText('Red Crescent')).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '#oa-title, .table th, .table td, .card label');
  await snap(page, `outside-aid-${lang}-${vp}`, { fullPage: true });
});

const prog = (programId: string, nameEn: string, nameAr: string, strength: string, extras: string | null) => ({
  programId, code: programId, nameEn, nameAr, strength, addedByHand: false, extras, decision: null, enrolment: null,
  reasons: strength === 'possible'
    ? [{ textEn: 'Family type is two_parents', textAr: 'نوع الأسرة: والدان', met: true }, { textEn: 'Anyone has a medical condition is yes', textAr: 'أي فرد لديه حالة طبية: نعم', met: 'unknown' }]
    : [{ textEn: 'Family type is two_parents', textAr: 'نوع الأسرة: والدان', met: true }],
});
const FIT = {
  householdId: H1, householdStatus: 'pending_review', submittedAt: null,
  snapshot: { familyType: 'two_parents', memberCount: 6, governorate: 'Gaza', housing: 'displaced', tags: [{ key: 'orphan', nameEn: 'Orphan', nameAr: 'يتيم' }] },
  programs: [prog('orph', 'Orphan Sponsorship', 'كفالة يتيم', 'strong', 'orphan'), prog('housing', 'Housing Support', 'دعم السكن', 'possible', null), prog('cash', 'General Cash Assistance', 'مساعدة نقدية عامة', 'available', 'general_cash')],
  others: [{ programId: 'food', nameEn: 'Food Parcels', nameAr: 'طرود غذائية' }],
  orphanChildren: [{ personId: P2, nameEn: 'Omar', nameAr: 'عمر', ageYears: 13 }],
  openSuggestions: [], decidable: [],
  outsideAid: [{ id: 'a1', organisation: 'Red Crescent', aidType: 'Food parcel', amount: null, currency: null, fromDate: '2026-01-10', toDate: null, note: null, createdAt: '2026-01-10T00:00:00Z' }],
};
forEachLook('program fit', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const me = { ...caseWorkerMe, countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'beneficiaries', 'intake'] }] };
  await mockApi(page, withLang(me, lang), { [`GET /api/households/${H1}/program-fit`]: FIT });
  await page.goto(`/intake/program-fit/${H1}`);
  await expect(page.locator('.page-header h1')).toHaveText(T.programFit.title);
  await expect(page.getByRole('region', { name: T.programFit.outsideAid })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.pf-page h2, .pf-page h3, .pf-fact, .badge, .pf-page button');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `program-fit-${lang}-${vp}`, { fullPage: true });
});

// After approval: the family is in one program, another was put forward and waits for an approver, and one it matches can be answered here.
forEachLook('program fit approved', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const me = { ...caseWorkerMe, countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'beneficiaries', 'records', 'intake'] }] };
  const [orph, housing, cash] = FIT.programs;
  await mockApi(page, withLang(me, lang), { [`GET /api/households/${H1}/program-fit`]: {
    ...FIT, householdStatus: 'active', openSuggestions: ['food'], decidable: ['housing', 'cash'], others: [],
    programs: [{ ...orph, enrolment: 'active' }, prog('food', 'Food Parcels', 'طرود غذائية', 'strong', null), housing, { ...cash, decision: { decision: 'not_now', reason: 'no_funding', reasonText: null, extra: {}, childPersonIds: [] } }],
  } });
  await page.goto(`/intake/program-fit/${H1}`);
  await expect(page.getByText(T.programFit.decidable)).toBeVisible();
  const card = (name: string) => page.getByRole('region', { name });
  await expect(card(lang === 'ar' ? 'كفالة يتيم' : 'Orphan Sponsorship').locator('.badge')).toHaveText([T.programFit.enrolment.active]);
  await expect(card(lang === 'ar' ? 'طرود غذائية' : 'Food Parcels').locator('.badge')).toHaveText([T.programFit.inReview, T.programFit.strength.strong]);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.pf-page h2, .pf-page h3, .pf-fact, .badge, .pf-page button');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `program-fit-approved-${lang}-${vp}`, { fullPage: true });
});

forEachLook('dashboard 5b blocks', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const f = {
    byTag: TAGS.slice(0, 3).map((x) => ({ key: x.key, name: lang === 'ar' ? x.nameAr : x.nameEn, people: x.count })),
    outsideAid: {
      households: 132, entries: 301,
      year: { households: 214, totalHouseholds: 1046, organisations: 37, people: 1036, byType: lang === 'ar'
        ? [{ type: 'طرود غذائية', households: 126 }, { type: 'نقد', households: 71 }, { type: 'كفالة أيتام', households: 48 }]
        : [{ type: 'Food parcels or vouchers', households: 126 }, { type: 'Cash', households: 71 }, { type: 'Orphan sponsorship', households: 48 }] },
      all: { households: 389, totalHouseholds: 1180, organisations: 58, people: 1842, byType: [] },
    },
    possibleSameHome: { open: 3, high: 1 },
  };
  await mockApi(page, withLang(fullMe, lang), {
    'GET /api/dashboard': dashboard({ figures: figures({}) }), 'GET /api/dashboard/recent': RECENT,
    'GET /api/dashboard/insights': { countries: [], combined: f },
  });
  await page.goto('/');
  await expect(page.getByTestId('by-tag').locator('.dash-share')).toHaveCount(3);
  await expect(page.getByTestId('outside-aid')).toContainText(T.dashboard.outsideAid.households);
  await expect(page.locator('.dash-attn-row', { hasText: T.dashboard.attention.possibleSameHome })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '[data-testid="by-tag"] *, [data-testid="outside-aid"] *, .dash-attn-row');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `dashboard-5b-${lang}-${vp}`, { fullPage: true });
});
