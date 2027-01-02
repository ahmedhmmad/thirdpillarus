import { describe, expect, it } from 'vitest';
import { UPLOAD_FIELDS } from '../schemas/documents';
import { makeValidatedIntakeSchema } from '../schemas/families';
import { completeIntake } from '../schemas/intake-complete.fixture';
import { NAMED } from '../schemas/intake-names.fixture';
import { addressLine, keptAnswers } from './intake-answers';
import { parseAddress } from '../homes/normalize';
import { resolveForm } from './catalog';
import { INTAKE_CHOICES, INTAKE_QUESTIONS, type IntakeAnswers } from './intake-questions';

const asOf = new Date('2026-12-31T12:00:00Z');
const person = (key: string, o: object) => ({ key, ...NAMED, dob: '1985-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o });
type Over = { familyType?: string; housing?: string; members?: object[]; more?: object };
/** A mother and her son, with nothing of the list answered. */
const bare = ({ familyType = 'single_mother', housing = 'owned', members, more }: Over = {}) => {
  const all = members ?? [person('m', { roleInHousehold: 'head' }), person('k', { gender: 'male', dob: '2015-01-01', roleInHousehold: 'child' })];
  return {
    familyType, housing, units: [{ key: 'u', headKey: 'm', members: all }], address: { governorate: 'Gaza', area: 'Rimal' },
    ...(familyType === 'single_mother' ? { fatherDetails: { sayyid: 'no', status: { status: 'unknown' } } } : {}),
    consent: { privacyNoticeVersion: 'v1', wakalahWordingVersion: 'v1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: (all as Array<{ key: string }>).map((m) => ({ personKey: m.key, agreed: true })) },
    ...more,
  };
};
const problems = (v: object, country = 'GZ', medical = true, settings?: Parameters<typeof resolveForm>[0]) => {
  const r = makeValidatedIntakeSchema('+970', settings ? resolveForm(settings, 'staff') : undefined, undefined, asOf, { country, medical }).safeParse(v);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.')).sort();
};
/** What is asked for once everything else is answered: the answers of `drop` are taken out again. */
const full = (o: Over = {}, country = 'GZ') => completeIntake(bare(o), { country });
const family = (v: ReturnType<typeof full>, a: IntakeAnswers) => { const x = v as unknown as { answers: { family: IntakeAnswers } }; return { ...v, answers: { ...x.answers, family: { ...x.answers.family, ...a } } }; };
const people = (v: ReturnType<typeof full>, key: string, a: IntakeAnswers) => {
  const x = v as unknown as { answers: { people: Record<string, IntakeAnswers> } };
  return { ...v, answers: { ...x.answers, people: { ...x.answers.people, [key]: { ...x.answers.people[key], ...a } } } };
};

it('who came from Gaza is asked where the country asks it, not by the country itself', () => {
  const found = (country: string, gazaArrival?: boolean) => {
    const r = makeValidatedIntakeSchema('+970', undefined, undefined, asOf, { country, medical: true, gazaArrival }).safeParse(full());
    return r.success ? [] : r.error.issues.map((i) => i.path.join('.')).filter((p) => p.endsWith('cameFromGaza')).length;
  };
  expect([found('GZ'), found('EG'), found('GZ', true), found('EG', false)]).toEqual([[], 2, 2, []]);
});

describe('the question list', () => {
  it('has unique ids, both languages, and only lists and document fields that exist', () => {
    expect(new Set(INTAKE_QUESTIONS.map((q) => q.id)).size).toBe(INTAKE_QUESTIONS.length);
    for (const q of INTAKE_QUESTIONS) {
      expect(q.label.en && /[؀-ۿ]/.test(q.label.ar), q.id).toBe(true);
      expect(Boolean(q.choices), q.id).toBe(q.type === 'choice' || q.type === 'multi');
      if (q.choices) expect(INTAKE_CHOICES[q.choices], q.id).toBeDefined();
      expect(q.type === 'file' ? UPLOAD_FIELDS.includes(q.field as never) : q.field === undefined, q.id).toBe(true);
    }
    for (const list of Object.values(INTAKE_CHOICES)) for (const [k, l] of Object.entries(list)) expect(l.en && /[؀-ۿ]/.test(l.ar), k).toBe(true);
  });

  it('names every missing answer of a bare form', () => {
    expect(problems(bare())).toEqual([
      ...['adultsInHome', 'aidReceived', 'apartment', 'buildingName', 'buildingNumber', 'fatherName', 'medicalNeed', 'otherChildren', 'otherFamilies', 'ownChildren'].map((x) => `answers.family.${x}`),
      'documents.k.birthCertificate', 'documents.k.photo', 'documents.m.photo',
      'units.0.members.0.hasWealth', 'units.0.members.0.maritalStatus', 'units.0.members.0.phone',
      'units.0.members.1.hasWealth', 'units.0.members.1.relationToHead', 'units.0.members.1.schooling',
    ].sort());
  });

  it('accepts the form once they are answered, in every country', () => {
    for (const country of ['GZ', 'WB', 'EG']) for (const familyType of ['single_mother', 'kin', 'nonkin']) {
      const caretaker = { related: familyType === 'kin', relationship: 'aunt', description: 'x', fatherStatus: { status: 'missing' }, motherStatus: { status: 'missing' }, careSince: '2024-01-01', expectedLength: 'temporary' };
      expect(problems(full({ familyType, ...(familyType === 'single_mother' ? {} : { more: { caretaker } }) }, country), country), `${country} ${familyType}`).toEqual([]);
    }
  });

  it('a document counts as answered when attached, or missing with a reason', () => {
    const v = full() as unknown as { documents: Array<{ personKey: string; question: string; state: string; reason?: string }> };
    const photo = (d: object | null) => ({ ...v, documents: v.documents.flatMap((x) => (x.personKey === 'k' && x.question === 'photo' ? (d ? [{ ...x, reason: undefined, ...d }] : []) : [x])) });
    expect(problems(photo({ state: 'file' }))).toEqual([]);
    expect(problems(photo({ state: 'missing', reason: 'lost' }))).toEqual([]);
    expect(problems(photo({ state: 'missing' }))).toEqual(['documents.k.photo']);
    expect(problems(photo(null))).toEqual(['documents.k.photo']);
  });

  it('asks each living situation its own questions', () => {
    const need: Record<string, string[]> = {
      renting: ['rent', 'rentingSince'], displaced: ['displacedSince', 'shelterType'], sharing: ['canStay', 'contribution', 'sharingWith'],
      homeless: ['homelessSince', 'stayingWhere'], other: ['housingDescription'], damaged: [], hospital: [], owned: [],
    };
    for (const [housing, ids] of Object.entries(need)) expect(problems({ ...full(), housing }), housing).toEqual(ids.map((x) => `answers.family.${x}`));
    const noBuilding = { buildingName: '', buildingNumber: '', apartment: '' };
    expect(problems(family(full({ housing: 'homeless' }), noBuilding))).toEqual([]);
    expect(problems(family(full(), noBuilding))).toHaveLength(3);
  });

  it('asks about Gaza, the arrival and the visa in Egypt only', () => {
    expect(problems(full(), 'EG')).toEqual(['answers.people.k.cameFromGaza', 'answers.people.m.cameFromGaza']);
    const from = people(people(full({}, 'EG'), 'm', { cameFromGaza: 'yes' }), 'k', { cameFromGaza: 'yes' });
    expect(problems(from, 'EG')).toEqual(['answers.people.m.arrivalDate', 'documents.k.visaDocument', 'documents.m.visaDocument']);
    expect(problems(people(from, 'm', { arrivalDate: '2027-01-01' }), 'EG')).toContain('answers.people.m.arrivalDate'); // not in the future
    expect(problems(from, 'GZ')).toEqual([]);
  });

  it('asks a school child the grade, and a student the year and the subject', () => {
    const at = (schooling: string, a: IntakeAnswers = {}) => problems({ ...people(full(), 'k', a), children: [{ personKey: 'k', schooling }] });
    expect(at('in_school')).toEqual(['answers.people.k.grade']);
    expect(at('university')).toEqual(['answers.people.k.major', 'answers.people.k.uniYear']);
    expect(at('university', { uniYear: 'y1', major: 'other' })).toEqual(['answers.people.k.majorOther']);
    expect(at('in_school', { grade: 'g99' })).toEqual(['answers.people.k.grade']);
  });

  it('asks about the father of the children by his status', () => {
    const at = (status: string) => problems({ ...full(), fatherDetails: { sayyid: 'no', status: { status, explanation: 'x' } } });
    expect(at('deceased')).toEqual(['answers.family.fatherDeathCause', 'answers.family.fatherDeathDate', 'answers.family.fatherDeathPlace', 'documents.m.fatherDeathCertificate']);
    expect(at('detention')).toEqual(['answers.family.fatherDetainedSince']);
    expect(at('missing')).toEqual(['answers.family.fatherMissingSince']);
    expect(at('separated_elsewhere')).toEqual(['answers.family.fatherSeparatedSince']);
    expect([at('divorced'), at('other')]).toEqual([[], []]);
  });

  it('asks about the own father of another child, unless he is on the form or given already', () => {
    const child = (c: object, relationToHead = 'grandchild') => {
      const v = full({ members: [person('m', { roleInHousehold: 'head' }), person('h', { gender: 'male', relationToHead: 'brother' }), person('k', { dob: '2015-01-01', roleInHousehold: 'other_child', relationToHead })] });
      return problems({ ...v, answers: { ...(v as unknown as { answers: object }).answers, people: {} }, children: [{ personKey: 'k', schooling: 'too_young', ...c }] });
    };
    expect(child({})).toEqual(['answers.people.k.ownFatherName', 'children.0.father.sayyid', 'children.0.father.status']);
    expect(child({ father: { sayyid: 'no', status: { status: 'deceased' } } })).toEqual(['answers.people.k.ownFatherDeathCause', 'answers.people.k.ownFatherDeathDate', 'answers.people.k.ownFatherDeathPlace', 'answers.people.k.ownFatherName', 'documents.k.ownFatherDeathCertificate']);
    expect(child({ sameFatherAs: 'family' })).toEqual([]);
    expect(child({}, 'stepchild')).toEqual(['children.0.parentKey']);
    expect(child({ parentKey: 'h' }, 'stepchild')).toEqual([]);
    expect(child({ parentKey: 'm' }, 'stepchild')).toContain('children.0.father.status');
  });

  it('asks a married child how their own family is completed', () => {
    const v = full({ members: [person('m', { roleInHousehold: 'head' }), person('k', { gender: 'male', dob: '2005-01-01', roleInHousehold: 'child', maritalStatus: 'married' })] });
    const none = (a: IntakeAnswers) => problems({ ...v, answers: { ...(v as unknown as { answers: object }).answers, people: { k: a } } });
    expect(none({})).toEqual(['childrenHere', 'completion', 'livesHere'].map((x) => `answers.people.k.${x}`));
    expect(none({ childrenHere: 'no', completion: 'later', livesHere: 'yes' })).toEqual(['answers.people.k.spouseHere']);
    expect(none({ childrenHere: 'no', completion: 'later', livesHere: 'no' })).toEqual([]);
  });

  it('the numbers given agree with the people on the form', () => {
    expect(problems(family(full(), { adultsInHome: '0' }))).toEqual(['answers.family.adultsInHome']);
    expect(problems(family(full(), { adultsInHome: '4' }))).toEqual([]); // others may live there who are not on the form
    expect(problems(family(full(), { ownChildren: '2' }))).toEqual(['answers.family.ownChildren']);
    expect(problems(family(full(), { otherFamilies: 'two' }))).toEqual(['answers.family.otherFamilies']);
  });

  it('medical: somebody is named, and each has the details; evacuation is not asked in Gaza', () => {
    const v = family(full(), { medicalNeed: 'yes' });
    expect(problems(v)).toEqual(['medical.persons']);
    expect(problems(v, 'GZ', false)).toEqual([]); // the submitter does not see the section
    const persons = [{ personKey: 'm', condition: '', urgency: 'routine' }];
    const details = ['medical.persons.0.answers.conditions', 'medical.persons.0.answers.treatment', 'medical.persons.0.condition'];
    expect(problems({ ...v, medical: { persons } })).toEqual(details);
    expect(problems({ ...full(), medical: { persons } })).toEqual(details); // named although the family answered No: it would be saved, so it is checked
    expect(problems({ ...v, medical: { persons } }, 'WB')).toEqual([...details, 'medical.persons.0.evacuated']);
  });

  it('aid: each entry is complete', () => {
    const v = family(full(), { aidReceived: 'yes' }) as unknown as { answers: object };
    expect(problems(v)).toEqual(['answers.aid']);
    const entry = (a: object) => problems({ ...v, answers: { ...v.answers, aid: [a] } });
    expect(entry({})).toEqual(['aidType', 'amount', 'frequency', 'organisation', 'receivedOn'].map((x) => `answers.aid.0.${x}`));
    const ok = { aidType: 'cash', amount: '١٠٠.٥', frequency: 'monthly', organisation: 'X', receivedOn: '2026-12-01' };
    expect([entry(ok), entry({ ...ok, givenTo: 'k' }), entry({ ...ok, givenTo: 'nobody' }), entry({ ...ok, amount: '-1' })]).toEqual([[], [], ['answers.aid.0.givenTo'], ['answers.aid.0.amount']]);
  });

  it('a country may still make schooling and marital status optional, but not what zakat needs', () => {
    const off = { 'member.schooling': { required: false }, 'member.maritalStatus': { required: false }, 'member.hasWealth': { required: false }, phone: { required: false } };
    const left = problems(bare(), 'GZ', true, off).filter((p) => p.startsWith('units'));
    expect(left).toEqual(['units.0.members.0.hasWealth', 'units.0.members.0.phone', 'units.0.members.1.hasWealth', 'units.0.members.1.relationToHead']);
  });

  it('keeps only what was asked, trimmed and in Latin digits', () => {
    expect(keptAnswers('family', { housing: 'renting', country: 'GZ' }, { rent: ' ٥٠٠ ', shelterType: 'tent', buildingName: ' A ', floor: ' ', nonsense: 'x' })).toEqual({ rent: '500', buildingName: 'A' });
    expect(addressLine({ buildingName: 'A', apartment: '4' })).toBe('A, flat 4');
    expect(addressLine({ buildingName: 'عمارة الأمل', buildingNumber: '12', floor: '3', apartment: '7' })).toBe('عمارة الأمل، مبنى 12، طابق 3، شقة 7');
    expect(addressLine({ buildingName: 'Al Amal', floor: 'Ground floor', apartment: 'flat 7' })).toBe('Al Amal, Ground floor, flat 7'); // the word is there already
    expect(parseAddress(addressLine({ buildingName: 'Al-Amal', buildingNumber: '12', floor: '3', apartment: '7' }))).toEqual(parseAddress('Al Amal, bldg 12, 3rd floor, apt 7'));
  });
});
