import { describe, expect, it } from 'vitest';
import { resolveForm, type FormName } from '../forms/catalog';
import { fullName, makeValidatedIntakeSchema } from './families';

const ar = { first: 'فاطمة', father: 'محمد', grandfather: 'عبد الرحمن', family: 'الخطيب' };
const en = { first: 'Fatima', father: 'Mohammed', grandfather: 'Abd Al-Rahman', family: 'Al-Khatib' };
const elder = { key: 'e', nameArParts: ar, nameEnParts: en, idNumber: '401234567', dob: '1950-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head' };
const form = (member: Record<string, unknown>, consent: Record<string, unknown> = {}) => ({
  familyType: 'elderly', units: [{ key: 'u', headKey: 'e', members: [member] }], address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting',
  consent: { privacyNoticeVersion: 'v1', wakalahWordingVersion: 'v1', wakalahAcknowledged: true, privacyAcknowledged: true, perPerson: [{ personKey: 'e', agreed: true }], ...consent },
});
const without = (...keys: string[]) => Object.fromEntries(Object.entries(elder).filter(([k]) => !keys.includes(k)));
/** Today's form and the default settings of a published one must agree. */
const paths = (v: unknown, sealed?: Set<string>, as: FormName = 'staff') => {
  const [a, b] = [undefined, resolveForm({}, as)].map((resolved) => {
    const r = makeValidatedIntakeSchema('+970', resolved, sealed).safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => i.path.slice(4).join('.'));
  });
  expect(a).toEqual(b);
  return a;
};

describe('the name in parts, in Arabic or in English', () => {
  it('builds the full names from the parts, whatever name was sent beside them', () => {
    const m = makeValidatedIntakeSchema('+970').parse(form({ ...elder, nameAr: 'اسم آخر' })).units[0]!.members[0]!;
    expect(m).toMatchObject({ key: 'e', nameAr: 'فاطمة محمد عبد الرحمن الخطيب', nameEn: 'Fatima Mohammed Abd Al-Rahman Al-Khatib', nameArParts: ar });
    expect(fullName({ first: ' A ', family: 'B' })).toBe('A B');
  });

  it('refuses a missing or blank part, and names it', () => {
    expect(paths(form({ ...elder, nameArParts: { ...ar, family: ' ' }, nameEnParts: { father: 'M', family: 'K' } }))).toEqual(['nameArParts.family', 'nameEnParts.first']);
    expect(paths(form({ ...elder, nameEnParts: { ...en, first: 'x'.repeat(61) } }))).toEqual(['nameEnParts.first']);
  });

  it('needs neither the father nor the second language', () => {
    const short = { first: 'فاطمة', family: 'الخطيب' };
    expect(paths(form({ ...without('nameEnParts'), nameArParts: short }))).toEqual([]);
    expect(paths(form(without('nameArParts')))).toEqual([]);
    expect(makeValidatedIntakeSchema('+970').parse(form({ ...elder, nameArParts: short })).units[0]!.members[0]!.nameAr).toBe('فاطمة الخطيب');
  });

  it('refuses a name in one piece', () => {
    expect(paths(form({ ...without('nameArParts', 'nameEnParts'), nameAr: 'فاطمة', nameEn: 'Fatima' }))).toEqual(['nameArParts']);
  });

  it('asks the public form for one language too', () => {
    const phone = '0599123456';
    const online = { wakalahAcknowledged: false, wakalahDeferred: true };
    expect(paths(form({ ...without('nameEnParts'), phone }, online), undefined, 'public')).toEqual([]);
    expect(paths(form({ ...without('nameArParts', 'nameEnParts'), phone, nameAr: 'فاطمة' }, online), undefined, 'public')).toEqual(['nameArParts']);
  });
});

describe('the ID number', () => {
  it('is required, unless a reason says why there is none', () => {
    expect(paths(form(without('idNumber')))).toEqual(['idNumber']);
    expect(paths(form({ ...without('idNumber'), noIdReason: 'lost' }))).toEqual([]);
    expect(paths(form({ ...without('idNumber'), noIdReason: 'nonsense' }))).toEqual(['noIdReason']);
  });

  it('counts when it is already sealed', () => expect(paths(form(without('idNumber')), new Set(['e']))).toEqual([]));

  it('is not asked of a child: the ID document is', () => {
    const v = form(elder);
    v.familyType = 'single_mother';
    v.units[0]!.members.push({ ...without('idNumber'), key: 'k', dob: '2015-01-01', roleInHousehold: 'child' });
    v.consent.perPerson.push({ personKey: 'k', agreed: true });
    const r = makeValidatedIntakeSchema('+970').safeParse({ ...v, fatherDetails: { status: { status: 'deceased' } } });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join('.'))).toEqual([]);
  });

  it('is required of everybody whatever the form settings say', () => {
    for (const as of ['staff', 'public'] as const) {
      const settings = resolveForm({ 'member.idNumber': { required: false } }, as);
      const r = makeValidatedIntakeSchema('+970', settings).safeParse(form(without('idNumber')));
      expect(r.success ? [] : r.error.issues.map((i) => i.path.join('.'))).toEqual(['units.0.members.0.idNumber']);
    }
    expect(resolveForm({ 'member.idNumber': { required: false } }, 'public')['member.idNumber']!.required).toBe(true);
  });
});
