import { describe, expect, it } from 'vitest';
import { isChildPerson, resolveChildFacts, type RelationRow } from './zakat-resolve';

const child = { id: 'kid', householdId: 'h1', familyType: 'two_parents', role: 'child' };
const rel = (over: Partial<RelationRow>): RelationRow => ({ relation: 'father', relatedPersonId: 'dad', details: null, relatedHouseholdId: 'h1', relatedRole: 'head', relatedDeceased: false, ...over });

describe('isChildPerson', () => {
  it('is a child or other_child under 18, or of unknown age', () => {
    expect(isChildPerson('child', 10)).toBe(true);
    expect(isChildPerson('other_child', null)).toBe(true);
    expect(isChildPerson('child', 18)).toBe(false);
    expect(isChildPerson('head', 5)).toBe(false);
  });
});

describe('resolveChildFacts', () => {
  const mum = rel({ relation: 'mother', relatedPersonId: 'mum', relatedRole: 'spouse' });
  const guardian = (related: boolean) => rel({ relation: 'guardian', relatedPersonId: 'aunt', details: { related } });

  it('follows the father who lives with the child, whoever is head, then the mother', () => {
    expect(resolveChildFacts(child, [mum, rel({})], 'head', null).parentId).toBe('dad');
    expect(resolveChildFacts(child, [rel({ ...mum, relatedRole: 'head' }), rel({ relatedRole: 'other_adult' })], 'mum', null).parentId).toBe('dad');
    expect(resolveChildFacts(child, [mum], 'stepfather', null).parentId).toBe('mum');
  });
  it('a stepchild follows the mother, not the stepfather who is the guardian and the head', () => {
    const rels = [rel({ relation: 'guardian', relatedPersonId: 'stepfather' }), mum, rel({ relatedPersonId: null, relatedHouseholdId: null, details: { sayyid: 'no' } })];
    expect(resolveChildFacts({ ...child, role: 'other_child' }, rels, 'stepfather', null)).toEqual({ parentId: 'mum', fatherSayyid: 'no' });
  });
  it('follows no caretaker, related or not', () => {
    for (const related of [true, false]) {
      expect(resolveChildFacts({ ...child, familyType: related ? 'kin' : 'nonkin' }, [guardian(related)], 'aunt', null).parentId).toBeNull();
      expect(resolveChildFacts({ ...child, role: 'other_child' }, [guardian(related)], 'aunt', null).parentId).toBeNull();
    }
    expect(resolveChildFacts({ ...child, familyType: 'kin' }, [], 'uncle', null).parentId).toBeNull();
  });
  it('a parent who died or lives elsewhere is not followed, and nobody takes their place', () => {
    expect(resolveChildFacts(child, [rel({ relatedDeceased: true })], 'grandmother', null).parentId).toBeNull();
    expect(resolveChildFacts(child, [rel({ relatedHouseholdId: 'other' })], 'grandmother', null).parentId).toBeNull();
  });
  it('an own child with no parent on file (an imported family) follows the head', () => {
    expect(resolveChildFacts(child, [], 'head', null).parentId).toBe('head');
    expect(resolveChildFacts(child, [], null, null).parentId).toBeNull();
  });
  it('the father\'s Sayyid answer: his own latest, else what the form recorded about him', () => {
    expect(resolveChildFacts(child, [rel({ details: { sayyid: 'no' } })], null, 'yes').fatherSayyid).toBe('yes');
    expect(resolveChildFacts(child, [rel({ relatedPersonId: null, relatedHouseholdId: null, details: { sayyid: 'unsure' } }), mum], null, null).fatherSayyid).toBe('unsure');
    expect(resolveChildFacts(child, [mum], null, null).fatherSayyid).toBeNull();
  });
  it('another child whose father is not on file is unsure: the stored answer was the applicant\'s', () => {
    expect(resolveChildFacts({ ...child, role: 'other_child' }, [guardian(true)], 'head', null).fatherSayyid).toBe('unsure');
    expect(resolveChildFacts({ ...child, role: 'other_child', familyType: 'kin' }, [guardian(true)], 'head', null).fatherSayyid).toBeNull();
  });
});
