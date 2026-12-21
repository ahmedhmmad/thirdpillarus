import { describe, expect, it } from 'vitest';
import { conditionTerms, nextTags, tagPersonFacts, type MedicalFacts, type TagDef, type TagPerson } from './tagging';

const person = (o: Partial<TagPerson> = {}): TagPerson => ({ id: 'p1', gender: 'female', maritalStatus: null, dob: '2000-01-01', role: 'head', fatherStatus: null, motherStatus: null, ...o });
const asOf = new Date('2026-12-21T00:00:00Z');
const evacuee: TagDef = { id: 'evac', rules: [{ field: 'hasCondition', op: 'is', value: true }, { field: 'evacuated', op: 'is', value: true }, { field: 'monthsSinceEvacuation', op: 'at_most', value: 6 }] };
const cancer: TagDef = { id: 'cancer', rules: [{ field: 'conditions', op: 'includes', value: 'cancer' }] };
const widow: TagDef = { id: 'widow', rules: [{ field: 'sex', op: 'is', value: 'female' }, { field: 'marital', op: 'is', value: 'widowed' }] };
const med = (m: Partial<MedicalFacts>) => new Map([['p1', { hasCondition: true, matchedTerms: [], evacuated: false, evacuatedOn: null, urgency: null, ...m }]]);

describe('nextTags', () => {
  it('adds a tag whose rules hold and removes one known not to hold', () => {
    const f = tagPersonFacts(person({ maritalStatus: 'widowed' }), med({ matchedTerms: [] }), asOf);
    expect(nextTags([widow, cancer], f, new Set(['cancer']))).toEqual({ add: ['widow'], remove: ['cancer'] });
  });

  it('an unknown medical fact neither adds nor removes a tag', () => {
    const f = tagPersonFacts(person(), null, asOf);
    expect(nextTags([evacuee, cancer], f, new Set(['evac']))).toEqual({ add: [], remove: [] });
  });

  it('a rule known false removes the tag even when another fact is unknown', () => {
    const f = tagPersonFacts(person({ gender: 'male' }), null, asOf);
    expect(nextTags([widow], f, new Set(['widow']))).toEqual({ add: [], remove: ['widow'] });
  });

  it('evacuated without a date is not a new evacuee', () => {
    const f = tagPersonFacts(person(), med({ evacuated: true, evacuatedOn: null }), asOf);
    expect(nextTags([evacuee], f, new Set())).toEqual({ add: [], remove: [] });
  });

  it('a tag with no rules is never added', () => {
    expect(nextTags([{ id: 'x', rules: [] }], tagPersonFacts(person(), null, asOf), new Set(['x']))).toEqual({ add: [], remove: ['x'] });
  });
});

describe('conditionTerms', () => {
  it('lists the condition terms of the rules once', () => {
    expect(conditionTerms([...cancer.rules, { field: 'conditions', op: 'does_not_include', value: 'cancer' }, ...widow.rules])).toEqual(['cancer']);
  });
});
