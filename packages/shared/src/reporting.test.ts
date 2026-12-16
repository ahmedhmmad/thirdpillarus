import { describe, expect, it } from 'vitest';
import {
  averageDays, combineFigures, exportFileName, isValidTimeZone, periodRange, safeFileName, stripDistinct, todayIn, zeroFigures,
} from './reporting';
import { DashboardFiguresSchema, type SnapshotFigures } from './schemas/reporting';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fig(o: { gross?: string; staff?: string[]; programs?: string[]; byProgram?: { programId: string; events: number; net: string }[]; partners?: { id: string; programs: string[] }[] } = {}): SnapshotFigures {
  const f = zeroFigures();
  f.period.assistance.grossUsdMinor = o.gross ?? '0';
  f.period.assistance.netUsdMinor = o.gross ?? '0';
  f.period.assistance.events = 1;
  f.period.assistance.byProgram = (o.byProgram ?? []).map((p) => ({ programId: p.programId, nameEn: 'P', nameAr: 'ب', events: p.events, netUsdMinor: p.net }));
  f.allTime.partners = (o.partners ?? []).map((p) => ({ partnerId: p.id, name: 'N', country: 'EG', programs: p.programs.length, distributions: 1, families: 2, people: 3, usdMinor: '100' }));
  f.distinct = {
    staffIds: o.staff ?? [], programIds: o.programs ?? [],
    partnerProgramIds: Object.fromEntries((o.partners ?? []).map((p) => [p.id, p.programs])),
  };
  return f;
}

describe('periodRange', () => {
  it('month', () => expect(periodRange({ kind: 'month' }, '2026-11-19')).toEqual({ from: '2026-11-01', to: '2026-11-19' }));
  it('d30', () => expect(periodRange({ kind: 'd30' }, '2026-11-19')).toEqual({ from: '2026-10-21', to: '2026-11-19' }));
  it('quarter', () => expect(periodRange({ kind: 'quarter' }, '2026-11-19')).toEqual({ from: '2026-10-01', to: '2026-11-19' }));
  it('year', () => expect(periodRange({ kind: 'year' }, '2026-11-19')).toEqual({ from: '2026-01-01', to: '2026-11-19' }));
  it('year on 1 Jan', () => expect(periodRange({ kind: 'year' }, '2027-01-01')).toEqual({ from: '2027-01-01', to: '2027-01-01' }));
  it('custom is returned as given', () => expect(periodRange({ kind: 'custom', from: '2026-01-05', to: '2026-02-01' }, '2026-11-19')).toEqual({ from: '2026-01-05', to: '2026-02-01' }));
});

describe('todayIn', () => {
  it('Cairo is already on 1 Nov at 22:30Z on 31 Oct (UTC+2 after DST ends)', () => expect(todayIn('Africa/Cairo', new Date('2026-10-31T22:30:00Z'))).toBe('2026-11-01'));
  it('Cairo vs Riyadh at 21:30Z on 31 Dec', () => {
    const t = new Date('2026-12-31T21:30:00Z');
    expect(todayIn('Africa/Cairo', t)).toBe('2026-12-31');
    expect(todayIn('Asia/Riyadh', t)).toBe('2027-01-01');
  });
  it('stays correct on the DST change days of 2026', () => {
    // Egypt: DST starts last Friday of April (24 Apr 2026, 00:00 -> 01:00) and ends last Thursday of October (29 Oct 2026, 24:00 -> 23:00).
    expect(todayIn('Africa/Cairo', new Date('2026-04-23T22:30:00Z'))).toBe('2026-04-24'); // 00:30 EET
    expect(todayIn('Africa/Cairo', new Date('2026-04-24T20:30:00Z'))).toBe('2026-04-24'); // 23:30 EEST
    expect(todayIn('Africa/Cairo', new Date('2026-10-28T22:30:00Z'))).toBe('2026-10-29'); // 00:30 EEST
    expect(todayIn('Africa/Cairo', new Date('2026-10-29T21:30:00Z'))).toBe('2026-10-29'); // 23:30 EET
  });
});

describe('isValidTimeZone', () => {
  for (const tz of ['Africa/Cairo', 'Asia/Gaza', 'UTC', 'Asia/Calcutta']) it(`accepts ${tz}`, () => expect(isValidTimeZone(tz)).toBe(true));
  for (const tz of ['Mars/Base', '']) it(`rejects ${JSON.stringify(tz)}`, () => expect(isValidTimeZone(tz)).toBe(false));
});

