import { describe, expect, it } from 'vitest';
import { adminMe, caseWorkerMe, EG, financeMe } from '../../e2e/helpers';
import type { Me } from '../features/auth/me';
import { adminHome, adminTabs, beneficiariesHome, distributionsHome, isCurrentTab, ledgerHome, logAssistanceHome, moneyReviewHome, tabHref, viewTabs } from './nav';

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
      { to: '/beneficiaries/by-program', labelKey: 'nav.byProgram' },
      { to: '/home-matches', labelKey: 'nav.homeMatches' },
      { to: '/review', labelKey: 'nav.review' },
      { to: '/review?view=done', labelKey: 'nav.reviewDone' },
    ]);
  });

  it('a reviewer without beneficiaries gets only the review views; an importer also gets Import families', () => {
    expect(keys(viewTabs(withPerms(['zakat_review'])))).toEqual(['nav.review', 'nav.reviewDone']);
    expect(keys(viewTabs(withPerms(['beneficiaries', 'approve_applications'])))).toEqual(['nav.allBeneficiaries', 'nav.byProgram', 'nav.homeMatches', 'nav.review', 'nav.reviewDone', 'nav.import']);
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

describe('view normalisation', () => {
  it('any view other than done counts as open, as the Review page reads it', () => {
    expect(isCurrentTab('/review', '/review', '?view=open')).toBe(true);
    expect(isCurrentTab('/review', '/review', '?view=whatever')).toBe(true);
    expect(isCurrentTab('/review?view=done', '/review', '?view=open')).toBe(false);
  });
});

describe('tab hrefs', () => {
  it('on the same page, keeps the other parameters and sets or clears only view', () => {
    expect(tabHref('/review?view=done', '/review', '?kind=safeguarding_visit&mine=true')).toBe('/review?kind=safeguarding_visit&mine=true&view=done');
    expect(tabHref('/review', '/review', '?view=done&kind=safeguarding_visit&mine=true')).toBe('/review?kind=safeguarding_visit&mine=true');
    expect(tabHref('/review?view=done', '/review', '')).toBe('/review?view=done');
    expect(tabHref('/review', '/review', '?view=done')).toBe('/review');
  });
  it('drops ?country=: the workspace carries the country, so a views link never fights it', () => {
    expect(tabHref('/review', '/review', '?view=done&kind=safeguarding_visit&country=x')).toBe('/review?kind=safeguarding_visit');
    expect(tabHref('/review?view=done', '/review', '?country=x')).toBe('/review?view=done');
  });
  it('to another page, the tab link stays as it is', () => {
    expect(tabHref('/review?view=done', '/beneficiaries', '?q=ali')).toBe('/review?view=done');
    expect(tabHref('/import', '/review', '?kind=x')).toBe('/import');
  });
});

describe('Log assistance', () => {
  it('is offered to assistance_log holders only; Finance and the admin do not get it', () => {
    expect(logAssistanceHome(withPerms(['assistance_log']))).toBe('/assistance/new');
    expect(logAssistanceHome(withPerms(['ledger_record_spend']))).toBeNull();
    expect(logAssistanceHome(financeMe as Me)).toBeNull();
    expect(logAssistanceHome(adminMe as Me)).toBeNull();
    expect(logAssistanceHome(undefined)).toBeNull();
  });
});

describe('Wakalah & held zakat nav item', () => {
  it('shows for either ledger permission (Finance holds both) and is hidden for everyone else', () => {
    expect(ledgerHome(withPerms(['ledger_record_spend']))).toBe('/ledger');
    expect(ledgerHome(withPerms(['ledger_payout_revoke']))).toBe('/ledger');
    expect(ledgerHome(adminMe as Me)).toBeNull();
    expect(ledgerHome(caseWorkerMe as Me)).toBeNull();
    expect(ledgerHome(withPerms(['assistance_log', 'rates']))).toBeNull();
    expect(ledgerHome(undefined)).toBeNull();
  });
});

describe('Money tab', () => {
  it('the Money tab is for the Country Manager and Finance; Finance enters through Needs review, not Beneficiaries', () => {
    expect(keys(viewTabs(caseWorkerMe as Me))).not.toContain('nav.reviewMoney');
    expect(keys(viewTabs(withPerms(['beneficiaries', 'approve_overrides'])))).toEqual(['nav.allBeneficiaries', 'nav.byProgram', 'nav.homeMatches', 'nav.review', 'nav.reviewDone', 'nav.reviewMoney', 'nav.reviewDistributions', 'nav.consentFollowUp']);
    expect(viewTabs(financeMe as Me)).toEqual([{ to: '/review?view=money', labelKey: 'nav.reviewMoney' }]);
    expect(beneficiariesHome(financeMe as Me)).toBeNull();
    expect(moneyReviewHome(financeMe as Me)).toBe('/review?view=money');
    expect(moneyReviewHome(withPerms(['beneficiaries', 'approve_overrides']))).toBeNull();
    expect(moneyReviewHome(caseWorkerMe as Me)).toBeNull();
  });
  it('the Money view is its own current tab', () => {
    expect(isCurrentTab('/review?view=money', '/review', '?view=money')).toBe(true);
    expect(isCurrentTab('/review', '/review', '?view=money')).toBe(false);
    expect(tabHref('/review?view=money', '/review', '?mine=true')).toBe('/review?mine=true&view=money');
  });
});

describe('partners tab', () => {
  it('Partners follows Zakat settings for a holder of partners, and is absent without it', () => {
    expect(keys(adminTabs(withPerms(['partners', 'rates', 'zakat_settings'])))).toEqual(['nav.countries', 'nav.zakatSettings', 'nav.partners', 'nav.rates']);
    expect(keys(adminTabs(caseWorkerMe as Me))).not.toContain('nav.partners');
  });

  it('Distributions is offered only with the distributions permission', () => {
    expect(distributionsHome(withPerms(['distributions']))).toBe('/distributions');
    expect(distributionsHome(withPerms(['beneficiaries']))).toBeNull();
  });
});

describe('the consent migration tabs', () => {
  it('Consent migration is an Admin tab for consent_migration holders only', () => {
    expect(keys(adminTabs(withPerms(['consent_migration'])))).toEqual(['nav.countries', 'nav.consentMigration']);
    expect(keys(adminTabs(caseWorkerMe as Me))).not.toContain('nav.consentMigration');
  });
  it('Consent follow-up is a beneficiary tab for a System Admin or a Country Manager (approve_overrides), last', () => {
    expect(keys(viewTabs(withPerms(['consent_migration'])))).toEqual(['nav.consentFollowUp']);
    expect(keys(viewTabs(withPerms(['beneficiaries', 'approve_applications', 'approve_overrides'])))).toEqual(['nav.allBeneficiaries', 'nav.byProgram', 'nav.homeMatches', 'nav.review', 'nav.reviewDone', 'nav.reviewMoney', 'nav.reviewDistributions', 'nav.import', 'nav.consentFollowUp']);
    expect(keys(viewTabs(caseWorkerMe as Me))).not.toContain('nav.consentFollowUp');
  });
});

describe('the Distributions tab of Needs review', () => {
  it('shows after Money for approve_overrides holders only, and is its own current tab', () => {
    expect(keys(viewTabs(withPerms(['beneficiaries', 'approve_overrides'])))).toEqual(['nav.allBeneficiaries', 'nav.byProgram', 'nav.homeMatches', 'nav.review', 'nav.reviewDone', 'nav.reviewMoney', 'nav.reviewDistributions', 'nav.consentFollowUp']);
    expect(keys(viewTabs(withPerms(['beneficiaries', 'assistance_log', 'distributions'])))).not.toContain('nav.reviewDistributions');
    expect(keys(viewTabs(financeMe as Me))).not.toContain('nav.reviewDistributions');
    expect(keys(viewTabs(caseWorkerMe as Me))).not.toContain('nav.reviewDistributions');
    expect(isCurrentTab('/review?view=distributions', '/review', '?view=distributions')).toBe(true);
    expect(isCurrentTab('/review?view=distributions', '/review', '?view=money')).toBe(false);
    expect(isCurrentTab('/review', '/review', '?view=distributions')).toBe(false);
    expect(tabHref('/review?view=distributions', '/review', '?kind=application&country=x')).toBe('/review?kind=application&view=distributions');
  });
});

describe('the Needs review Messaging tab', () => {
  it('is shown to Messages holders, after Distributions and before Import', () => {
    expect(keys(viewTabs(withPerms(['beneficiaries', 'approve_overrides', 'messages'])))).toEqual(['nav.allBeneficiaries', 'nav.byProgram', 'nav.homeMatches', 'nav.review', 'nav.reviewDone', 'nav.reviewMoney', 'nav.reviewDistributions', 'nav.reviewMessaging', 'nav.consentFollowUp']);
    expect(keys(viewTabs(caseWorkerMe as Me))).not.toContain('nav.reviewMessaging');
  });
});

describe('the intake form tab', () => {
  it('Intake form is an Admin tab for form_editor holders only', () => {
    expect(keys(adminTabs(withPerms(['form_editor'])))).toEqual(['nav.countries', 'nav.formSettings']);
    expect(keys(adminTabs(caseWorkerMe as Me))).not.toContain('nav.formSettings');
  });
});
