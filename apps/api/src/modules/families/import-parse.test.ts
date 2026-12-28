import { describe, expect, it } from 'vitest';
import type { ImportMapping } from '@bms/shared';
import { ImportFileError, parseCsv, parseImport, parseImportDate } from './import-parse';

const mapping: ImportMapping = {
  includeDuplicates: false,
  columns: {
    householdKey: 'hh', isHead: 'head', nameAr: 'name_ar', nameEn: 'name_en', dob: 'dob', gender: 'gender', phone: 'phone', idNumber: 'id',
    relation: 'relation', programCodes: 'programs', status: 'status',
  },
};
const HEADER = 'hh,head,name_ar,name_en,dob,gender,phone,id,relation,programs,status';
const buf = (...lines: string[]) => Buffer.from(lines.join('\n'), 'utf8');
const TODAY = new Date('2026-12-11T00:00:00Z');
const parse = (b: Buffer, m: ImportMapping = mapping) => parseImport(b, m, { phoneCode: '+970', today: TODAY });

describe('parseImport', () => {
  it('reads a well-formed household and normalizes every field', () => {
    const rows = parse(
      buf(
        HEADER,
        'H1,yes,أحمد علي,Ahmad Ali,1980-01-01,male,0599123456,٢٩٨٠١٠١١٢٣٤٥٦٧,,"A, B",current',
        'H1,,فاطمة,,٠٥/٠٣/٢٠١٥,أنثى,,,ابنة,,',
      ),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      row: 2,
      idNumber: '29801011234567',
      errors: [],
      fields: { householdKey: 'H1', isHead: true, nameAr: 'أحمد علي', dob: '1980-01-01', gender: 'male', phone: '+970599123456', programCodes: ['A', 'B'], status: 'current' },
    });
    expect(rows[1]).toMatchObject({ row: 3, idNumber: null, errors: [], fields: { isHead: false, relation: 'child', dob: '2015-03-05', gender: 'female' } });
    // the parsed fields carry no ID number
    expect(JSON.stringify(rows.map((r) => r.fields))).not.toContain('29801011234567');
  });

  it('accepts a BOM, CRLF line endings, quoted fields and a semicolon delimiter', () => {
    const csv = Buffer.from(`\uFEFF${HEADER.replace(/,/g, ';')}\r\nH1;1;"Name; ""Q""";;1990-02-02;;;;;;\r\n`, 'utf8');
    const rows = parse(csv);
    expect(rows[0]!.fields.nameAr).toBe('Name; "Q"');
    expect(rows[0]!.errors).toEqual([]);
  });

  it('parses dates in both forms and refuses impossible ones', () => {
    expect(parseImportDate('1980-01-01', TODAY)).toBe('1980-01-01');
    expect(parseImportDate('31/12/1999', TODAY)).toBe('1999-12-31');
    expect(parseImportDate('٠١/٠٢/٢٠٠٠', TODAY)).toBe('2000-02-01');
    expect(parseImportDate('31/02/2000', TODAY)).toBeNull();
    expect(parseImportDate('2030-01-01', TODAY)).toBeNull();
    expect(parseImportDate('12/31/2000', TODAY)).toBeNull();
    expect(parseImportDate('not a date', TODAY)).toBeNull();
  });

  it('lists each row problem by code', () => {
    const rows = parse(buf(HEADER, 'H1,yes,,,,x,abc,12,sister-in-law,,maybe'));
    expect(rows[0]!.errors).toEqual(expect.arrayContaining(['name_required', 'dob_required', 'gender_invalid', 'phone_invalid', 'id_invalid', 'relation_invalid', 'status_invalid']));
  });

  it('refuses an ID number outside 5 to 32 characters (it is never stored)', () => {
    const rows = parse(buf(HEADER, `H1,yes,A,,1980-01-01,,,${'1'.repeat(33)},,,`, 'H2,yes,B,,1980-01-01,,,1234,,,'));
    expect(rows.map((r) => r.errors)).toEqual([['id_invalid'], ['id_invalid']]);
    expect(rows.map((r) => r.idNumber)).toEqual([null, null]);
  });

  it('flags a household with no head on its first row, and a second head', () => {
    const rows = parse(buf(HEADER, 'H1,no,A,,1980-01-01,,,,spouse,,', 'H1,,B,,1981-01-01,,,,child,,', 'H2,yes,C,,1980-01-01,,,,,,', 'H2,yes,D,,1980-01-01,,,,,,'));
    expect(rows.map((r) => [r.row, r.errors])).toEqual([[2, ['head_missing']], [3, []], [4, []], [5, ['head_duplicate']]]);
  });

  it('flags a son or daughter who is not younger than the parents; another child, and a row that names no relation, are left alone', () => {
    const one = (...members: string[]) => parse(buf(HEADER, 'H1,yes,A,,1980-01-01,,,,,,', ...members)).slice(1).map((r) => r.errors);
    expect(one('H1,,B,,1975-01-01,,,,son,,', 'H1,,C,,2010-01-01,,,,child,,')).toEqual([['child_not_younger'], []]);
    expect(one('H1,,W,,1990-01-01,,,,wife,,', 'H1,,B,,1985-01-01,,,,son,,')).toEqual([[], ['child_not_younger']]);
    expect(one('H1,,B,,1975-01-01,,,,other child,,', 'H1,,C,,1970-01-01,,,,,,')).toEqual([[], []]);
  });

  it('flags a household whose rows disagree on status', () => {
    const rows = parse(buf(HEADER, 'H1,yes,A,,1980-01-01,,,,,,current', 'H1,,B,,2015-01-01,,,,child,,applicant'));
    expect(rows[1]!.errors).toEqual(['status_conflict']);
  });

  it('treats every row as its own household when there is no household column', () => {
    const rows = parse(buf('name,dob', 'A,1980-01-01', 'B,1981-01-01'), { includeDuplicates: false, columns: { nameEn: 'name', dob: 'dob' } });
    expect(rows.map((r) => [r.fields.householdKey, r.fields.isHead, r.errors])).toEqual([['row-2', true, []], ['row-3', true, []]]);
  });

  it('keeps spreadsheet row numbers across blank lines', () => {
    const rows = parse(buf(HEADER, 'H1,yes,A,,1980-01-01,,,,,,', '', 'H2,yes,B,,1980-01-01,,,,,,'));
    expect(rows.map((r) => r.row)).toEqual([2, 4]);
  });

  it('refuses the file itself for a missing column, no rows, bad bytes or too many rows', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof ImportFileError ? e.code : 'other';
      }
      return 'none';
    };
    expect(code(() => parse(buf('hh,head', 'H1,yes')))).toBe('mapping_column_missing');
    expect(code(() => parse(buf(HEADER)))).toBe('empty_file');
    expect(code(() => parse(Buffer.from([0xff, 0xfe, 0x00])))).toBe('not_utf8');
    expect(code(() => parse(buf(HEADER, ...Array.from({ length: 5001 }, (_, i) => `H${i},yes,N${i},,1980-01-01,,,,,,`))))).toBe('too_many_rows');
    expect(code(() => parse(buf(HEADER, ...Array.from({ length: 5000 }, (_, i) => `H${i},yes,N${i},,1980-01-01,,,,,,`))))).toBe('none');
    expect(code(() => parse(buf('hh,name', 'H1,A'), { includeDuplicates: false, columns: { householdKey: 'hh', nameEn: 'name' } }))).toBe('mapping_head_required');
  });
});

