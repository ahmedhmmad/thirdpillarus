import { completeIntake } from '../schemas/intake-complete.fixture';
import { describe, expect, it } from 'vitest';
import { makeValidatedIntakeSchema, type IntakeInput } from '../schemas/families';
import { NAMED } from '../schemas/intake-names.fixture';
import { FORM_QUESTIONS, FormOverridesSchema, LOCK_SOURCES, LOCKED_IDS, isRequiredNow, resolveForm, type FormOverrides } from './catalog';

const byId = (id: string) => FORM_QUESTIONS.find((q) => q.id === id)!;

describe('form question catalog', () => {
  it('blank override keeps the default label', () => {
    const r = resolveForm({ area: { labelEn: '  ', labelAr: '', required: true } }, 'staff');
    expect(r.area!.labelEn).toBe(byId('area').labelEn);
    expect(r.area!.labelAr).toBe(byId('area').labelAr);
  });

  it('a non-blank override replaces the label', () => {
    expect(resolveForm({ area: { labelEn: 'Camp' } }, 'staff').area!.labelEn).toBe('Camp');
  });

  it('every field in LOCK_SOURCES is locked in the catalog', () => {
    // The readers the grep found (duplicate checks, zakat, messaging, digital ID, family units) plus the plan minimum.
    const found = ['familyType', 'governorate', 'details', 'member.name', 'member.dob', 'member.gender', 'member.idNumber', 'member.muslim', 'member.sayyid',
      'phone', 'member.hasWealth', 'wealth.monthlyIncome', 'wealth.cash', 'wealth.gold', 'wealth.silver', 'wealth.otherAssets', 'wealth.owedToThem',
      'wealth.debts', 'wealth.rent', 'medical.condition', 'medical.evacuated', 'medical.evacuatedOn'];
    expect(LOCK_SOURCES.map((s) => s.id).sort()).toEqual([...found].sort());
    for (const id of found) expect(byId(id)?.locked, id).toBeDefined();
    expect([...LOCKED_IDS].sort()).toEqual([...found].sort());
  });

  it('the public form asks for the ID number in its own words', () => {
    const r = resolveForm({}, 'public');
    expect(r['member.idNumber']).toMatchObject({ labelEn: 'National ID or passport number', labelAr: 'رقم الهوية أو جواز السفر', required: true, locked: true });
    expect(r.details).toMatchObject({ labelEn: 'Address details (optional)', required: false });
    expect(r.email).toMatchObject({ labelEn: 'Email (optional)', required: false });
    expect(r.phone!.labelEn).toBe('Mobile number');
  });

  it('no country can make the ID number optional', () => {
    for (const form of ['staff', 'public'] as const) expect(resolveForm({ 'member.idNumber': { required: false } }, form)['member.idNumber']!.required).toBe(true);
  });

  it('override required:false on a default-required locked question is ignored', () => {
    expect(resolveForm({ 'member.dob': { required: false } }, 'staff')['member.dob']!.required).toBe(true);
    expect(resolveForm({ phone: { required: false } }, 'public').phone!.required).toBe(true);
  });

  it('a public-optional locked question may be made required by an admin', () => {
    expect(resolveForm({ 'member.idNumber': { required: true } }, 'public')['member.idNumber']!.required).toBe(true);
  });

  it('the plan minimum is locked', () => {
    for (const id of ['member.idNumber', 'phone', 'member.dob', 'member.name', 'member.gender', 'familyType', 'governorate', 'details', 'medical.condition', 'medical.evacuated', 'wealth.cash', 'wealth.rent', 'wealth.monthlyIncome'])
      expect(LOCKED_IDS.has(id), id).toBe(true);
  });

  it('evacuation date is required only when evacuated is yes', () => {
    const q = resolveForm({}, 'staff')['medical.evacuatedOn']!;
    expect(q).toMatchObject({ required: false, conditional: true, conditionalOn: 'evacuated', locked: true });
    expect(isRequiredNow(q, { evacuated: 'yes' })).toBe(true);
    expect(isRequiredNow(q, { evacuated: 'no', hasWealth: 'yes' })).toBe(false);
    expect(isRequiredNow(q, {})).toBe(false);
  });

  it('monthly income is conditional: required when hasIncome is yes, never required otherwise', () => {
    const r = resolveForm({ 'wealth.monthlyIncome': { required: true } }, 'staff');
    expect(r['wealth.monthlyIncome']).toMatchObject({ required: false, conditional: true, locked: true });
    expect(isRequiredNow(r['wealth.monthlyIncome']!, { hasWealth: 'yes' })).toBe(true);
    expect(isRequiredNow(r['wealth.monthlyIncome']!, { hasWealth: 'no' })).toBe(false);
    expect(isRequiredNow(r['wealth.monthlyIncome']!, { hasWealth: '' })).toBe(false);
    expect(isRequiredNow(resolveForm({ 'wealth.monthlyIncome': { required: false } }, 'staff')['wealth.monthlyIncome']!, { hasWealth: 'yes' })).toBe(true);
  });

  it('locked question stays required even if override says false', () => {
    const r = resolveForm({ 'member.name': { required: false }, familyType: { required: false } }, 'staff');
    expect(r['member.name']).toMatchObject({ required: true, locked: true });
    expect(r.familyType!.required).toBe(true);
  });

  it('an unlocked question follows the override', () => {
    expect(resolveForm({ area: { required: false } }, 'staff').area!.required).toBe(false);
    expect(resolveForm({ email: { required: true } }, 'staff').email!.required).toBe(true);
  });

  it('unknown override id is ignored', () => {
    const r = resolveForm({ nope: { labelEn: 'X', required: true } }, 'staff');
    expect(r.nope).toBeUndefined();
    expect(Object.keys(r).sort()).toEqual(FORM_QUESTIONS.map((q) => q.id).sort());
  });

  it('every locked question has en and ar reasons', () => {
    for (const q of FORM_QUESTIONS.filter((x) => x.locked)) {
      expect(q.locked!.en.trim(), q.id).not.toBe('');
      expect(q.locked!.ar.trim(), q.id).not.toBe('');
    }
  });

  it('ids are unique and labels are set', () => {
    expect(new Set(FORM_QUESTIONS.map((q) => q.id)).size).toBe(FORM_QUESTIONS.length);
    for (const q of FORM_QUESTIONS) expect(q.labelEn && q.labelAr, q.id).toBeTruthy();
  });

  it('FormOverridesSchema accepts label and required only', () => {
    expect(FormOverridesSchema.safeParse({ area: { labelEn: 'A', labelAr: 'ب', required: false } }).success).toBe(true);
    expect(FormOverridesSchema.safeParse({ area: { options: [] } }).success).toBe(false);
    expect(FormOverridesSchema.safeParse({ area: { labelEn: 'x'.repeat(201) } }).success).toBe(false);
  });
});

