import { describe, expect, it } from 'vitest';
import { FORM_QUESTIONS, FormOverridesSchema, LOCK_SOURCES, LOCKED_IDS, isRequiredNow, resolveForm } from './catalog';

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
      'wealth.debts', 'wealth.rent', 'medical.condition', 'medical.evacuated'];
    expect(LOCK_SOURCES.map((s) => s.id).sort()).toEqual([...found].sort());
    for (const id of found) expect(byId(id)?.locked, id).toBeDefined();
    expect([...LOCKED_IDS].sort()).toEqual([...found].sort());
  });

  it('public resolve keeps ID optional with today\'s label', () => {
    const r = resolveForm({}, 'public');
    expect(r['member.idNumber']).toMatchObject({ labelEn: 'ID number (optional)', labelAr: 'رقم الهوية (اختياري)', required: false, locked: true });
    expect(r.details).toMatchObject({ labelEn: 'Address details (optional)', required: false });
    expect(r.email).toMatchObject({ labelEn: 'Email (optional)', required: false });
    expect(r.phone!.labelEn).toBe('Mobile number');
  });

  it('staff resolve requires ID', () => {
    expect(resolveForm({}, 'staff')['member.idNumber']).toMatchObject({ labelEn: 'National ID / passport no.', required: true, locked: true });
  });

  it('override required:false on staff ID is ignored', () => {
    expect(resolveForm({ 'member.idNumber': { required: false } }, 'staff')['member.idNumber']!.required).toBe(true);
  });

  it('a public-optional locked question may be made required by an admin', () => {
    expect(resolveForm({ 'member.idNumber': { required: true } }, 'public')['member.idNumber']!.required).toBe(true);
  });

  it('the plan minimum is locked', () => {
    for (const id of ['member.idNumber', 'phone', 'member.dob', 'member.name', 'member.gender', 'familyType', 'governorate', 'details', 'medical.condition', 'medical.evacuated', 'wealth.cash', 'wealth.rent', 'wealth.monthlyIncome'])
      expect(LOCKED_IDS.has(id), id).toBe(true);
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
    const r = resolveForm({ 'member.idNumber': { required: false }, phone: { required: false } }, 'staff');
    expect(r['member.idNumber']).toMatchObject({ required: true, locked: true });
    expect(r.phone!.required).toBe(true);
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
      expect(q.required, q.id).toBe(!q.locked!.conditional);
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
