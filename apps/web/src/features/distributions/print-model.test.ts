import { describe, expect, it } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { isLtrColumn, issueOutcome, sheetCell, sheetColumns, sheetPlace, sheetWhen, tokenCards } from './print-model';

const row = { n: 1, ref: 'TP-GZ-00418', guardianName: 'فاطمة محمد أبو حسن', beneficiaryName: 'عمر 2', phone: '+970 59 412 7788' };

describe('sheet columns', () => {
  it('a household list has one name column, a per-person list a guardian and a beneficiary', () => {
    expect(sheetColumns('general')).toEqual(['n', 'ref', 'name', 'phone', 'signature']);
    expect(sheetColumns('person')).toEqual(['n', 'ref', 'guardian', 'beneficiary', 'phone', 'signature']);
  });
  it('no heading says mother or orphan, in code or in either language', () => {
    const cols = [...sheetColumns('general'), ...sheetColumns('person')].join(' ');
    expect(cols).not.toMatch(/mother|orphan/i);
    for (const lang of [en, ar]) {
      const headings = JSON.stringify(lang.distributions.print.sheet);
      expect(headings).not.toMatch(/mother|orphan|الأم(?!ر)|اليتيم|يتيم/i);
    }
  });
  it('cells keep the record as given; a missing phone or guardian is an empty cell', () => {
    expect(sheetCell('guardian', row)).toBe('فاطمة محمد أبو حسن');
    expect(sheetCell('beneficiary', row)).toBe('عمر 2');
    expect(sheetCell('phone', { ...row, phone: null })).toBe('');
    expect(sheetCell('guardian', { ...row, guardianName: null })).toBe('');
    expect(sheetCell('signature', row)).toBe('');
  });
  it('IDs and phone numbers print left to right; names do not', () => {
    expect(isLtrColumn('ref')).toBe(true);
    expect(isLtrColumn('phone')).toBe(true);
    expect(isLtrColumn('name')).toBe(false);
  });
});

describe('sheet header', () => {
  it('shows the day and the time range, Latin digits in Arabic', () => {
    expect(sheetWhen({ date: '2026-10-30', startTime: '09:00', endTime: '15:00' }, 'ar')).toMatch(/^[^٠-٩]*2026[^٠-٩]*09:00 – 15:00$/);
    expect(sheetWhen({ date: '2026-10-30', startTime: null, endTime: null }, 'en')).toBe('Oct 30, 2026');
  });
  it('the place is the name and, when there is one, the address', () => {
    expect(sheetPlace({ locationName: 'Community centre', locationAddress: 'Block 4' })).toBe('Community centre، Block 4');
    expect(sheetPlace({ locationName: 'Community centre', locationAddress: '' })).toBe('Community centre');
  });
});

describe('token cards', () => {
  const items = [{ recipientId: 'r1', householdId: 'h1', token: 'tp1.AAA' }, { recipientId: 'r9', householdId: 'h9', token: 'tp1.BBB' }];
  it('joins names and family refs; an unknown recipient still prints its token', () => {
    const cards = tokenCards(items, [{ id: 'r1', householdRef: 'TP-GZ-00418', name: 'Fatima' }]);
    expect(cards).toEqual([
      { recipientId: 'r1', householdId: 'h1', ref: 'TP-GZ-00418', name: 'Fatima', token: 'tp1.AAA' },
      { recipientId: 'r9', householdId: 'h9', ref: null, name: '', token: 'tp1.BBB' },
    ]);
  });
  it('a replay returns no tokens and says they were shown once', () => {
    expect(issueOutcome({ items: [], tokensShownOnce: true })).toEqual({ kind: 'shown_once' });
    expect(issueOutcome({ items })).toEqual({ kind: 'cards', items });
    expect(issueOutcome({ items: [] })).toEqual({ kind: 'none' });
  });
});