describe('staff defaults match today\'s staff intake schema', () => {
  type Member = IntakeInput['units'][number]['members'][number];
  const head = { key: 'h', nameArParts: NAMED.nameArParts, nameEnParts: NAMED.nameEnParts, dob: '1980-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head', maritalStatus: 'married', phone: '0599123456', idNumber: '123456789' } as Member;
  const wife = { key: 'w', ...NAMED, dob: '1984-02-02', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'spouse', maritalStatus: 'married' } as Member;
  const kid = { key: 'k', ...NAMED, dob: '2015-03-03', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'child' } as Member;
  const base = (): Record<string, unknown> => ({
    familyType: 'two_parents',
    units: [{ key: 'u1', headKey: 'h', members: [{ ...head }, wife, kid] }],
    address: { governorate: 'Gaza', area: 'Rimal', details: 'Building 4, apt 2' },
    housing: 'renting',
    children: [],
    missingDocuments: [],
    preferredLanguage: 'ar',
    consent: { privacyNoticeVersion: 'v1', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: ['h', 'w', 'k'].map((personKey) => ({ personKey, agreed: true, messaging: { whatsapp: false, sms: false, email: false } })) },
  });
  const schema = makeValidatedIntakeSchema('+970', undefined, undefined, undefined, { country: 'GZ', medical: false });
  const headOf = (v: Record<string, unknown>) => (v.units as Array<{ members: Record<string, unknown>[] }>)[0]!.members[0]!;
  const without: Record<string, (v: Record<string, unknown>) => void> = {
    familyType: (v) => delete v.familyType,
    governorate: (v) => delete (v.address as Record<string, unknown>).governorate,
    area: (v) => delete (v.address as Record<string, unknown>).area,
    details: (v) => delete (v.address as Record<string, unknown>).details,
    housing: (v) => delete v.housing,
    'member.name': (v) => { delete headOf(v).nameEnParts; delete headOf(v).nameArParts; },
    'member.dob': (v) => delete headOf(v).dob,
    'member.gender': (v) => delete headOf(v).gender,
    'member.idNumber': (v) => delete headOf(v).idNumber,
    'member.role': (v) => delete headOf(v).roleInHousehold,
    'member.muslim': (v) => delete headOf(v).muslim,
    'member.sayyid': (v) => delete headOf(v).sayyid,
    'member.hasWealth': (v) => delete headOf(v).wealth,
    phone: (v) => delete headOf(v).phone,
  };

  it('the full payload is valid', () => {
    expect(schema.safeParse(completeIntake(base(), { country: 'GZ' })).success).toBe(true);
  });

  for (const [id, drop] of Object.entries(without)) {
    it(`${id}: staff default required equals the schema`, () => {
      const v = completeIntake(base(), { country: 'GZ' });
      drop(v);
      const schemaRequires = !schema.safeParse(v).success;
      expect(resolveForm({}, 'staff')[id]!.required).toBe(schemaRequires);
    });
  }
});

