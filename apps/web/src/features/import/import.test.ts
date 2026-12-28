import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { csvProblem, guessMapping, importErrorKey, loadMapping, mappingBody, parseHeader, rowMessageKey, saveMapping } from './import-model';

describe('parseHeader', () => {
  it('reads only the first line, with a BOM, quotes and any of the three delimiters', () => {
    expect(parseHeader('﻿name,"Date, of birth",ID\nsecret,1,2')).toEqual(['name', 'Date, of birth', 'ID']);
    expect(parseHeader('a;b;c\r\nx;y;z')).toEqual(['a', 'b', 'c']);
    expect(parseHeader('a\tb\n1\t2')).toEqual(['a', 'b']);
  });
});

describe('csvProblem', () => {
  it('refuses over 5 MB, and the wrong type', () => {
    expect(csvProblem({ name: 'a.csv', type: 'text/csv', size: 10 })).toBeNull();
    expect(csvProblem({ name: 'a.csv', type: '', size: 10 })).toBeNull();
    expect(csvProblem({ name: 'a.csv', type: 'text/csv', size: 5 * 1024 * 1024 + 1 })).toBe('import.err.file_too_large');
    expect(csvProblem({ name: 'a.xlsx', type: 'application/vnd.ms-excel.sheet', size: 10 })).toBe('import.err.csv_required');
    expect(csvProblem({ name: 'a.csv', type: 'text/csv', size: 0 })).toBe('import.err.empty_file');
  });
});

describe('mapping', () => {
  beforeEach(() => localStorage.clear());
  it('guesses by header name', () => {
    expect(guessMapping(['Name EN', 'dob', 'household_key', 'x'])).toMatchObject({ nameEn: 'Name EN', dob: 'dob', householdKey: 'household_key' });
  });
  it('remembers the mapping per country, and nothing else', () => {
    saveMapping('EG', { nameEn: 'Name', dob: 'Born' });
    expect(loadMapping('EG', ['Name', 'Born', 'Other'])).toEqual({ nameEn: 'Name', dob: 'Born' });
    expect(loadMapping('GZ', ['Name'])).toEqual({});
    // columns that are no longer in the file are dropped
    expect(loadMapping('EG', ['Name'])).toEqual({ nameEn: 'Name' });
    const stored = JSON.stringify(Object.fromEntries(Object.entries(localStorage)));
    expect(stored).toBe(JSON.stringify({ 'bms.import.mapping.EG': '{"nameEn":"Name","dob":"Born"}' }));
  });
  it('needs a name column', () => {
    expect(mappingBody({ dob: 'x' }, false)).toBeNull();
    expect(mappingBody({ nameAr: 'a', dob: '' }, true)).toEqual({ columns: { nameAr: 'a' }, includeDuplicates: true });
  });
});

describe('errors', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  it('maps upload, row and commit errors to both catalogs', () => {
    const errs = [[413, 'file_too_large'], [415, 'csv_required'], [422, 'not_utf8'], [422, 'empty_file'], [422, 'too_many_rows'], [422, 'bad_csv'], [422, 'mapping_column_missing'], [422, 'mapping_name_required'], [422, 'mapping_head_required'], [409, 'already_committed'], [409, 'not_validated']] as const;
    for (const [s, e] of errs) {
      const k = importErrorKey(new ApiError(s, { error: e }));
      expect(en.t(k), e).not.toBe(k);
      expect(ar.t(k), e).not.toBe(k);
    }
    expect(en.t('import.rowNo', { row: 3 })).toBe('Row 3');
    expect(ar.t('import.rowNo', { row: 3 })).toContain('3');
    for (const c of ['name_required', 'dob_required', 'dob_invalid', 'gender_invalid', 'phone_invalid', 'id_invalid', 'relation_invalid', 'status_invalid', 'household_key_required', 'is_head_invalid', 'head_missing', 'head_duplicate', 'child_not_younger', 'status_conflict', 'program_unknown:food', 'weird']) {
      const { key } = rowMessageKey(c);
      expect(en.t(key, { code: 'food' }), c).not.toBe(key);
      expect(ar.t(key, { code: 'food' }), c).not.toBe(key);
    }
  });
});
