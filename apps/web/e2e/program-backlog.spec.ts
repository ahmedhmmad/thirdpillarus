import { expect, test } from '@playwright/test';
import { countries, EG, GZ, mockApi } from './helpers';

const HH = 'a1111111-1111-4111-8111-111111111111';
const HOUSING = 'c1111111-1111-4111-8111-111111111111';
const PERMS = ['dashboard', 'beneficiaries', 'records', 'intake'];
const me = (ids: Array<[string, string]>) => ({
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'cw@example.org', name_ar: 'موظف', name_en: 'Worker', locale: 'en', isSystemAdmin: false,
  countries: ids.map(([countryId, code]) => ({ countryId, code, roles: ['case_worker'], permissions: PERMS })),
});
const match = { id: HOUSING, nameEn: 'Housing Support', nameAr: 'دعم السكن', inReview: false };
const backlog = { items: [{ householdId: HH, refCode: 'TP-GZ-00211', head: { nameEn: 'Mariam', nameAr: 'مريم' }, people: 4, programs: [match] }], nextCursor: null, families: 1, programs: [{ id: HOUSING, nameEn: match.nameEn, nameAr: match.nameAr, families: 1 }] };
const fit = (over: object) => ({
  householdId: HH, householdStatus: 'active', submittedAt: null, snapshot: { familyType: null, memberCount: 4, governorate: 'Gaza', housing: null, tags: [] },
  programs: [{ programId: HOUSING, code: 'housing', nameEn: match.nameEn, nameAr: match.nameAr, strength: 'strong', addedByHand: false, extras: null, reasons: [{ textEn: 'Household size is more than 3', textAr: 'عدد الأفراد أكثر من 3', met: true }], enrolment: null, decision: null }],
  others: [], orphanChildren: [], outsideAid: [], openSuggestions: [], decidable: [HOUSING], ...over,
});

test('from "More" to the list, to Program fit in the family\'s country, where the match is put forward', async ({ page }) => {
  let sent = false;
  const seen = await mockApi(page, me([[EG, 'EG'], [GZ, 'GZ']]), {
    'GET /api/countries': countries,
    'GET /api/program-backlog': () => (sent ? { ...backlog, items: [{ ...backlog.items[0], programs: [{ ...match, inReview: true }] }] } : backlog),
    [`GET /api/households/${HH}/program-fit`]: () => fit(sent ? { openSuggestions: [HOUSING], decidable: [] } : {}),
    [`PUT /api/households/${HH}/program-fit`]: () => { sent = true; return fit({ openSuggestions: [HOUSING], decidable: [] }); },
  });
  await page.goto('/beneficiaries/by-program');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('link', { name: 'Program matches' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Families who match a program');
  // under All countries the pills choose the country, and each list is asked for in its own
  await page.getByRole('button', { name: 'Gaza', exact: true }).click();
  await expect.poll(() => seen.filter((r) => r.path.startsWith('/api/program-backlog')).at(-1)?.headers['x-country-id']).toBe(GZ);
  await page.getByRole('link', { name: 'Open program fit: Mariam' }).click();
  await expect(page).toHaveURL(new RegExp(`/intake/program-fit/${HH}\\?country=${GZ}`));
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByRole('button', { name: 'Save decisions' }).click();
  await expect(page.getByText('Saved. The programs you confirmed now wait in Needs review for an approver.')).toBeVisible();
  const put = seen.find((r) => r.method === 'PUT')!;
  expect([put.body, put.headers['x-country-id']]).toEqual([{ decisions: [{ programId: HOUSING, decision: 'confirm' }] }, GZ]);
  await expect(page.getByText('In Needs review', { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByText('Housing Support · in Needs review')).toBeVisible();
});

test('without the Beneficiaries permission the page says what is missing', async ({ page }) => {
  const user = me([[GZ, 'GZ']]);
  await mockApi(page, { ...user, countries: [{ ...user.countries[0]!, permissions: ['dashboard'] }] }, { 'GET /api/countries': countries });
  await page.goto('/program-backlog');
  await expect(page.getByText('You do not have the Beneficiaries permission in this country.')).toBeVisible();
  await expect(page.getByTestId('backlog-family')).toHaveCount(0);
});
