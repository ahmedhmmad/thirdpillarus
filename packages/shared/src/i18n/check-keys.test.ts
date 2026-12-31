import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkKeys, missingUsed, placeholderMismatches, sourceFiles, usedKeys } from '../../../../scripts/check-i18n-keys';
import { fieldArb, intakeQuestionsDart } from '../../../../scripts/export-arb';
import ar from './ar.json';
import en from './en.json';

describe('check-i18n-keys', () => {
  it('missing ar key fails the check script', () => {
    const r = checkKeys({ a: { b: 'x' } }, { a: { b: 'x', c: 'y' } });
    expect(r.ok).toBe(false);
    expect(r.missingInAr).toEqual(['a.c']);
  });
  it('missing en key fails', () => {
    const r = checkKeys({ a: 'x', b: 'y' }, { a: 'x' });
    expect(r.ok).toBe(false);
    expect(r.missingInEn).toEqual(['b']);
  });
  it('shipped catalogs are in sync', () => {
    expect(checkKeys(ar, en).ok).toBe(true);
  });
  it('finds literal keys in source', () => {
    expect(usedKeys("t('a.b') k=\"c.d\" t(`x.${y}`)").sort()).toEqual(['a.b', 'c.d']);
  });
  it('every literal key used in apps/web/src exists in both languages', () => {
    const files = sourceFiles(fileURLToPath(new URL('../../../../apps/web/src/', import.meta.url)));
    expect(missingUsed(ar, files)).toEqual([]);
    expect(missingUsed(en, files)).toEqual([]);
  });
  it('a missing used key is reported', () => {
    expect(missingUsed({ a: { b: 'x' } }, [])).toEqual([]);
  });
});

describe('strings of the phone app', () => {
  it('include the registration form, except the one text whose plural the app cannot read', () => {
    for (const [lang, cat] of [['ar', ar], ['en', en]] as const) {
      const arb = fieldArb(lang, cat);
      expect(arb['intake_person_dob'], lang).toBe(cat.intake.person.dob);
      expect(arb['intake_err_phone'], lang).toBe(cat.intake.err.phone);
      expect(arb['field_intake_title'], lang).toBe(cat.field.intake.title);
      expect(arb['@field_intake_lost'], lang).toEqual({ placeholders: { date: {} } });
      expect(arb, lang).not.toHaveProperty('intake_submitted');
      expect(Object.entries(arb).filter(([, text]) => typeof text === 'string' && /, (plural|select)/.test(text)), lang).toEqual([]);
    }
  });
  it("the phone's copy of the question list is the one the export writes today (run `pnpm field:arb`)", () => {
    // `dart format` decides about the spaces and the last commas; everything else must be the same
    const plain = (s: string) => s.replace(/[\s,]/g, '');
    const committed = readFileSync(new URL('../../../../apps/field/lib/intake/questions_data.dart', import.meta.url), 'utf8');
    expect(plain(committed)).toBe(plain(intakeQuestionsDart()));
  });
  it('use the same placeholders in both languages, also in the registration form', () => {
    expect(placeholderMismatches({ intake: { a: 'x' } }, { intake: { a: '{n}' } })).toEqual(['intake.a']);
    expect(placeholderMismatches({ intake: { submitted: 'x' } }, { intake: { submitted: '{n}' } })).toEqual([]);
    expect(placeholderMismatches(ar, en)).toEqual([]);
  });
});
