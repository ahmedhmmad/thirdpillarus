import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { LOCKED, ORG_WIDE, PERMISSIONS, ROLE_LIMIT, ROLE_PERMISSIONS, VIEW_OF, SnapshotFiguresSchema, periodRange, zeroFigures, type SnapshotFigures } from '@bms/shared';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow = Row>(url: string, text: string, params: unknown[] = [], user?: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (user) await c.query(`select set_config('app.user_id', $1, false)`, [user]);
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Every key and every string value in a JSON tree. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
}

/** 0044: reporting snapshots, exports, figures and the SQL permission helper (Phase 4a, Task 2). */
describe('reporting (0044)', () => {
  let db: TestDb;
  let eg: string, gz: string, wb: string;
  const U = '00000000-0000-0000-0000-0000000000a1'; // logs events (a staff member)
  const U2 = '00000000-0000-0000-0000-0000000000a2'; // another staff member
  const a = (text: string, params: unknown[] = [], user?: string) => admin(db.url, text, params, user);
  const personal: string[] = []; // names, ref codes, phone numbers, ids: none may appear in any snapshot
  const ids = { hhA: '', hhB: '', hhD: '', pA1: '', pA2: '', pA3: '', pB1: '', pB2: '', pB3: '' };

  const figures = async (country: string, from: string, to: string): Promise<SnapshotFigures> => {
    const f = (await a(`select app.report_figures_internal($1, $2, $3) as f`, [country, from, to]))[0]!.f;
    return SnapshotFiguresSchema.parse(f);
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await a(`select id, code from countries`);
    const id = (code: string) => c.find((r) => r.code === code)!.id as string;
    eg = id('EG'); gz = id('GZ'); wb = id('WB');
    await a(`insert into users (id, email, name_en) values ($1, 'u1@example.org', 'Staff One'), ($2, 'u2@example.org', 'Staff Two')`, [U, U2]);
    const program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','يتيم','Orphans') returning id`))[0]!.id;
    const program2 = (await a(`insert into programs (code, name_ar, name_en) values ('FOOD','غذاء','Food') returning id`))[0]!.id;

    const hh = async (status: string, ref: string, approvedAt: string | null, createdAt = '2026-01-01T00:00:00Z') => {
      personal.push(ref);
      return (await a(`insert into households (country_id, status, intake_source, preferred_language, ref_code, approved_at, created_at) values ($1,$2,'staff','ar',$3,$4,$5) returning id`,
        [eg, status, ref, approvedAt, createdAt]))[0]!.id as string;
    };
    const person = async (h: string, role: string, name: string, dob: string | null, gender: string | null) => {
      personal.push(name);
      return (await a(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, details) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [eg, h, role, name, dob, gender, JSON.stringify({ phone: `+2010${name.length}000111` })]))[0]!.id as string;
    };
    ids.hhA = await hh('active', 'TP-EG-00001', '2026-11-02T10:00:00Z');
    ids.hhB = await hh('active', 'TP-EG-00002', '2026-10-15T10:00:00Z');
    ids.hhD = await hh('denied', 'TP-EG-00003', null);
    ids.pA1 = await person(ids.hhA, 'head', 'Layla Hassan', '1985-01-01', 'female');
    ids.pA2 = await person(ids.hhA, 'spouse', 'Omar Hassan', '1995-01-01', 'female');
    ids.pA3 = await person(ids.hhA, 'child', 'Salma Hassan', '2015-05-05', 'male');
    await person(ids.hhA, 'child', 'Yusuf Hassan', '2022-03-01', 'male');
    await person(ids.hhA, 'other_adult', 'Nour Hassan', null, null); // no date of birth
    ids.pB1 = await person(ids.hhB, 'head', 'Karim Saleh', '1980-01-01', 'male');
    ids.pB2 = await person(ids.hhB, 'child', 'Dina Saleh', '2012-02-02', 'female');
    ids.pB3 = await person(ids.hhB, 'parent', 'Fouad Saleh', '1950-01-01', 'male');
    await person(ids.hhD, 'head', 'Denied Head', '1990-01-01', 'male');
    await person(ids.hhD, 'child', 'Denied Child', '2018-01-01', 'female');
    personal.push(...Object.values(ids).filter(Boolean));

    await a(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ('2026-11-01','EGP',0.02,'manual','confirmed')`);
    const rate = (await a(`select id from rates where currency = 'EGP'`))[0]!.id;
    const ev = async (o: Record<string, unknown>, user = U) => {
      const v: Record<string, unknown> = {
        country_id: eg, household_id: ids.hhA, person_id: ids.pA1, program_id: program, type: 'food_parcel', method: 'cash', amount_minor: 10000, currency: 'USD',
        fund: 'sadaqah', funding_source: 'pool', event_date: '2026-11-01', usd_per_unit: '1', usd_amount_minor: 10000, flag_pending_rate: false, ...o,
      };
      v.collected_by_person_id = v.person_id;
      const cols = Object.keys(v);
      return (await a(`insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(v), user))[0]!.id as string;
    };
    const usd = (minor: number, over: Record<string, unknown> = {}) => ({ amount_minor: minor, usd_amount_minor: minor, ...over });
    await ev(usd(10000)); // 100.00 USD, A1, 1 Nov
    await ev({ household_id: ids.hhB, person_id: ids.pB1, program_id: program2, currency: 'EGP', amount_minor: 50000, rate_id: rate, usd_per_unit: '0.0200000000', usd_amount_minor: 1000 }, U2);
    await ev({ person_id: ids.pA2, program_id: program2, currency: 'EGP', amount_minor: 20000, usd_per_unit: null, usd_amount_minor: null, flag_pending_rate: true }, U2);
    const fifty = await ev(usd(5000, { household_id: ids.hhB, person_id: ids.pB2, event_date: '2026-11-05' }));
    await ev(usd(-5000, { household_id: ids.hhB, person_id: ids.pB2, event_date: '2026-11-05', created_at: '2026-11-05T10:00:00Z', reverses_event_id: fifty }));
    const thirty = await ev(usd(3000, { person_id: ids.pA3, event_date: '2026-10-20' }));
    // a real reversal copies its original's event_date (Oct 20) and is recorded on the 10th of November: it is November's
    await ev(usd(-3000, { person_id: ids.pA3, event_date: '2026-10-20', created_at: '2026-11-10T10:00:00Z', reverses_event_id: thirty }));
    await ev(usd(4000, { household_id: ids.hhB, person_id: ids.pB3, event_date: '2026-10-31' }));

    const item = (kind: string, h: string, created: string, decided: string | null, decision: unknown, person: string | null = null) =>
      a(`insert into review_items (country_id, kind, household_id, person_id, status, decision, decided_at, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [eg, kind, h, person, decided ? 'done' : 'open', decision ? JSON.stringify(decision) : null, decided, created]);
    await item('application', ids.hhA, '2026-10-31T22:30:00Z', '2026-11-06T22:30:00Z', { decision: 'approve' });
    await item('application', ids.hhD, '2026-11-03T10:00:00Z', '2026-11-03T10:00:00Z', { decision: 'deny' });
    await item('application', ids.hhB, '2026-11-04T10:00:00Z', null, null);
    await item('zakat_review', ids.hhA, '2026-11-05T10:00:00Z', '2026-11-07T10:00:00Z', { auto: 'superseded' }, ids.pA1);
    await item('message_problem', ids.hhA, '2026-11-08T10:00:00Z', null, null);
    await item('message_problem', ids.hhD, '2026-11-08T10:00:00Z', '2026-11-09T10:00:00Z', { decision: 'called' });
  });
  afterAll(() => db?.stop());

  describe('figures', () => {
    it('November: events, reversals, pending rate and the USD sums', async () => {
      const f = await figures(eg, '2026-11-01', '2026-11-19');
      const s = f.period.assistance;
      expect(s.events).toBe(4);
      expect(s.reversalEvents).toBe(2);
      expect(s.pendingRateEvents).toBe(1);
      expect(s.grossUsdMinor).toBe(String(10000 + 1000 + 5000));
      expect(s.reversedUsdMinor).toBe(String(5000 + 3000));
      expect(s.netUsdMinor).toBe(String(16000 - 8000));
      expect(s.staff).toBe(2);
      expect(s.programs).toBe(2);
      const egp = s.byCurrency.find((r) => r.currency === 'EGP')!;
      expect(egp).toEqual({ currency: 'EGP', grossMinor: '70000', reversedMinor: '0', netMinor: '70000' });
      const usd = s.byCurrency.find((r) => r.currency === 'USD')!;
      expect(usd).toEqual({ currency: 'USD', grossMinor: '15000', reversedMinor: '8000', netMinor: '7000' });
      const byName = Object.fromEntries(s.byProgram.map((r) => [r.nameEn, r]));
      expect(byName.Orphans).toMatchObject({ events: 2, netUsdMinor: '7000' });
      expect(byName.Food).toMatchObject({ events: 2, netUsdMinor: '1000' });
      expect(f.calcVersion).toBe(1);
      // net is gross minus reversed by construction, in total, per currency and per program
      expect(BigInt(s.netUsdMinor)).toBe(BigInt(s.grossUsdMinor) - BigInt(s.reversedUsdMinor));
      for (const r of s.byCurrency) expect(BigInt(r.netMinor)).toBe(BigInt(r.grossMinor) - BigInt(r.reversedMinor));
    });

    it('October: the reversed event stays in October and its reversal is not counted there', async () => {
      const f = await figures(eg, '2026-10-01', '2026-10-31');
      expect(f.period.assistance.events).toBe(2);
      expect(f.period.assistance.grossUsdMinor).toBe('7000');
      expect(f.period.assistance.reversedUsdMinor).toBe('0');
      expect(f.period.assistance.reversalEvents).toBe(0);
      // the 22:30Z application is 00:30 on 1 November in Cairo
      expect(f.period.applications.received).toBe(0);
    });

    it('a reversal recorded at 22:30 UTC on the last day of a month lands in the next month of a UTC+2 country (Gaza); its original stays in its own month', async () => {
      const program = (await a(`select id from programs where code = 'ORPH'`))[0]!.id;
      const h = (await a(`insert into households (country_id, status, intake_source, preferred_language, ref_code) values ($1,'denied','staff','ar','TP-GZ-00001') returning id`, [gz]))[0]!.id;
      const pe = (await a(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Gaza Head','1985-01-01','female') returning id`, [gz, h]))[0]!.id;
      const ev = async (minor: number, o: Record<string, unknown>) => {
        const v: Record<string, unknown> = {
          country_id: gz, household_id: h, person_id: pe, collected_by_person_id: pe, program_id: program, type: 'food_parcel', method: 'cash', amount_minor: minor, currency: 'USD',
          fund: 'sadaqah', funding_source: 'pool', usd_per_unit: '1', usd_amount_minor: minor, flag_pending_rate: false, ...o,
        };
        const cols = Object.keys(v);
        return (await a(`insert into assistance_events (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(v), U))[0]!.id as string;
      };
      const original = await ev(7000, { event_date: '2026-10-31', created_at: '2026-10-31T10:00:00Z' });
      // 22:30 UTC on 31 October is 00:30 on 1 November in Gaza (UTC+2 in winter); the reversal copies its original's event_date
      await ev(-7000, { event_date: '2026-10-31', created_at: '2026-10-31T22:30:00Z', reverses_event_id: original });
      const nov = (await figures(gz, '2026-11-01', '2026-11-30')).period.assistance;
      expect(nov.reversalEvents).toBe(1);
      expect(nov.reversedUsdMinor).toBe('7000');
      expect(nov.events).toBe(0); // the original is not November's
      expect(nov.grossUsdMinor).toBe('0');
      const oct = (await figures(gz, '2026-10-01', '2026-10-31')).period.assistance;
      expect(oct.events).toBe(1);
      expect(oct.grossUsdMinor).toBe('7000');
      expect(oct.reversalEvents).toBe(0); // the reversal is not October's, whenever its original was dated
      expect(oct.reversedUsdMinor).toBe('0');
    });

    it('reach counts people of effective events only, households once, members and ages on the end date', async () => {
      const r = (await figures(eg, '2026-11-01', '2026-11-19')).period.reach;
      expect(r.directBeneficiaries).toBe(3);
      expect(r.householdsServed).toBe(2);
      expect(r.householdMembersReached).toBe(8);
      expect(r.gender).toEqual({ female: 3, male: 4, unknown: 1 });
      expect(r.age).toEqual({ a0_5: 1, a6_12: 1, a13_17: 1, a18_35: 1, a36_59: 2, a60: 1, unknown: 1 });
    });

    it('current: open reversal requests are counted', async () => {
      const e = (await a(`select id from assistance_events where country_id = $1 and reverses_event_id is null limit 1`, [eg]))[0]!.id;
      await a(`insert into reversal_requests (country_id, target, event_id, reason, needs_manager, needs_finance, requested_by) values ($1,'event',$2,'entered in error twice',true,false,$3)`, [eg, e, U2], U2);
      expect((await figures(eg, '2026-11-01', '2026-11-19')).current.attention.reversalRequests).toBe(1);
    });

    it('current: the person without a date of birth is neither an adult nor a dependent', async () => {
      const c = (await figures(eg, '2026-11-01', '2026-11-19')).current;
      expect(c.activeFamilies).toBe(2);
      expect(c.ageUnknown).toBe(1);
      expect(c.activeAdults).toBe(4);
      expect(c.dependents).toBe(3);
      expect(c.activeAdults + c.dependents + c.ageUnknown).toBe(8);
      expect(c.applicationsPending).toBe(1);
      expect(c.attention.openReview).toEqual({ application: 1, missing_documents: 0, safeguarding_visit: 0, zakat_review: 0 });
      expect(c.attention.pendingRateEvents).toBe(1);
      // only the household with an open message problem counts; the decided one does not
      expect(c.attention.messageProblems).toBe(1);
    });

    it('applications use the country-local date; the average is in whole seconds; the zakat auto-settle is not counted', async () => {
      const ap = (await figures(eg, '2026-11-01', '2026-11-19')).period.applications;
      expect(ap).toMatchObject({ received: 3, approved: 1, denied: 1, waitingList: 0, secondsApproved: 518400, secondsDenied: 0, secondsWaitingList: 0 });
    });

    it('registrations use the local approval date', async () => {
      const r = (await figures(eg, '2026-11-01', '2026-11-19')).period.registrations;
      expect(r).toEqual({ newFamilies: 1, newAdults: 2 });
    });

    it('holds ids of staff and programs only: no name, ref code, phone, or person or household id anywhere', async () => {
      const f = await figures(eg, '2026-11-01', '2026-11-19');
      expect([...f.distinct.staffIds].sort()).toEqual([U, U2]);
      expect(f.distinct.staffIds.every((s) => UUID.test(s))).toBe(true);
      expect(f.distinct.programIds).toHaveLength(2);
      const all = strings(f);
      for (const p of personal) expect(all.filter((s) => s.toLowerCase().includes(p.toLowerCase()))).toEqual([]);
      expect(all.filter((s) => /@|\+\d{6,}/.test(s))).toEqual([]);
    });

    it('an empty country is all zeros', async () => {
      expect(await figures(wb, '2026-11-01', '2026-11-19')).toEqual(zeroFigures());
    });

    it('partners: this country\'s closed distributions, one row per partner, from the run the distribution closed on', async () => {
      const prog = (await a(`select id from programs where code = 'ORPH'`))[0]!.id;
      const prog2 = (await a(`select id from programs where code = 'FOOD'`))[0]!.id;
      const partner = (await a(`insert into partners (name, type, country, address, contact_name, contact_email, contact_phone, status)
        values ('Hope Foundation','foundation','Jordan','Amman','Sam','s@example.org','+962700','active') returning id`))[0]!.id;
      await a(`insert into program_partners (program_id, partner_id) values ($1,$3), ($2,$3)`, [prog, prog2, partner]);
      const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
      const dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
        values ($1,'AL-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, prog, loc]))[0]!.id;
      const funding = (await a(`insert into distribution_funding (distribution_id, partner_id, budget_minor, fund, position) values ($1,$2,100000,'sadaqah',1) returning id`, [dist, partner]))[0]!.id;
      const item = (await a(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000) returning id`, [dist]))[0]!.id;
      const station = (await a(`select id from distribution_stations where distribution_id = $1`, [dist]))[0]!.id;
      const evs: [string, string][] = [];
      for (const name of ['P1', 'P2']) {
        const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
        const p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [gz, hh, name]))[0]!.id;
        const rec = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id, station_id, status, via) values ($1,$2,$3,$4,'collected','listed') returning id`, [gz, dist, hh, station]))[0]!.id;
        const col = (await a(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, device_time, late, collected_by_person_id)
          values (gen_random_uuid(),$1,$2,$3,$4,$5,'manual','online',now(),false,$6) returning id`, [gz, dist, rec, hh, station, p], U))[0]!.id;
        evs.push([hh, (await a(`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source,
            event_date, usd_per_unit, usd_amount_minor, distribution_id, flag_needs_review, source, collection_id, distribution_item_id)
          values ($1,$2,$3,$3,$4,'monthly_cash','cash',10000,'USD','sadaqah','pool','2031-01-10',1,10000,$5,false,'distribution',$6,$7) returning id`, [gz, hh, p, prog, dist, col, item], U))[0]!.id]);
      }
      for (const [h, e] of evs) {
        await a(`insert into distribution_allocations (country_id, distribution_id, run_no, funding_id, household_id, event_id, amount_minor) values ($1,$2,1,$3,$4,$5,10000)`, [gz, dist, funding, h, e]);
      }
      // not closed yet: nothing counts
      expect((await figures(gz, '2026-11-01', '2026-11-19')).allTime.partners).toEqual([]);
      await a(`update distributions set status = 'closed' where id = $1`, [dist]);
      const f = await figures(gz, '2026-11-01', '2026-11-19');
      expect(f.current.attention.distributionsWithoutSheet).toBe(0);
      await a(`update distributions set closed_without_sheet = true where id = $1`, [dist]);
      expect((await figures(gz, '2026-11-01', '2026-11-19')).current.attention.distributionsWithoutSheet).toBe(1);
      expect(f.allTime.partners).toEqual([{ partnerId: partner, name: 'Hope Foundation', country: 'Jordan', programs: 2, distributions: 1, families: 2, people: 2, usdMinor: '20000' }]);
      expect(f.distinct.partnerProgramIds[partner]!.sort()).toEqual([prog, prog2].sort());
      // another country sees none of it
      expect((await figures(eg, '2026-11-01', '2026-11-19')).allTime.partners).toEqual([]);
    });
  });

  describe('refresh, prune and the dirty marker', () => {
    const worker = () => db.asRole('app_worker');
    it('writes the four standard rows, then a newer version of each; the latest view shows four', async () => {
      const w = worker();
      await sql`select app.report_refresh(${eg}::uuid, '2026-11-19'::date)`.execute(w);
      const first = await a(`select period_kind, period_from::text f, period_to::text t, version::bigint v, as_of, calc_version from report_snapshots where country_id = $1 order by period_kind`, [eg]);
      expect(first.map((r) => r.period_kind)).toEqual(['d30', 'month', 'quarter', 'year']);
      expect(first.every((r) => r.t === '2026-11-19' && r.calc_version === 1)).toBe(true);
      expect(first.find((r) => r.period_kind === 'month')!.f).toBe('2026-11-01');
      const figs = (await a(`select figures from report_snapshots where country_id = $1 and period_kind = 'month'`, [eg]))[0]!.figures;
      expect(SnapshotFiguresSchema.parse(figs).period.assistance.events).toBe(4);
      await sql`select app.report_refresh(${eg}::uuid, '2026-11-19'::date)`.execute(w);
      expect(await a(`select 1 from report_snapshots where country_id = $1`, [eg])).toHaveLength(8);
      const latest = await a(`select period_kind, version::bigint v, as_of from report_snapshots_latest where country_id = $1 order by period_kind`, [eg]);
      expect(latest).toHaveLength(4);
      for (const l of latest) {
        const old = first.find((r) => r.period_kind === l.period_kind)!;
        expect(BigInt(l.v) > BigInt(old.v)).toBe(true);
        expect(l.as_of > old.as_of).toBe(true);
      }
    });

    it('uses the same period rules as periodRange', async () => {
      const w = worker();
      for (const today of ['2026-11-19', '2027-01-01', '2028-03-31', '2024-02-29', '2026-12-31']) {
        await sql`select app.report_refresh(${wb}::uuid, ${today}::date)`.execute(w);
        const rows = await a(`select period_kind, period_from::text f, period_to::text t from report_snapshots where country_id = $1 and as_of = (select max(as_of) from report_snapshots where country_id = $1)`, [wb]);
        expect(rows).toHaveLength(4);
        for (const r of rows) expect({ from: r.f, to: r.t }).toEqual(periodRange({ kind: r.period_kind }, today));
      }
    });

    it('prune keeps the latest version of each kind and deletes the rest past 24 hours', async () => {
      await a(`update report_snapshots set as_of = as_of - interval '30 hours' where country_id = $1`, [eg]);
      const before = await a(`select period_kind, max(version::bigint)::text v from report_snapshots where country_id = $1 group by 1 order by 1`, [eg]);
      const [r] = (await sql<{ snapshots_pruned: number }>`select * from app.report_prune()`.execute(worker())).rows;
      expect(r!.snapshots_pruned).toBeGreaterThanOrEqual(4);
      const left = await a(`select period_kind, version::text v from report_snapshots where country_id = $1 order by 1`, [eg]);
      expect(left).toEqual(before);
    });

    it('the dirty marker: mark between begin and end asks for another run; no mark, no run', async () => {
      const w = worker();
      await sql`select app.report_refresh_begin()`.execute(w);
      await sql`select app.report_mark_dirty()`.execute(db.asRole('app_api', [eg], U));
      expect((await sql<{ r: boolean }>`select app.report_refresh_end(null) as r`.execute(w)).rows[0]!.r).toBe(true);
      await sql`select app.report_refresh_begin()`.execute(w);
      expect((await sql<{ r: boolean }>`select app.report_refresh_end('boom') as r`.execute(w)).rows[0]!.r).toBe(false);
      expect((await a(`select last_error, last_finished_at is not null as done from report_refresh_state`))[0]).toEqual({ last_error: 'boom', done: true });
      await sql`select app.report_refresh_begin()`.execute(w);
      await sql`select app.report_refresh_end(null)`.execute(w);
      expect((await a(`select last_error from report_refresh_state`))[0]!.last_error).toBeNull();
    });
  });

  describe('permission helper (call 1b)', () => {
    it('the SQL tables hold exactly the pairs of ROLE_PERMISSIONS and LOCKED', async () => {
      const rp = (await a(`select role, permission from app.role_permissions`)).map((r) => `${r.role}:${r.permission}`).sort();
      expect(rp).toEqual(Object.entries(ROLE_PERMISSIONS).flatMap(([r, ps]) => ps.map((p) => `${r}:${p}`)).sort());
      const lk = (await a(`select permission, role from app.locked_permissions`)).map((r) => `${r.permission}:${r.role}`).sort();
      expect(lk).toEqual(Object.entries(LOCKED).flatMap(([p, rs]) => rs!.map((r) => `${p}:${r}`)).sort());
      const lim = (await a(`select role, permission from app.role_limits`)).map((r) => `${r.role}:${r.permission}`).sort();
      expect(lim).toEqual(Object.entries(ROLE_LIMIT).flatMap(([r, ps]) => ps!.map((p) => `${r}:${p}`)).sort());
      const views = (await a(`select edit, view from app.view_permissions`)).map((r) => `${r.edit}:${r.view}`).sort();
      expect(views).toEqual(Object.entries(VIEW_OF).map(([e, v]) => `${e}:${v}`).sort());
      expect((await a(`select permission from app.org_wide_permissions`)).map((r) => r.permission).sort()).toEqual([...ORG_WIDE].sort());
    });

    it('app.known_permissions holds exactly PERMISSIONS', async () => {
      const k = (await a(`select permission from app.known_permissions`)).map((r) => r.permission).sort();
      expect(k).toEqual([...PERMISSIONS].sort());
    });

    it('the tables are not readable by the app roles', async () => {
      for (const t of ['app.role_permissions', 'app.locked_permissions', 'app.known_permissions', 'app.role_limits', 'app.view_permissions', 'app.org_wide_permissions']) {
        await expect(sql.raw(`select * from ${t}`).execute(db.asRole('app_api', [eg], U))).rejects.toThrow(/permission denied/);
        await expect(sql.raw(`select * from ${t}`).execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied/);
      }
    });

    it('spot checks: role, override, locked grant, system admin everywhere', async () => {
      const mk = async (roles: [string, string][], overrides: [string, string, string][] = []) => {
        const u = (await a(`insert into users (email, name_en) values ($1, 'T') returning id`, [`h${Math.random()}@x.org`]))[0]!;
        for (const [c, r] of roles) await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [u.id, c, r]);
        for (const [c, p, e] of overrides) await a(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,$3,$4)`, [u.id, c, p, e]);
        return u.id as string;
      };
      const has = async (u: string, c: string, p: string) => (await a(`select app.staff_has_permission($1,$2,$3) as ok`, [u, c, p]))[0]!.ok as boolean;
      const cw = await mk([[eg, 'case_worker']], [[eg, 'export', 'grant'], [eg, 'dashboard', 'revoke'], [eg, 'rates', 'grant']]);
      expect(await has(cw, eg, 'beneficiaries')).toBe(true);
      expect(await has(cw, eg, 'export')).toBe(true); // grant
      expect(await has(cw, eg, 'dashboard')).toBe(false); // revoke
      expect(await has(cw, eg, 'rates')).toBe(false); // a locked permission is never granted outside its roles
      expect(await has(cw, gz, 'beneficiaries')).toBe(false); // no role there
      const sa = await mk([[gz, 'system_admin']]);
      expect(await has(sa, eg, 'dashboard')).toBe(true); // system admin anywhere is system admin everywhere
      expect(await has(sa, eg, 'rates')).toBe(false);
      expect(await has(U, eg, 'dashboard')).toBe(false); // no role at all
      const odd = await mk([[eg, 'case_worker']], [[eg, 'not_a_permission', 'grant']]);
      expect(await has(odd, eg, 'not_a_permission')).toBe(false); // the API ignores an unknown name
      expect(await has(odd, eg, 'dashboard')).toBe(true);
    });
  });

  describe('permissions and RLS', () => {
    let gazaUser: string;
    beforeAll(async () => {
      const u = (await a(`insert into users (email, name_en) values ('gaza@x.org', 'G') returning id`))[0]!;
      gazaUser = u.id;
      await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'country_manager')`, [gazaUser, gz]);
    });

    it('a Gaza-only session sees no Egypt snapshot, and the latest view obeys the same scope', async () => {
      const gaza = db.asRole('app_api', [gz], gazaUser);
      expect((await sql`select 1 from report_snapshots`.execute(gaza)).rows).toHaveLength(0);
      expect((await sql`select 1 from report_snapshots_latest`.execute(gaza)).rows).toHaveLength(0);
      const egypt = db.asRole('app_api', [eg], gazaUser);
      expect((await sql`select 1 from report_snapshots_latest`.execute(egypt)).rows).toHaveLength(4);
      await expect(sql`delete from report_snapshots`.execute(egypt)).rejects.toThrow(/permission denied/);
      await expect(sql`insert into report_snapshots (country_id, period_kind, period_from, period_to, calc_version, figures, as_of) values (${eg}::uuid, 'month', now(), now(), 1, '{}', now())`.execute(egypt)).rejects.toThrow(/permission denied/);
    });

    it('report_figures_api needs dashboard in every country asked for, and the country in the session', async () => {
      const gaza = db.asRole('app_api', [gz], gazaUser);
      await expect(sql`select * from app.report_figures_api(${[eg]}::uuid[], '2026-11-01', '2026-11-19')`.execute(gaza)).rejects.toMatchObject({ code: '42501' });
      const ok = await sql<{ country_id: string; figures: unknown }>`select * from app.report_figures_api(${[gz]}::uuid[], '2026-11-01', '2026-11-19')`.execute(gaza);
      expect(ok.rows).toHaveLength(1);
      expect(SnapshotFiguresSchema.parse(ok.rows[0]!.figures).current.activeFamilies).toBe(2);
      // the permission holds in Gaza, but the session does not carry Egypt
      await expect(sql`select * from app.report_figures_api(${[gz, eg]}::uuid[], '2026-11-01', '2026-11-19')`.execute(db.asRole('app_api', [gz, eg], gazaUser))).rejects.toMatchObject({ code: '42501' });
      // no user at all
      await expect(sql`select * from app.report_figures_api(${[gz]}::uuid[], '2026-11-01', '2026-11-19')`.execute(db.asRole('app_api', [gz]))).rejects.toMatchObject({ code: '42501' });
    });

    it('app_api cannot run the internal figures or the refresh; app_worker cannot run the api entry', async () => {
      const api = db.asRole('app_api', [eg], gazaUser);
      await expect(sql`select app.report_figures_internal(${eg}::uuid, '2026-11-01', '2026-11-19')`.execute(api)).rejects.toThrow(/permission denied for function/);
      await expect(sql`select app.report_refresh(${eg}::uuid, '2026-11-19')`.execute(api)).rejects.toThrow(/permission denied for function/);
      await expect(sql`select app.report_figures_internal(${eg}::uuid, '2026-11-01', '2026-11-19')`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied for function/);
      await expect(sql`select * from app.report_figures_api(${[eg]}::uuid[], '2026-11-01', '2026-11-19')`.execute(db.asRole('app_worker'))).rejects.toThrow(/permission denied for function/);
      await expect(sql`select app.staff_has_permission(${gazaUser}::uuid, ${gz}::uuid, 'dashboard')`.execute(api)).rejects.toThrow(/permission denied for function/);
    });

    it('public has no execute right on any report function or on the permission helper', async () => {
      const rows = await a(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app' and (p.proname like 'report\\_%' or p.proname = 'staff_has_permission')
          and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) x where x.grantee = 0))`);
      expect(rows).toEqual([]);
      const defs = await a(`select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app' and (p.proname like 'report\\_%' or p.proname = 'staff_has_permission')`);
      expect(defs.length).toBeGreaterThanOrEqual(16);
      for (const d of defs) expect(d).toMatchObject({ prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'] });
    });
  });

  describe('exports', () => {
    const exp = async (over: Record<string, unknown> = {}, user = U) => {
      const v: Record<string, unknown> = {
        kind: 'dashboard', country_ids: [eg], required_any: ['export'], params: '{}', lang: 'en', display_time_zone: 'Africa/Cairo', file_name: 'x.pdf',
        report_data: JSON.stringify({ secret: 'value-never-audited' }), data_as_of: new Date().toISOString(), schema_version: 1, calc_version: 1, requested_by: user, ...over,
      };
      const cols = Object.keys(v);
      return (await a(`insert into report_exports (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(v)))[0]!.id as string;
    };
    const w = () => db.asRole('app_worker');
    const claim = async (id: string, conn = w()) => (await sql<Row>`select * from app.report_export_claim(${id}::uuid)`.execute(conn)).rows;
    const row = async (id: string) => (await a(`select status, attempt_count, heartbeat_at, error, s3_key from report_exports where id = $1`, [id]))[0]!;

    it('rows of another user are invisible and cannot be changed; the worker has no table access', async () => {
      const mine = await exp({}, U);
      const theirs = await exp({}, U2);
      const api = db.asRole('app_api', [eg], U);
      const seen = (await sql<{ id: string }>`select id from report_exports`.execute(api)).rows.map((r) => r.id);
      expect(seen).toContain(mine);
      expect(seen).not.toContain(theirs);
      await expect(sql`update report_exports set file_name = 'y'`.execute(api)).rejects.toThrow(/permission denied/);
      await expect(sql`delete from report_exports`.execute(api)).rejects.toThrow(/permission denied/);
      await expect(sql`select 1 from report_exports`.execute(w())).rejects.toThrow(/permission denied/);
      // an insert for another user is refused by RLS; for the session user it works and defaults requested_by
      await expect(sql`insert into report_exports (kind, country_ids, required_any, params, lang, display_time_zone, file_name, data_as_of, schema_version, requested_by)
        values ('dashboard', ${[eg]}::uuid[], '{export}', '{}', 'en', 'UTC', 'z.pdf', now(), 1, ${U2}::uuid)`.execute(api)).rejects.toThrow(/row-level security/);
      for (const cols of [`status, attempt_count`, `s3_key, size_bytes`, `error, finished_at`, `heartbeat_at, attempt_count`, `job_id, attempt_count`]) {
        const vals = { 'status, attempt_count': `'done', 0`, 's3_key, size_bytes': `'k', 1`, 'error, finished_at': `'e', now()`, 'heartbeat_at, attempt_count': `now(), 0`, 'job_id, attempt_count': `gen_random_uuid(), 0` }[cols];
        await expect(sql.raw(`insert into report_exports (kind, country_ids, required_any, params, lang, display_time_zone, file_name, data_as_of, schema_version, ${cols})
          values ('dashboard', array['${eg}']::uuid[], '{export}', '{}', 'en', 'UTC', 'z.pdf', now(), 1, ${vals})`).execute(api)).rejects.toThrow(/row-level security/);
      }
      const ins = await sql<{ requested_by: string }>`insert into report_exports (kind, country_ids, required_any, params, lang, display_time_zone, file_name, data_as_of, schema_version)
        values ('dashboard', ${[eg]}::uuid[], '{export}', '{}', 'en', 'UTC', 'z.pdf', now(), 1) returning requested_by`.execute(api);
      expect(ins.rows[0]!.requested_by).toBe(U);
    });

    it('set_job lets the requester set the job id on their own queued row, and the worker on any', async () => {
      const mine = await exp({}, U);
      const theirs = await exp({}, U2);
      const job = '11111111-1111-1111-1111-111111111111';
      const api = db.asRole('app_api', [eg], U);
      expect((await sql<{ r: boolean }>`select app.report_export_set_job(${mine}::uuid, ${job}::uuid) as r`.execute(api)).rows[0]!.r).toBe(true);
      expect((await sql<{ r: boolean }>`select app.report_export_set_job(${theirs}::uuid, ${job}::uuid) as r`.execute(api)).rows[0]!.r).toBe(false);
      expect((await sql<{ r: boolean }>`select app.report_export_set_job(${mine}::uuid, ${job}::uuid) as r`.execute(db.asRole('app_api', [eg]))).rows[0]!.r).toBe(false); // no session user
      await expect(sql`select app.report_export_set_job_worker(${theirs}::uuid, ${job}::uuid)`.execute(api)).rejects.toThrow(/permission denied for function/);
      await expect(sql`select app.report_export_set_job(${theirs}::uuid, ${job}::uuid)`.execute(w())).rejects.toThrow(/permission denied for function/);
      expect((await sql<{ r: boolean }>`select app.report_export_set_job_worker(${theirs}::uuid, ${job}::uuid) as r`.execute(w())).rows[0]!.r).toBe(true);
      expect((await a(`select job_id from report_exports where id = $1`, [theirs]))[0]!.job_id).toBe(job);
      expect((await a(`select job_id from report_exports where id = $1`, [mine]))[0]!.job_id).toBe(job);
    });

    it('two concurrent claims on a queued row: exactly one gets the attempt', async () => {
      const id = await exp();
      const [x, y] = await Promise.all([claim(id, db.asRole('app_worker')), claim(id, db.asRole('app_worker'))]);
      expect(x.length + y.length).toBe(1);
      const got = (x.length ? x : y)[0]!;
      expect(got).toMatchObject({ attempt: 1, kind: 'dashboard', lang: 'en', report_data: { secret: 'value-never-audited' } });
      expect(await row(id)).toMatchObject({ status: 'running', attempt_count: 1 });
    });

    it('a fresh heartbeat blocks a claim; a heartbeat older than 90 s allows attempt 2', async () => {
      const id = await exp();
      await claim(id);
      expect(await claim(id)).toEqual([]);
      await a(`update report_exports set heartbeat_at = now() - interval '91 seconds' where id = $1`, [id]);
      const again = await claim(id);
      expect(again).toHaveLength(1);
      expect(again[0]!.attempt).toBe(2);
    });

    it('heartbeat answers for the current attempt only', async () => {
      const id = await exp();
      await claim(id);
      const hb = async (n: number) => (await sql<{ r: boolean }>`select app.report_export_heartbeat(${id}::uuid, ${n}::int) as r`.execute(w())).rows[0]!.r;
      expect(await hb(1)).toBe(true);
      expect(await hb(2)).toBe(false);
    });

    it('release with the current attempt requeues and the next claim is attempt 2; a stale attempt changes nothing', async () => {
      const id = await exp();
      await claim(id);
      const rel = async (n: number) => (await sql<{ r: boolean }>`select app.report_export_release(${id}::uuid, ${n}::int) as r`.execute(w())).rows[0]!.r;
      expect(await rel(7)).toBe(false);
      expect(await row(id)).toMatchObject({ status: 'running', attempt_count: 1 });
      expect(await rel(1)).toBe(true);
      expect(await row(id)).toMatchObject({ status: 'queued', heartbeat_at: null });
      const next = await claim(id);
      expect(next[0]!.attempt).toBe(2);
    });

    it('finish applies to the current attempt only and the moves are one way', async () => {
      const id = await exp();
      await claim(id);
      await a(`update report_exports set heartbeat_at = now() - interval '91 seconds' where id = $1`, [id]);
      await claim(id); // attempt 2
      const fin = async (n: number, status: string, key: string | null, err: string | null = null) =>
        (await sql<{ r: boolean }>`select app.report_export_finish(${id}::uuid, ${n}::int, ${status}, ${key}, ${key ? 1234 : null}::int, ${err}, null) as r`.execute(w())).rows[0]!.r;
      expect(await fin(1, 'done', 'exports/x-1.pdf')).toBe(false);
      expect(await row(id)).toMatchObject({ status: 'running', s3_key: null });
      expect(await fin(2, 'done', 'exports/x-2.pdf')).toBe(true);
      const done = (await a(`select status, s3_key, size_bytes, finished_at, expires_at from report_exports where id = $1`, [id]))[0]!;
      expect(done).toMatchObject({ status: 'done', s3_key: 'exports/x-2.pdf', size_bytes: 1234 });
      expect(Math.round((done.expires_at - done.finished_at) / 86_400_000)).toBe(7);
      // done is final: no claim, no release, no finish, and a direct move back is refused
      expect(await claim(id)).toEqual([]);
      expect(await fin(2, 'failed', null, 'pdf_failed')).toBe(false);
      await expect(a(`update report_exports set status = 'running' where id = $1`, [id])).rejects.toThrow(/status/);
      await expect(a(`update report_exports set status = 'queued' where id = $1`, [id])).rejects.toThrow(/status/);
    });

    it('failed is final too, and a queued row can be failed by the sweeper with the current attempt count', async () => {
      const id = await exp();
      const fin = async (n: number) => (await sql<{ r: boolean }>`select app.report_export_finish(${id}::uuid, ${n}::int, 'failed', null, null, 'pdf_failed', null) as r`.execute(w())).rows[0]!.r;
      expect(await fin(0)).toBe(true);
      expect(await row(id)).toMatchObject({ status: 'failed', error: 'pdf_failed' });
      await expect(a(`update report_exports set status = 'queued' where id = $1`, [id])).rejects.toThrow(/status/);
    });

    it('guard: a locked country names itself; a requester who lost export gets permission_revoked', async () => {
      const mgr = '00000000-0000-0000-0000-0000000000b1';
      await a(`insert into users (id, email, name_en) values ($1, 'mgr@x.org', 'M')`, [mgr]);
      await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'country_manager')`, [mgr, eg]);
      const id = await exp({ requested_by: mgr });
      const guard = async () => (await sql<Row>`select * from app.report_export_guard(${id}::uuid)`.execute(w())).rows[0]!;
      expect(await guard()).toMatchObject({ ok: true, error: null });
      await a(`update countries set locked_at = now() where id = $1`, [eg]);
      expect(await guard()).toMatchObject({ ok: false, error: 'country_locked', params: { countryName: 'Egypt' } });
      await a(`update countries set locked_at = null where id = $1`, [eg]);
      await a(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'export','revoke')`, [mgr, eg]);
      expect(await guard()).toMatchObject({ ok: false, error: 'permission_revoked' });
      // the other kind: any of the listed permissions is enough
      const id2 = await exp({ requested_by: mgr, kind: 'statement', required_any: ['export', 'records'] });
      expect((await sql<Row>`select * from app.report_export_guard(${id2}::uuid)`.execute(w())).rows[0]).toMatchObject({ ok: true });
      // a country the requester has no role in
      const id3 = await exp({ requested_by: mgr, country_ids: [eg, gz], required_any: ['records'] });
      expect((await sql<Row>`select * from app.report_export_guard(${id3}::uuid)`.execute(w())).rows[0]).toMatchObject({ ok: false, error: 'permission_revoked' });
    });

    it('sweep list: stuck rows only, judged by last activity', async () => {
      const stale = await exp(); await claim(stale);
      await a(`update report_exports set heartbeat_at = now() - interval '4 minutes' where id = $1`, [stale]);
      const stale3 = await exp(); await claim(stale3);
      await a(`update report_exports set heartbeat_at = now() - interval '4 minutes', attempt_count = 3 where id = $1`, [stale3]);
      const fresh = await exp(); await claim(fresh);
      const old = await exp({ job_id: '22222222-2222-2222-2222-222222222222' });
      await a(`update report_exports set created_at = now() - interval '61 minutes' where id = $1`, [old]);
      const noJob = await exp();
      await a(`update report_exports set created_at = now() - interval '3 minutes' where id = $1`, [noJob]);
      const quiet = await exp({ job_id: '33333333-3333-3333-3333-333333333333' });
      await a(`update report_exports set created_at = now() - interval '11 minutes' where id = $1`, [quiet]);
      const young = await exp();
      const list = (await sql<Row>`select * from app.report_export_sweep_list()`.execute(w())).rows;
      const act = (id: string) => list.find((r) => r.id === id)?.action;
      expect(act(stale)).toBe('requeue');
      expect(act(stale3)).toBe('fail');
      expect(act(old)).toBe('fail');
      expect(act(noJob)).toBe('resend');
      expect(act(quiet)).toBe('check_job');
      expect(act(fresh)).toBeUndefined();
      expect(act(young)).toBeUndefined();
    });

    it('prune empties report_data past its retention and leaves the rest', async () => {
      const done = await exp(); await claim(done);
      await sql`select app.report_export_finish(${done}::uuid, 1, 'done', 'k', 1, null, null)`.execute(w());
      const fresh = await exp({ report_data: JSON.stringify({ keep: 1 }) });
      await a(`update report_exports set expires_at = now() - interval '1 minute' where id = $1`, [done]);
      const never = await exp({ report_data: JSON.stringify({ old: 1 }) });
      await a(`update report_exports set created_at = now() - interval '8 days' where id = $1`, [never]);
      const r = (await sql<{ exports_purged: number }>`select * from app.report_prune()`.execute(w())).rows[0]!;
      expect(r.exports_purged).toBeGreaterThanOrEqual(2);
      const rows = await a(`select id, report_data from report_exports where id = any($1)`, [[done, fresh, never]]);
      const by = Object.fromEntries(rows.map((x) => [x.id, x.report_data]));
      expect(by[done]).toBeNull();
      expect(by[never]).toBeNull();
      expect(by[fresh]).toEqual({ keep: 1 });
    });

    it('audit: an update of report_data names the column and never holds its value', async () => {
      const id = await exp({ report_data: null });
      await a(`update report_exports set report_data = '{"name":"Layla Hassan"}' where id = $1`, [id]);
      const rows = await a(`select action, before, after, changed_fields from audit_log where table_name = 'report_exports' and row_id = $1 order by id`, [id]);
      expect(rows.map((r) => r.action)).toEqual(['INSERT', 'UPDATE']);
      expect(rows[1]!.changed_fields).toContain('report_data');
      for (const r of rows) {
        expect(JSON.stringify(r)).not.toMatch(/Layla|value-never-audited/);
        expect(r.after).not.toHaveProperty('report_data');
      }
    });
  });

  it('indexes assistance_events by country and date, and the figures use it', async () => {
    const idx = await a(`select indexdef from pg_indexes where tablename = 'assistance_events'`);
    expect(idx.some((i) => /\(country_id, event_date/.test(i.indexdef))).toBe(true);
    expect(idx.some((i) => /reverses_event_id/.test(i.indexdef))).toBe(true);
  });

  it('adds export_threshold to the notification kinds', async () => {
    await a(`insert into staff_notifications (user_id, country_id, kind) values ($1,$2,'export_threshold')`, [U, eg]);
    await expect(a(`insert into staff_notifications (user_id, country_id, kind) values ($1,$2,'nope')`, [U, eg])).rejects.toThrow(/check/);
    await a(`insert into staff_notifications (user_id, country_id, kind) values ($1,$2,'override_added')`, [U, eg]);
  });
});
