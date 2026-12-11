import { describe, expect, it } from 'vitest';
import { isChildPerson, resolveGuardian, type RelationRow } from './zakat-resolve';

const child = { id: 'kid', householdId: 'h1', familyType: 'two_parents' };
const rel = (over: Partial<RelationRow>): RelationRow => ({ relation: 'father', relatedPersonId: 'dad', details: null, relatedHouseholdId: 'h1', relatedRole: 'head', relatedDeceased: false, ...over });

describe('isChildPerson', () => {
  it('is a child or other_child under 18, or of unknown age', () => {
    expect(isChildPerson('child', 10)).toBe(true);
    expect(isChildPerson('other_child', null)).toBe(true);
    expect(isChildPerson('child', 18)).toBe(false);
    expect(isChildPerson('head', 5)).toBe(false);
  });
});

describe('resolveGuardian', () => {
  it('prefers the parent who is the head, then any parent living with the child', () => {
    const rels = [rel({ relation: 'mother', relatedPersonId: 'mum', relatedRole: 'spouse' }), rel({})];
    expect(resolveGuardian(child, rels, 'fallback', null)).toMatchObject({ id: 'dad', related: true });
    expect(resolveGuardian(child, [rels[0]!], 'fallback', null)?.id).toBe('mum');
  });
  it('ignores a parent who lives elsewhere or is deceased, then uses the guardian relation, then the head', () => {
    const away = rel({ relatedHouseholdId: 'other' });
    const dead = rel({ relatedDeceased: true });
    const guardian = rel({ relation: 'guardian', relatedPersonId: 'aunt', details: { related: false } });
    expect(resolveGuardian(child, [away, dead, guardian], 'fallback', null)).toMatchObject({ id: 'aunt', related: false });
    expect(resolveGuardian(child, [away, dead], 'fallback', null)).toMatchObject({ id: 'fallback', related: true });
    expect(resolveGuardian({ ...child, familyType: 'nonkin' }, [away], 'fallback', null)).toMatchObject({ id: 'fallback', related: false });
    expect(resolveGuardian(child, [], null, null)).toBeNull();
  });
  it('takes the father\'s Sayyid answer from his latest answers, else from what the form recorded', () => {
    expect(resolveGuardian(child, [rel({ details: { sayyid: 'no' } })], null, 'yes')?.fatherSayyid).toBe('yes');
    expect(resolveGuardian(child, [rel({ relatedPersonId: null, relatedHouseholdId: null, details: { sayyid: 'unsure' } }), rel({ relation: 'mother', relatedPersonId: 'mum' })], null, null)?.fatherSayyid).toBe('unsure');
    expect(resolveGuardian(child, [rel({ relation: 'mother' })], null, null)?.fatherSayyid).toBeNull();
  });
});
