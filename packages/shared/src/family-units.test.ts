import { describe, expect, it } from 'vitest';
import { makeValidatedIntakeSchema, type IntakeInput } from './schemas/families';
import { NAMED } from './schemas/intake-names.fixture';
import { pickHead, splitFamilyUnits } from './family-units';

const ASOF = new Date('2026-12-11T00:00:00Z');
type Member = IntakeInput['units'][number]['members'][number];
const person = (key: string, o: Partial<Member>): Member =>
  ({ key, ...NAMED, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o }) as Member;

const form = (familyType: IntakeInput['familyType'], members: Member[], extra: Partial<IntakeInput> = {}): IntakeInput => ({
  familyType,
  units: [{ key: 'u1', headKey: members[0]!.key, members }],
  address: { governorate: 'Gaza', area: 'Rimal' },
  housing: 'renting',
  children: [],
  missingDocuments: [],
  documents: [],
  answers: { family: {}, people: {}, aid: [] },
  preferredLanguage: 'ar',
  consent: { privacyNoticeVersion: 'v1', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: members.map((m) => ({ personKey: m.key, agreed: true, messaging: { whatsapp: false, sms: false, email: false } })) },
  ...extra,
});

const husband = person('husband', { roleInHousehold: 'head', maritalStatus: 'married' });
const wife = person('wife', { roleInHousehold: 'spouse', gender: 'female', maritalStatus: 'married', dob: '1984-02-02' });
const kid = person('kid', { roleInHousehold: 'child', dob: '2015-03-03' });
const son = person('son', { roleInHousehold: 'child', dob: '2002-05-05', maritalStatus: 'married' });
const daughterInLaw = person('dil', { roleInHousehold: 'other_adult', gender: 'female', dob: '2003-01-01', maritalStatus: 'married', attachedTo: 'son' });
const grandchild = person('grandchild', { roleInHousehold: 'other_child', dob: '2025-01-01', attachedTo: 'son' });