describe('makeValidatedIntakeSchema with a form version', () => {
  const head = { key: 'h', ...NAMED, dob: '1980-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head' };
  const kid = { key: 'k', ...NAMED, dob: '2015-03-03', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'child' };
  const base = (): Record<string, unknown> => ({
    familyType: 'single_mother', units: [{ key: 'u1', headKey: 'h', members: [{ ...head }, { ...kid }] }],
    address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting', children: [], missingDocuments: [], preferredLanguage: 'ar',
    fatherDetails: { status: { status: 'deceased' } },
    consent: { privacyNoticeVersion: 'v1', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: ['h', 'k'].map((personKey) => ({ personKey, agreed: true })) },
  });
  const ok = (v: Record<string, unknown>, o: FormOverrides = {}) => makeValidatedIntakeSchema('+970', resolveForm(o, 'staff'), undefined, undefined, { country: 'GZ', medical: false }).safeParse(completeIntake(v, { country: 'GZ' })).success;

  it('no overrides: the same answers as without a version', () => {
    const v = base();
    expect(ok(v)).toBe(true);
    delete v.housing;
    expect(ok(v)).toBe(false);
  });
  it('an optional housing, area or relationship may be left empty', () => {
    const v = base();
    delete v.housing;
    (v.address as Record<string, unknown>).area = undefined;
    delete ((v.units as Array<{ members: Record<string, unknown>[] }>)[0]!.members[1]!).roleInHousehold;
    const o = { housing: { required: false }, area: { required: false }, 'member.role': { required: false } };
    // the kid without a relationship is an adult then: a single mother needs a child, so give her one more
    (v.units as Array<{ members: Record<string, unknown>[] }>)[0]!.members.push({ ...kid, key: 'k2' });
    (v.consent as { perPerson: object[] }).perPerson.push({ personKey: 'k2', agreed: true });
    expect(ok(v, o)).toBe(true);
  });
  it('an answer that a country made optional may be left out, and no other', () => {
    const v = completeIntake(base(), { country: 'GZ' });
    v.children = [];
    const at = (o: FormOverrides) => makeValidatedIntakeSchema('+970', resolveForm(o, 'staff'), undefined, undefined, { country: 'GZ', medical: false }).safeParse(v).success;
    expect([at({}), at({ 'member.schooling': { required: false } })]).toEqual([false, true]);
  });
});
