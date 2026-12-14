import { describe, expect, it } from 'vitest';
import { evaluateChecks, type CheckData, type CheckInput } from './assistance.checks';

const input = (o: Partial<CheckInput> = {}): CheckInput => ({
  countryId: 'c', personId: 'p', collectedByPersonId: 'g', programId: 'prog', type: 'education', method: 'cash',
  fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-10', ...o,
});
const data = (o: Partial<CheckData> = {}): CheckData => ({
  householdId: 'hh', collectorHouseholdId: 'hh', program: { oneOff: true, inCountry: true }, enrolled: false,
  eligibilityId: 'elig', wakalahs: [], scopeUses: [], previous: null, proofDocumentOk: true, ...o,
});
const today = '2026-12-13';

describe('evaluateChecks', () => {
  it('a sadaqah one-off event with nothing wrong has no blocking checks', () => {
    const r = evaluateChecks(input(), data(), today);
    expect(r).toMatchObject({ found: true, householdId: 'hh', blocking: [], zakat: 'ok', eligibilityId: 'elig', wakalah: null, duplicate: null });
  });

  it('a person not found in the country is not found', () => {
    expect(evaluateChecks(input(), data({ householdId: null }), today).found).toBe(false);
  });

  it('refuses a date after today; today itself is fine', () => {
    expect(evaluateChecks(input({ eventDate: '2026-12-14' }), data(), today).blocking).toEqual(['future_date']);
    expect(evaluateChecks(input({ eventDate: today }), data(), today).blocking).toEqual([]);
  });

  it('the collector must be in the same household (or found at all)', () => {
    expect(evaluateChecks(input(), data({ collectorHouseholdId: 'other' }), today).blocking).toEqual(['person_household']);
    expect(evaluateChecks(input(), data({ collectorHouseholdId: null }), today).blocking).toEqual(['person_household']);
    // the check endpoint has no collector
    expect(evaluateChecks(input({ collectedByPersonId: undefined }), data({ collectorHouseholdId: null }), today).blocking).toEqual([]);
  });

  it('the program must run in the country; a monthly program needs an enrollment, a one-off one does not', () => {
    expect(evaluateChecks(input(), data({ program: null }), today).blocking).toEqual(['program_country']);
    expect(evaluateChecks(input(), data({ program: { oneOff: true, inCountry: false } }), today).blocking).toEqual(['program_country']);
    expect(evaluateChecks(input(), data({ program: { oneOff: false, inCountry: true } }), today).blocking).toEqual(['not_enrolled']);
    expect(evaluateChecks(input(), data({ program: { oneOff: false, inCountry: true }, enrolled: true }), today).blocking).toEqual([]);
  });

  it('zakat needs an eligible determination for the person on the date; sadaqah only reports it', () => {
    expect(evaluateChecks(input({ fund: 'zakat' }), data({ eligibilityId: null }), today)).toMatchObject({ blocking: ['not_eligible'], zakat: 'not_eligible' });
    expect(evaluateChecks(input({ fund: 'sadaqah' }), data({ eligibilityId: null }), today)).toMatchObject({ blocking: [], zakat: 'not_eligible', eligibilityId: null });
  });

  it('held trust needs an active wakalah whose scope covers the type and method', () => {
    const held = input({ fund: 'zakat', fundingSource: 'held_trust', type: 'education', method: 'cash' });
    expect(evaluateChecks(held, data(), today)).toMatchObject({ blocking: ['no_wakalah'], zakat: 'no_wakalah' });
    const uses: CheckData['scopeUses'] = [{ scope: 'orphan', method: 'cash' }, { scope: 'school', method: 'voucher' }];
    expect(evaluateChecks(held, data({ wakalahs: [{ id: 'w1', scopes: ['rent'] }], scopeUses: uses }), today))
      .toMatchObject({ blocking: ['wakalah_scope'], zakat: 'wakalah_scope', wakalah: null });
    // school covers education only by voucher here
    expect(evaluateChecks(held, data({ wakalahs: [{ id: 'w1', scopes: ['school'] }], scopeUses: uses }), today).blocking).toEqual(['wakalah_scope']);
    expect(evaluateChecks(held, data({ wakalahs: [{ id: 'w1', scopes: ['rent'] }, { id: 'w2', scopes: ['rent', 'orphan'] }], scopeUses: uses }), today))
      .toMatchObject({ blocking: [], zakat: 'ok', wakalah: { id: 'w2', scope: 'orphan' } });
    // without a method (the check endpoint), any method of the type counts
    expect(evaluateChecks({ ...held, method: undefined }, data({ wakalahs: [{ id: 'w1', scopes: ['school'] }], scopeUses: uses }), today).wakalah)
      .toEqual({ id: 'w1', scope: 'school' });
  });

  it('eligibility comes before the wakalah', () => {
    const held = input({ fund: 'zakat', fundingSource: 'held_trust' });
    expect(evaluateChecks(held, data({ eligibilityId: null }), today)).toMatchObject({ blocking: ['not_eligible'], zakat: 'not_eligible' });
  });

  it('a proof document of another household or area is refused', () => {
    expect(evaluateChecks(input({ proofDocumentId: 'd' }), data({ proofDocumentOk: false }), today).blocking).toEqual(['proof_document']);
  });

  it('reports a possible duplicate without blocking', () => {
    const previous = { id: 'e1', eventDate: '2026-11-01', amount: '50.00', currency: 'USD' as const, programId: 'prog', type: 'education' as const };
    expect(evaluateChecks(input(), data({ previous }), today)).toMatchObject({ blocking: [], duplicate: previous });
  });

  it('lists every failed check in a fixed order', () => {
    const r = evaluateChecks(input({ fund: 'zakat', eventDate: '2027-01-01', proofDocumentId: 'd' }),
      data({ collectorHouseholdId: 'x', program: { oneOff: false, inCountry: true }, eligibilityId: null, proofDocumentOk: false }), today);
    expect(r.blocking).toEqual(['future_date', 'person_household', 'not_enrolled', 'not_eligible', 'proof_document']);
  });
});