describe('splitFamilyUnits', () => {
  it('splits a married 24-year-old son with his wife and child into a second unit headed by the son', () => {
    const units = splitFamilyUnits(form('two_parents', [husband, wife, kid, son, daughterInLaw, grandchild]), ASOF);
    expect(units).toHaveLength(2);
    expect(units[0]).toMatchObject({ kind: 'main', headKey: 'husband', linkReason: null });
    expect(units[0]!.memberKeys).toEqual(['husband', 'wife', 'kid']);
    expect(units[1]).toMatchObject({ kind: 'split', headKey: 'son', linkReason: 'married_child' });
    expect(units[1]!.memberKeys).toEqual(['son', 'dil', 'grandchild']);
  });

  it('keeps a married child under 15 in the main unit', () => {
    const young = { ...son, dob: '2013-05-05' };
    expect(splitFamilyUnits(form('two_parents', [husband, wife, young]), ASOF)).toHaveLength(1);
  });

  it('splits a divorced or widowed child 15+ only with own income or own children', () => {
    const base = { ...son, maritalStatus: 'divorced' as const };
    const m = (o: Partial<Member>) => splitFamilyUnits(form('two_parents', [husband, wife, { ...base, ...o }]), ASOF);
    expect(m({})).toHaveLength(1);
    expect(m({ hasChildrenWithThem: true })).toHaveLength(2);
    const wealth = { currency: 'EGP', monthlyIncome: '500', cash: '0', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' } as const;
    const withIncome = m({ maritalStatus: 'widowed', wealth });
    expect(withIncome).toHaveLength(2);
    expect(withIncome[1]!.linkReason).toBe('split_at_intake');
  });

  const mother = person('mother', { roleInHousehold: 'head', gender: 'female', maritalStatus: 'widowed', dob: '1988-01-01' });
  const father = person('father', { roleInHousehold: 'parent', relationToHead: 'father', dob: '1955-01-01' });
  it('single mother with her father: 1 unit headed by the mother unless he is marked own unit', () => {
    const one = splitFamilyUnits(form('single_mother', [mother, kid, father]), ASOF);
    expect(one).toHaveLength(1);
    expect(one[0]!.headKey).toBe('mother');
    const two = splitFamilyUnits(form('single_mother', [mother, kid, { ...father, ownUnit: true }]), ASOF);
    expect(two).toHaveLength(2);
    expect(two[1]).toMatchObject({ headKey: 'father', linkReason: 'parents' });
  });

  it('groups parents in one unit and in-laws in another, other relatives one each', () => {
    const units = splitFamilyUnits(
      form('two_parents', [
        husband, wife, kid,
        { ...person('dad', { roleInHousehold: 'parent', relationToHead: 'father' }), ownUnit: true },
        { ...person('mum', { roleInHousehold: 'parent', relationToHead: 'mother', gender: 'female' }), ownUnit: true },
        { ...person('fil', { roleInHousehold: 'parent', relationToHead: 'father_in_law' }), ownUnit: true },
        { ...person('bro', { roleInHousehold: 'sibling', relationToHead: 'brother' }), ownUnit: true },
        person('uncle', { roleInHousehold: 'other_adult' }),
      ]),
      ASOF,
    );
    expect(units.map((u) => [u.linkReason, u.memberKeys])).toEqual([
      [null, ['husband', 'wife', 'kid', 'uncle']],
      ['parents', ['dad', 'mum']],
      ['in_laws', ['fil']],
      ['relative', ['bro']],
    ]);
  });
});

describe('pickHead', () => {
  const pick = (t: IntakeInput['familyType'], ms: Member[]) => pickHead({ kind: 'main', memberKeys: ms.map((m) => m.key), members: ms }, t);
  it('is the husband of a married couple', () => {
    expect(pick('two_parents', [wife, husband, kid])).toBe('husband');
  });
  it('is the parent otherwise, and a single mother stays head with other men at home', () => {
    const mother = person('mother', { roleInHousehold: 'head', gender: 'female', maritalStatus: 'widowed' });
    const brother = person('bro', { roleInHousehold: 'sibling', relationToHead: 'brother' });
    expect(pick('single_mother', [mother, kid, brother])).toBe('mother');
    expect(pick('single_father', [person('dad', { roleInHousehold: 'head', maritalStatus: 'widowed' }), kid])).toBe('dad');
  });
  it('is the single mother or father also when a married couple lives with them, as both grandparents do', () => {
    const mother = person('mother', { roleInHousehold: 'head', gender: 'female', maritalStatus: 'widowed' });
    const dad = person('dad', { roleInHousehold: 'head', maritalStatus: 'divorced' });
    const grandfather = person('grandfather', { roleInHousehold: 'parent', relationToHead: 'father', maritalStatus: 'married', dob: '1950-01-01' });
    const grandmother = person('grandmother', { roleInHousehold: 'parent', relationToHead: 'mother', gender: 'female', maritalStatus: 'married', dob: '1955-01-01' });
    expect(pick('single_mother', [mother, kid, grandfather, grandmother])).toBe('mother');
    expect(pick('single_father', [dad, kid, grandfather, grandmother])).toBe('dad');
  });
  it('is still the husband of a couple who are a family unit of their own in the home of a single mother', () => {
    const mother = person('mother', { roleInHousehold: 'head', gender: 'female', maritalStatus: 'widowed' });
    const own = { maritalStatus: 'married', ownUnit: true } as const;
    const units = splitFamilyUnits(form('single_mother', [
      mother, kid, person('grandmother', { roleInHousehold: 'parent', relationToHead: 'mother', gender: 'female', ...own }), person('grandfather', { roleInHousehold: 'parent', relationToHead: 'father', ...own }),
    ]), ASOF);
    expect(units.map((u) => u.headKey)).toEqual(['mother', 'grandfather']);
  });
  it('for caretakers is the man, else the woman', () => {
    const aunt = person('aunt', { roleInHousehold: 'head', gender: 'female' });
    const uncle = person('uncle', { roleInHousehold: 'other_adult' });
    expect(pick('kin', [aunt, uncle, kid])).toBe('uncle');
    expect(pick('kin', [aunt, kid])).toBe('aunt');
  });
});

describe('makeValidatedIntakeSchema (refineIntake)', () => {
  const schema = makeValidatedIntakeSchema('+970');
  const raw = (members: Member[], over: Record<string, unknown> = {}) => ({ ...form('two_parents', members), ...over });
  const ok = [husband, wife, kid];
  const issues = (v: unknown) => {
    const r = schema.safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('accepts a complete two-parent form and treats phone "" as absent', () => {
    const withPhone = ok.map((m) => ({ ...m, phone: '' }));
    expect(issues(raw(withPhone as Member[]))).toEqual([]);
  });
  it('rejects a headKey that is not in the unit and duplicate member keys', () => {
    const f = raw(ok);
    expect(issues({ ...f, units: [{ ...f.units[0], headKey: 'nobody' }] })).toContain('headKey must be one of the unit members');
    expect(issues(raw([husband, wife, { ...kid, key: 'wife' }]))).toContain('duplicate member key');
  });
  it('rejects a person with no consent entry and unacknowledged wakalah or privacy', () => {
    const f = raw(ok);
    expect(issues({ ...f, consent: { ...f.consent, perPerson: f.consent.perPerson.slice(1) } })).toContain('consent entry missing for husband');
    expect(issues({ ...f, consent: { ...f.consent, wakalahAcknowledged: false } })).toContain('the wakalah must be acknowledged');
    expect(issues({ ...f, consent: { ...f.consent, privacyAcknowledged: false } })).toContain('the privacy notice must be acknowledged');
  });
  it('does not flag an unticked consent here (the API answers consent_missing)', () => {
    const f = raw(ok);
    expect(issues({ ...f, consent: { ...f.consent, perPerson: f.consent.perPerson.map((c) => ({ ...c, agreed: false })) } })).toEqual([]);
  });
  it('rejects bad references and missing family-type fields', () => {
    expect(issues(raw([husband, wife, { ...kid, attachedTo: 'ghost' }]))).toContain('attachedTo of kid must be another member of the form');
    expect(issues(raw([husband, wife, { ...kid, attachedTo: 'son' }, { ...son, attachedTo: 'kid' }]))).toContain('attachedTo cycle at kid');
    expect(issues({ ...raw(ok), children: [{ personKey: 'ghost' }] })).toContain('unknown person');
    expect(issues({ ...form('kin', [{ ...husband, roleInHousehold: 'head' }, kid]) })).toContain('required for caretaker families');
    expect(issues(raw([husband, wife]))).toContain('at least one child is required');
    expect(issues({ ...raw(ok), address: { governorate: 'Gaza' } })).toContain('required');
  });
});