describe('parseCsv', () => {
  it('handles quotes, embedded line breaks and an unterminated quote', () => {
    expect(parseCsv('a,"b\nc",d\n"x""y",,z', ',')).toEqual([['a', 'b\nc', 'd'], ['x"y', '', 'z']]);
    expect(() => parseCsv('a,"b', ',')).toThrow(ImportFileError);
  });
});

describe('parseImport messaging consent column', () => {
  const m: ImportMapping = { includeDuplicates: false, columns: { ...mapping.columns, messagingConsent: 'consent' } };
  const H = `${HEADER},consent`;
  const one = (consent: string, phone = '0599123456') => parse(buf(H, `H1,yes,,Ahmad,1980-01-01,,${phone},,,,current,${consent}`), m)[0]!;

  it('a date is the evidence date; blank, no and a missing column record nothing', () => {
    expect(one('2025-03-04').fields.messagingConsent).toBe('2025-03-04');
    expect(one('٠٤/٠٣/٢٠٢٥').fields.messagingConsent).toBe('2025-03-04');
    expect(one('').fields.messagingConsent).toBeNull();
    expect(one('no').fields.messagingConsent).toBeNull();
    expect(one('لا').fields.messagingConsent).toBeNull();
    expect(parse(buf(HEADER, 'H1,yes,,Ahmad,1980-01-01,,0599123456,,,,current'))[0]!.fields.messagingConsent).toBeNull();
    expect(one('2025-03-04').errors).toEqual([]);
  });

  it('never assumes a date: a yes without one, an unreal or future date, or a date without a phone is an error', () => {
    expect(one('yes').errors).toEqual(['consent_date_required']);
    expect(one('نعم').errors).toEqual(['consent_date_required']);
    expect(one('2025-02-30').errors).toEqual(['consent_date_invalid']);
    expect(one('2027-01-01').errors).toEqual(['consent_date_invalid']);
    expect(one('2025-03-04', '').errors).toEqual(['consent_phone_required']);
  });
});
