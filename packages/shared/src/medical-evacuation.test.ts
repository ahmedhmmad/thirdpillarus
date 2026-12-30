import { describe, expect, it } from 'vitest';
import { EVACUATION_DATE_FUTURE, EVACUATION_DATE_NOT_EVACUATED, EVACUATION_DATE_REQUIRED, makeValidatedIntakeSchema } from './schemas/families';
import { NAMED } from './schemas/intake-names.fixture';

const person = (key: string, o: Record<string, unknown>) => ({ key, ...NAMED, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'other_adult', ...o });
const members = [
  person('husband', { roleInHousehold: 'head', maritalStatus: 'married' }),
  person('wife', { roleInHousehold: 'spouse', gender: 'female', maritalStatus: 'married', dob: '1984-02-02' }),
  person('kid', { roleInHousehold: 'child', dob: '2015-03-03' }),
];
const form = (medical?: unknown) => ({
  familyType: 'two_parents', units: [{ key: 'u1', headKey: 'husband', members }], address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting',
  children: [{ personKey: 'kid', schooling: 'in_school' }], missingDocuments: [], preferredLanguage: 'ar',
  consent: { privacyNoticeVersion: 'v1', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: members.map((m) => ({ personKey: m.key, agreed: true })) },
  ...(medical ? { medical } : {}),
});
const issues = (person: Record<string, unknown>) => {
  const r = makeValidatedIntakeSchema('+970').safeParse(form({ persons: [{ personKey: 'wife', condition: 'Burns', urgency: 'urgent', ...person }] }));
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('medical evacuation in the intake schema', () => {
  it('the base form is valid, so the cases below fail only on evacuation', () => {
    expect(makeValidatedIntakeSchema('+970').safeParse(form()).success).toBe(true);
  });
  it('Yes needs a date; a missing date is never guessed', () => {
    expect(issues({ evacuated: true })).toEqual([`medical.persons.0.evacuatedOn: ${EVACUATION_DATE_REQUIRED}`]);
    expect(issues({ evacuated: true, evacuatedOn: '2026-06-15' })).toEqual([]);
  });
  it('the question must be answered', () => {
    expect(issues({})).toEqual(['medical.persons.0.evacuated: required']);
  });
  it('No takes no date, and a date is never in the future', () => {
    expect(issues({ evacuated: false })).toEqual([]);
    expect(issues({ evacuated: false, evacuatedOn: '2026-06-15' })).toEqual([`medical.persons.0.evacuatedOn: ${EVACUATION_DATE_NOT_EVACUATED}`]);
    expect(issues({ evacuated: true, evacuatedOn: '2999-01-01' })).toEqual([`medical.persons.0.evacuatedOn: ${EVACUATION_DATE_FUTURE}`]);
  });
});