describe('combineFigures', () => {
  it('sums money strings with BigInt', () => {
    const r = combineFigures([fig({ gross: '1000' }), fig({ gross: '2550' })]);
    expect(r.period.assistance.grossUsdMinor).toBe('3550');
    expect(r.period.assistance.events).toBe(2);
  });
  it('does not lose precision on huge sums', () => {
    const r = combineFigures([fig({ gross: '9007199254740993' }), fig({ gross: '1' })]);
    expect(r.period.assistance.grossUsdMinor).toBe('9007199254740994');
  });
  it('counts a shared staff id once and different ids twice', () => {
    expect(combineFigures([fig({ staff: [U(1)] }), fig({ staff: [U(1)] })]).period.assistance.staff).toBe(1);
    expect(combineFigures([fig({ staff: [U(1)] }), fig({ staff: [U(2)] })]).period.assistance.staff).toBe(2);
  });
  it('counts programs and partner programs from the union', () => {
    expect(combineFigures([fig({ programs: [U(1)] }), fig({ programs: [U(1)] })]).period.assistance.programs).toBe(1);
    expect(combineFigures([fig({ programs: [U(1)] }), fig({ programs: [U(2)] })]).period.assistance.programs).toBe(2);
    const same = combineFigures([fig({ partners: [{ id: U(9), programs: [U(1)] }] }), fig({ partners: [{ id: U(9), programs: [U(1)] }] })]);
    expect(same.allTime.partners).toHaveLength(1);
    expect(same.allTime.partners[0]!.programs).toBe(1);
    expect(same.allTime.partners[0]!.people).toBe(6);
    expect(same.allTime.partners[0]!.usdMinor).toBe('200');
    const diff = combineFigures([fig({ partners: [{ id: U(9), programs: [U(1)] }] }), fig({ partners: [{ id: U(9), programs: [U(2)] }] })]);
    expect(diff.allTime.partners[0]!.programs).toBe(2);
  });
  it('merges byProgram by programId', () => {
    const r = combineFigures([
      fig({ byProgram: [{ programId: U(1), events: 2, net: '500' }] }),
      fig({ byProgram: [{ programId: U(1), events: 3, net: '700' }, { programId: U(2), events: 1, net: '5' }] }),
    ]);
    expect(r.period.assistance.byProgram).toHaveLength(2);
    expect(r.period.assistance.byProgram.find((p) => p.programId === U(1))).toMatchObject({ events: 5, netUsdMinor: '1200' });
  });
  it('merges byCurrency by currency', () => {
    const a = fig(); a.period.assistance.byCurrency = [{ currency: 'EGP', grossMinor: '100', reversedMinor: '0', netMinor: '100' }];
    const b = fig(); b.period.assistance.byCurrency = [{ currency: 'EGP', grossMinor: '50', reversedMinor: '10', netMinor: '40' }, { currency: 'USD', grossMinor: '1', reversedMinor: '0', netMinor: '1' }];
    const r = combineFigures([a, b]).period.assistance.byCurrency;
    expect(r).toHaveLength(2);
    expect(r.find((c) => c.currency === 'EGP')).toEqual({ currency: 'EGP', grossMinor: '150', reversedMinor: '10', netMinor: '140' });
  });
  it('the empty list gives all zeros', () => {
    const r = combineFigures([]);
    expect(r.period.assistance.grossUsdMinor).toBe('0');
    expect(r.current.activeFamilies).toBe(0);
    expect(r.allTime.partners).toEqual([]);
    expect(r.distinct.staffIds).toEqual([]);
  });
  it('refuses mixed calcVersion', () => {
    const a = fig(); const b = fig(); b.calcVersion = a.calcVersion + 1;
    expect(() => combineFigures([a, b])).toThrow();
  });
  it('stripDistinct parses with the strict schema and has no distinct key', () => {
    const r = stripDistinct(combineFigures([fig({ staff: [U(1)] })]));
    expect('distinct' in r).toBe(false);
    expect(DashboardFiguresSchema.safeParse(r).success).toBe(true);
  });
});

describe('averageDays', () => {
  it('null for no items', () => expect(averageDays(0, 0)).toBeNull());
  it('rounds to 0.1', () => expect(averageDays(552960, 3)).toBe(2.1));
});

describe('file names', () => {
  it('month', () => expect(exportFileName('dashboard', { period: { kind: 'month' } }, '2026-11-19')).toBe('Third-Pillar-metrics-Nov-2026.pdf'));
  it('d30', () => expect(exportFileName('dashboard', { period: { kind: 'd30' } }, '2026-11-19')).toBe('Third-Pillar-metrics-last-30-days.pdf'));
  it('quarter', () => expect(exportFileName('dashboard', { period: { kind: 'quarter' } }, '2026-11-19')).toBe('Third-Pillar-metrics-Q4-2026.pdf'));
  it('year', () => expect(exportFileName('dashboard', { period: { kind: 'year' } }, '2026-11-19')).toBe('Third-Pillar-metrics-2026.pdf'));
  it('custom', () => expect(exportFileName('dashboard', { period: { kind: 'custom', from: '2026-01-05', to: '2026-02-01' } }, '2026-11-19')).toBe('Third-Pillar-metrics-2026-01-05-to-2026-02-01.pdf'));
  it('statement', () => expect(exportFileName('statement', { ref: 'EG/12' }, '2026-11-19')).toBe('statement-EG-12.pdf'));
  it('safeFileName', () => expect(safeFileName('statement-EG/12 "x".pdf')).toBe('statement-EG-12--x-.pdf'));
  it('safeFileName caps at 100 and keeps .pdf', () => {
    const r = safeFileName(`${'a'.repeat(200)}.pdf`);
    expect(r).toHaveLength(100);
    expect(r.endsWith('.pdf')).toBe(true);
  });
});
