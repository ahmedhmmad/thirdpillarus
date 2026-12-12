import { describe, expect, it } from 'vitest';
import { adminMe, caseWorkerMe, EG, financeMe } from '../../e2e/helpers';
import type { Me } from '../features/auth/me';
import { adminHome, adminTabs, beneficiariesHome, isCurrentTab, viewTabs } from './nav';

const withPerms = (permissions: string[]): Me =>
  ({ ...financeMe, locale: 'en', countries: [{ countryId: EG, code: 'EG', roles: ['x'], permissions }] }) as Me;
const keys = (tabs: Array<{ labelKey: string }>) => tabs.map((t) => t.labelKey);

describe('admin tab row', () => {
  it('a user with only rates gets Countries then Rates', () => {
    expect(adminTabs(withPerms(['rates']))).toEqual([
      { to: '/countries', labelKey: 'nav.countries' },
      { to: '/rates', labelKey: 'nav.rates' },
    ]);
  });

  it('the admin gets Users then Countries (and Audit log)', () => {
    expect(keys(adminTabs(adminMe as Me)).slice(0, 2)).toEqual(['nav.users', 'nav.countries']);
    expect(keys(adminTabs(adminMe as Me))).toEqual(['nav.users', 'nav.countries', 'nav.audit']);
  });

  it('keeps the order Users, Countries, Zakat settings, Rates, Audit log', () => {
    expect(keys(adminTabs(withPerms(['audit', 'rates', 'zakat_settings', 'users'])))).toEqual(['nav.users', 'nav.countries', 'nav.zakatSettings', 'nav.rates', 'nav.audit']);
  });

  it('adminHome is the first tab: /users with users, otherwise /countries', () => {
    expect(adminHome(adminMe as Me)).toBe('/users');
    expect(adminHome(financeMe as Me)).toBe('/countries');
    expect(adminHome(undefined)).toBe('/countries');
  });
});

describe('beneficiary views row', () => {
  it('beneficiariesHome is /review for a zakat_review-only user and null without either permission', () => {
    expect(beneficiariesHome(withPerms(['zakat_review']))).toBe('/review');
    expect(beneficiariesHome(financeMe as Me)).toBeNull();
    expect(beneficiariesHome(caseWorkerMe as Me)).toBe('/beneficiaries');
  });

  it('a beneficiaries-only user gets All beneficiaries, Needs review and Completed reviews, without Import families', () => {
    expect(viewTabs(withPerms(['beneficiaries']))).toEqual([
      { to: '/beneficiaries', labelKey: 'nav.allBeneficiaries' },
      { to: '/review', labelKey: 'nav.review' },
      { to: '/review?view=done', labelKey: 'nav.reviewDone' },
    ]);
  });

  it('a reviewer without beneficiaries gets only the review views; an importer also gets Import families', () => {
    expect(keys(viewTabs(withPerms(['zakat_review'])))).toEqual(['nav.review', 'nav.reviewDone']);
    expect(keys(viewTabs(withPerms(['beneficiaries', 'approve_applications'])))).toEqual(['nav.allBeneficiaries', 'nav.review', 'nav.reviewDone', 'nav.import']);
  });
});

describe('current tab', () => {
  it('matches the path and the view parameter', () => {
    expect(isCurrentTab('/review', '/review', '')).toBe(true);
    expect(isCurrentTab('/review', '/review', '?view=done')).toBe(false);
    expect(isCurrentTab('/review?view=done', '/review', '?view=done&kind=x')).toBe(true);
    expect(isCurrentTab('/review?view=done', '/review', '')).toBe(false);
    expect(isCurrentTab('/users', '/countries', '')).toBe(false);
  });
});
