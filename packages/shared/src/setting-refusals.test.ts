import { describe, expect, it } from 'vitest';
import ar from './i18n/ar.json';
import en from './i18n/en.json';
import { LOCKED } from './permissions';

/** A refusal that sends someone to the country settings must name the one role that can change them. */
describe('messages that point to the country settings', () => {
  it('country settings belong to the System Admin alone', () => {
    expect(LOCKED.country_settings).toEqual(['system_admin']);
  });

  it.each([
    ['errors.applications_off', en.errors.applications_off, ar.errors.applications_off],
    ['errors.spouse_cards_off', en.errors.spouse_cards_off, ar.errors.spouse_cards_off],
    ['invitations.closedBanner', en.invitations.closedBanner, ar.invitations.closedBanner],
  ])('%s names the System Admin, not the Country Manager', (_key, enText, arText) => {
    expect(enText).toContain('A System Admin can');
    expect(enText).not.toContain('Country Manager');
    expect(arText).toContain('لمدير النظام');
    expect(arText).not.toContain('مدير المكتب');
    expect(arText).not.toContain('لمدير المكتب');
  });
});
