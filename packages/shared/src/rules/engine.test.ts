import { describe, expect, it } from 'vitest';
import { evaluate, type Condition } from './engine';
import { HOUSEHOLD_FIELDS, PERSON_FIELDS, householdFacts, personFacts } from './facts';

const ASOF = new Date('2026-12-21T00:00:00Z');
const hh = {};

describe('rule engine', () => {
  it('all conditions must hold', () => {
    const conds: Condition[] = [{ field: 'sex', op: 'is', value: 'female' }, { field: 'ageYears', op: 'at_most', value: 17 }];
    expect(evaluate(conds, { sex: 'female', ageYears: 10 }).ok).toBe(true);
    const r = evaluate(conds, { sex: 'female', ageYears: 30 });
    expect(r.ok).toBe(false);
    expect(r.results.map((x) => x.met)).toEqual([true, false]);
  });

  it('missing fact is unknown and fails', () => {
    const r = evaluate([{ field: 'evacuated', op: 'is', value: true }], { evacuated: null });
    expect(r.ok).toBe(false);
    expect(r.results[0]!.met).toBe('unknown');
    expect(evaluate([{ field: 'nope', op: 'is', value: 1 }], {}).results[0]!.met).toBe('unknown');
  });

  it('months since evacuation null when no date', () => {
    expect(personFacts({ id: 'p', evacuated: true }, hh, ASOF).monthsSinceEvacuation).toBeNull();
    expect(personFacts({ id: 'p', evacuated: true, evacuatedOn: '2026-05-21' }, hh, ASOF).monthsSinceEvacuation).toBe(7);
    expect(personFacts({ id: 'p', evacuatedOn: '2026-05-22' }, hh, ASOF).monthsSinceEvacuation).toBe(6);
    const r = evaluate([{ field: 'monthsSinceEvacuation', op: 'more_than', value: 6 }], personFacts({ id: 'p', evacuated: true }, hh, ASOF));
    expect(r.results[0]!.met).toBe('unknown');
  });

  it('at_most/more_than on numbers', () => {
    const f = { ageYears: 18 };
    expect(evaluate([{ field: 'ageYears', op: 'at_most', value: 18 }], f).ok).toBe(true);
    expect(evaluate([{ field: 'ageYears', op: 'more_than', value: 18 }], f).ok).toBe(false);
    expect(evaluate([{ field: 'ageYears', op: 'more_than', value: 17 }], f).ok).toBe(true);
    expect(evaluate([{ field: 'ageYears', op: 'at_most', value: 17 }], { ageYears: 'x' }).ok).toBe(false);
  });

  it('does_not_include on enrolments', () => {
    const f = householdFacts({}, {}, [{ programId: 'a', status: 'active' }, { programId: 'old', status: 'ended' }]);
    expect(evaluate([{ field: 'enrolments', op: 'does_not_include', value: 'a' }], f).ok).toBe(false);
    expect(evaluate([{ field: 'enrolments', op: 'does_not_include', value: 'b' }], f).ok).toBe(true);
    expect(evaluate([{ field: 'enrolments', op: 'does_not_include', value: 'old' }], f).ok).toBe(true);
  });

  it('is_one_of and includes', () => {
    expect(evaluate([{ field: 'marital', op: 'is_one_of', value: ['widowed', 'divorced'] }], { marital: 'widowed' }).ok).toBe(true);
    expect(evaluate([{ field: 'conditions', op: 'includes', value: 'cancer' }], { conditions: ['cancer'] }).ok).toBe(true);
    expect(evaluate([{ field: 'tags', op: 'includes', value: 't1' }], householdFacts({}, { p1: ['t1'], p2: ['t1', 't2'] }, [])).ok).toBe(true);
  });

  it('orphan facts: father deceased + 15 → ok regardless of motherStatus', () => {
    const conds: Condition[] = [{ field: 'fatherDeceased', op: 'is', value: true }, { field: 'ageYears', op: 'at_most', value: 17 }];
    for (const motherStatus of ['alive', 'deceased', 'remarried', null]) {
      const f = personFacts({ id: 'c', dob: '2011-06-01', fatherStatus: 'deceased', motherStatus }, hh, ASOF);
      expect(f.ageYears).toBe(15);
      expect(evaluate(conds, f).ok).toBe(true);
    }
  });

  it('field catalogs have unique ids', () => {
    for (const c of [PERSON_FIELDS, HOUSEHOLD_FIELDS]) expect(new Set(c.map((f) => f.id)).size).toBe(c.length);
  });
});

describe('rule questions', () => {
  it('maps fields to the questions they read; tag fields and parent status lock none', async () => {
    const { ruleQuestionIds } = await import('./facts');
    expect(ruleQuestionIds([{ field: 'marital' }, { field: 'urgency' }, { field: 'fatherDeceased' }, { field: 'marital' }], 'person')).toEqual(['member.maritalStatus', 'medical.urgency']);
    expect(ruleQuestionIds([{ field: 'highestUrgency' }, { field: 'tags' }, { field: 'housing' }], 'household')).toEqual(['medical.urgency', 'housing']);
  });
  it('resolveForm locks a used question and keeps it required by default', async () => {
    const { resolveForm } = await import('../forms/catalog');
    const use = { kind: 'tag' as const, nameEn: 'Urgent', nameAr: 'عاجل' };
    const r = resolveForm({ 'medical.urgency': { required: false } }, 'staff', { 'medical.urgency': [use] });
    expect(r['medical.urgency']).toMatchObject({ locked: true, required: true, usedBy: [use] });
    expect(resolveForm({ 'medical.urgency': { required: false } }, 'staff')['medical.urgency']).toMatchObject({ locked: false, required: false });
  });
});

describe('hasCondition input', () => {
  it('an explicit hasCondition wins over the matched terms', () => {
    expect(personFacts({ id: 'p', conditions: [], hasCondition: true }, {}, new Date()).hasCondition).toBe(true);
    expect(personFacts({ id: 'p', conditions: ['x'] }, {}, new Date()).hasCondition).toBe(true);
  });
});
