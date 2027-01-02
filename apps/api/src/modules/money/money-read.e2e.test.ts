import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { MoneyReadService } from './money-read.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BOM = '\uFEFF';
const cursorOf = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('money read APIs', () => {
  let h: H;
  let gz: string;
  let wb: string;
  let caseWorker: Session;
  let caseWorkerId: string;
  let cm: Session;
  let fin1: Session;
  let fin2: Session;
  let program: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T, key: string = randomUUID()) => r.set('Idempotency-Key', key);
  const log = (s: Session, body: object) => idem(inGz(h.post('/api/assistance-events', s, body)));
  const get = (s: Session, path: string) => inGz(h.get(path, s));
  const requestReversal = (s: Session, target: 'event' | 'journal', targetId: string) =>
    idem(inGz(h.post('/api/reversals', s, { target, targetId, reason: 'entered by mistake' })));
  const decide = (s: Session, id: string) => idem(inGz(h.post(`/api/reversals/${id}/decision`, s, { decision: 'approve' })));
  const receipt = (personId: string, amount: string, currency = 'USD', note?: string) =>
    idem(inGz(h.post('/api/ledger/receipts', fin1, {
      personId, money: { amount, currency }, donorRef: 'D-2214', receivedOn: '2026-11-01', scope: 'orphan', ...(note ? { note } : {}),
    })));
  const confirmRate = async (currency: string, rateDate: string, usdPerUnit: string) => {
    await inGz(h.post('/api/rates', fin1, { rateDate, currency, usdPerUnit, source: 'manual' })).expect(201);
    await inGz(h.post('/api/rates/confirm-day', fin1, { date: rateDate })).expect(201);
  };

  const asUser = async (user: string, text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query(`select set_config('app.user_id', $1, false)`, [user]);
      return (await c.query<Row>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  async function household(country = gz): Promise<{ id: string; ref: string }> {
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id, ref_code`, [country]);
    return { id: hh!.id, ref: hh!.ref_code };
  }
  async function person(hh: string, nameAr: string | null = 'س', nameEn: string | null = `P-${randomUUID().slice(0, 6)}`, country = gz): Promise<string> {
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_ar, name_en, dob, gender, id_last4, details)
       values ($1,$2,'head',$3,$4,'1985-01-01','female','98#76','{"medical":{"conditions":["asthma"]}}') returning id`,
      [country, hh, nameAr, nameEn]);
    return p!.id;
  }
  async function wakalah(personId: string, o: { from?: string; until?: string | null; scopes?: string[] } = {}): Promise<string> {
    const [w] = await h.admin<{ id: string }>(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, valid_until)
       values ($1,$2,$2,$3,'v1','signature',gen_random_uuid(),$4,$5) returning id`,
      [gz, personId, o.scopes ?? ['orphan'], o.from ?? '2020-01-01', o.until ?? null]);
    return w!.id;
  }
  const pool = (personId: string, o: object = {}) => ({
    personId, collectedByPersonId: personId, programId: program, type: 'food_parcel', method: 'cash',
    money: { amount: '150.00', currency: 'USD' }, fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-20', ...o,
  });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    wb = h.country('WB');
    const cw = await h.newUser([[gz, 'case_worker']]);
    caseWorkerId = cw.id;
    caseWorker = await h.login(cw);
    cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    fin1 = await h.login(await h.newUser([[gz, 'finance']]));
    fin2 = await h.login(await h.newUser([[gz, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ('RD1','مساعدة','Relief',true) returning id`);
    program = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2), ($1,$3)`, [program, gz, wb]);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
  });

  describe('GET /api/persons/:id/money', () => {
    it('adds stored USD of recorded events and their reversals (a reversed pair nets to zero); pending_rate counts apart', async () => {
      const hh = await household();
      const p = await person(hh.id);
      await log(caseWorker, pool(p)).expect(201);
      const rent = await log(caseWorker, pool(p, { type: 'rent', money: { amount: '200.00', currency: 'USD' } })).expect(201);
      const req = await requestReversal(caseWorker, 'event', rent.body.id).expect(201);
      await decide(cm, req.body.id).expect(201);

      const first = await get(caseWorker, `/api/persons/${p}/money`).expect(200);
      expect(first.body).toEqual({
        totals: { usd: '150.00', byCurrency: [{ currency: 'USD', amount: '150.00' }], events: 1, lastEventDate: '2026-11-20', pendingRateCount: 0 },
        householdId: hh.id, enrolledProgramIds: [], held: [], heldUsdApprox: '0.00', year: expect.any(Number), byProgram: expect.any(Array), recent: expect.any(Array),
      });

      // no EGP rate is ever confirmed in this file: the event is pending_rate
      const egp = await log(caseWorker, pool(p, { type: 'medical', money: { amount: '500.00', currency: 'EGP' }, eventDate: '2026-11-25' })).expect(201);
      expect(egp.body.flags).toEqual(['pending_rate']);
      const second = await get(caseWorker, `/api/persons/${p}/money`).expect(200);
      expect(second.body.totals).toEqual({
        usd: '150.00', byCurrency: [{ currency: 'EGP', amount: '500.00' }, { currency: 'USD', amount: '150.00' }],
        events: 2, lastEventDate: '2026-11-25', pendingRateCount: 1,
      });
    });

    it('lists the last 4 events of the person (reversal rows left out) and this year per program in stored USD', async () => {
      const hh = await household();
      const mother = await person(hh.id, 'أم', 'Mother');
      const p = await person(hh.id, 'ابنة', 'Daughter');
      const [b] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ('RD2','شتاء','Winter',true) returning id`);
      await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [b!.id, gz]);
      // UTC today is never after today in Gaza (UTC+2/+3), so the date is never in the future.
      const today = new Date().toISOString().slice(0, 10);
      const year = Number(today.slice(0, 4));
      const food = await log(caseWorker, pool(p, { eventDate: today, collectedByPersonId: mother })).expect(201);
      const rent = await log(caseWorker, pool(p, { type: 'rent', money: { amount: '200.00', currency: 'USD' }, eventDate: today })).expect(201);
      const req = await requestReversal(caseWorker, 'event', rent.body.id).expect(201);
      await decide(cm, req.body.id).expect(201);
      const egp = await log(caseWorker, pool(p, { type: 'medical', money: { amount: '500.00', currency: 'EGP' }, eventDate: today })).expect(201);
      const winter = await log(caseWorker, pool(p, { programId: b!.id, money: { amount: '50.00', currency: 'USD' }, eventDate: today })).expect(201);
      const old = await log(caseWorker, pool(p, { programId: b!.id, type: 'education', money: { amount: '999.00', currency: 'USD' }, eventDate: `${year - 1}-06-01` })).expect(201);

      const res = await get(caseWorker, `/api/persons/${p}/money`).expect(200);
      expect(res.body.year).toBe(year);
      expect(res.body.byProgram).toEqual([
        { program: { id: program, nameAr: 'مساعدة', nameEn: 'Relief' }, usd: '150.00', events: 2, pendingRateCount: 1 },
        { program: { id: b!.id, nameAr: 'شتاء', nameEn: 'Winter' }, usd: '50.00', events: 1, pendingRateCount: 0 },
      ]);
      expect(res.body.totals.usd).toBe('1199.00'); // all time, as before
      const recent = res.body.recent as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(recent.map((e) => e.id)).toEqual([winter.body.id, egp.body.id, rent.body.id, food.body.id]);
      expect(recent.map((e) => e.id)).not.toContain(old.body.id);
      expect(recent[2]!.status).toBe('reversed');
      expect(recent[1]).toMatchObject({ usdAmount: null, flags: ['pending_rate'], amount: '500.00', currency: 'EGP' });
      expect(recent[3]).toMatchObject({
        program: { id: program, nameAr: 'مساعدة', nameEn: 'Relief' },
        person: { id: p, nameAr: 'ابنة', nameEn: 'Daughter' },
        collectedBy: { id: mother, nameAr: 'أم', nameEn: 'Mother' },
        loggedBy: { id: caseWorkerId }, hasJournal: false, type: 'food_parcel', usdAmount: '150.00',
      });

      const empty = await get(caseWorker, `/api/persons/${mother}/money`).expect(200);
      expect(empty.body).toMatchObject({ year, byProgram: [], recent: [] });
    });

    it('names the household and the monthly programs the person can receive under (active enrollments of the household or of them)', async () => {
      const hh = await household();
      const head = await person(hh.id, 'أم', 'Mother');
      const kid = await person(hh.id, 'ابن', 'Son');
      const mk = async (code: string) => (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ($1,$1,$1) returning id`, [code]))[0]!.id;
      const [whole, mine, other, ended, waiting] = [await mk('EN1'), await mk('EN2'), await mk('EN3'), await mk('EN4'), await mk('EN5')];
      const enroll = (personId: string | null, programId: string, status = 'active') =>
        h.admin(`insert into enrollments (country_id, household_id, person_id, program_id, status) values ($1,$2,$3,$4,$5)`, [gz, hh.id, personId, programId, status]);
      await enroll(null, whole);
      await enroll(kid, mine);
      await enroll(head, other);
      await enroll(null, ended, 'ended');
      await enroll(null, waiting, 'waiting_list');
      const res = await get(caseWorker, `/api/persons/${kid}/money`).expect(200);
      expect(res.body.householdId).toBe(hh.id);
      expect([...res.body.enrolledProgramIds].sort()).toEqual([whole, mine].sort());
    });


    it('shows held balances and their USD value at the latest confirmed rates; null while a currency has no rate', async () => {
      const p = await person((await household()).id);
      await wakalah(p);
      await receipt(p, '324.00').expect(201);
      await receipt(p, '100.000', 'JOD').expect(201);
      const before = await get(caseWorker, `/api/persons/${p}/money`).expect(200);
      expect(before.body.held).toEqual([
        { currency: 'JOD', held: '100.000', payoutDue: '0.000', closed: false },
        { currency: 'USD', held: '324.00', payoutDue: '0.00', closed: false },
      ]);
      expect(before.body.heldUsdApprox).toBeNull();
      await confirmRate('JOD', '2026-11-30', '1.41');
      const after = await get(caseWorker, `/api/persons/${p}/money`).expect(200);
      expect(after.body.heldUsdApprox).toBe('465.00');
    });

    it('needs records (Finance is 403); a person of another country or none is 404 person_not_found', async () => {
      const p = await person((await household()).id);
      await get(fin1, `/api/persons/${p}/money`).expect(403);
      const other = await person((await household(wb)).id, 'س', 'X', wb);
      const res = await get(caseWorker, `/api/persons/${other}/money`).expect(404);
      expect(res.body).toMatchObject({ error: 'person_not_found', personId: other, message: expect.stringMatching(/selected country/) });
      await get(caseWorker, `/api/persons/${randomUUID()}/money`).expect(404);
    });
  });

  describe('GET /api/households/:id/assistance', () => {
    it('walks the household history newest first in pages of 50, reversal rows included, with names and the logger', async () => {
      const hh = await household();
      const mother = await person(hh.id, 'أم', 'Mother');
      const son = await person(hh.id, 'ابن', 'Son');
      const ids: string[] = [];
      for (let i = 0; i < 74; i++) {
        const day = String(1 + (i % 28)).padStart(2, '0');
        const [e] = await asUser(caseWorkerId,
          `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency,
             fund, funding_source, event_date, usd_per_unit, usd_amount_minor)
           values ($1,$2,$3,$4,$5,'food_parcel','cash',1000,'USD','sadaqah','pool',$6,1,1000) returning id`,
          [gz, hh.id, i % 2 ? son : mother, mother, program, `2026-10-${day}`]);
        ids.push(e!.id);
      }
      // one more through the API, then reversed: its reversal row is listed too
      const ev = await log(caseWorker, pool(son, { type: 'winter_kit', collectedByPersonId: mother, eventDate: '2026-11-01' })).expect(201);
      const req = await requestReversal(caseWorker, 'event', ev.body.id).expect(201);
      await decide(cm, req.body.id).expect(201);
      const expected = (await h.admin<{ id: string }>(
        `select id from assistance_events where household_id = $1 order by event_date desc, id desc`, [hh.id])).map((r) => r.id);
      expect(expected).toHaveLength(76);

      const page1 = await get(caseWorker, `/api/households/${hh.id}/assistance`).expect(200);
      expect(page1.body.items).toHaveLength(50);
      expect(page1.body.nextCursor).toEqual(expect.any(String));
      const page2 = await get(caseWorker, `/api/households/${hh.id}/assistance?cursor=${page1.body.nextCursor}`).expect(200);
      expect(page2.body.items).toHaveLength(26);
      expect(page2.body.nextCursor).toBeNull();
      expect([...page1.body.items, ...page2.body.items].map((r: { id: string }) => r.id)).toEqual(expected);

      // the pair shares a date, so their order is by id
      const items = page1.body.items as Row[];
      const orig = items.find((r) => r.id === ev.body.id);
      const rev = items.find((r) => r.reversesEventId === ev.body.id);
      expect(items.slice(0, 2)).toEqual(expect.arrayContaining([orig, rev]));
      expect(orig).toMatchObject({
        id: ev.body.id, status: 'reversed', amount: '150.00', usdAmount: '150.00', method: 'cash', reversesEventId: null, hasJournal: false,
        program: { id: program, nameAr: 'مساعدة', nameEn: 'Relief' },
        person: { id: son, nameAr: 'ابن', nameEn: 'Son' },
        collectedBy: { id: mother, nameAr: 'أم', nameEn: 'Mother' },
        loggedBy: { id: caseWorkerId, nameEn: expect.stringMatching(/^User /) },
      });
      expect(rev).toMatchObject({ status: 'recorded', amount: '-150.00', usdAmount: '-150.00', reversesEventId: ev.body.id });
    });

    it('a tampered cursor is a coded 422, never a 500; an unknown household is 404 household_not_found', async () => {
      const hh = await household();
      for (const c of ['not-base64!', cursorOf({ v: ['not-a-date'], id: randomUUID() }), cursorOf({ v: ['2026-02-31'], id: randomUUID() }),
        cursorOf({ v: [null], id: randomUUID() }), cursorOf({ v: ['2026-01-01'], id: 'x' })]) {
        const res = await get(caseWorker, `/api/households/${hh.id}/assistance?cursor=${encodeURIComponent(c)}`).expect(422);
        expect(res.body).toMatchObject({ error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'] }], message: expect.any(String) });
      }
      const res = await get(caseWorker, `/api/households/${randomUUID()}/assistance`).expect(404);
      expect(res.body).toMatchObject({ error: 'household_not_found', message: expect.any(String) });
      await get(fin1, `/api/households/${hh.id}/assistance`).expect(403);
    });
  });

  describe('GET /api/ledger/holders', () => {
    it('finds فاطمة by فاطمه, with wakalah scopes, status, valid until and held balances; never id numbers or medical fields', async () => {
      const hh = await household();
      const fatima = await person(hh.id, 'فاطمة الزهراء', 'Fatima Zahra');
      await wakalah(fatima, { scopes: ['orphan', 'school'], until: '2030-06-30' });
      await wakalah(fatima, { scopes: ['rent'], from: '2020-01-01', until: '2021-01-01' });
      await receipt(fatima, '50.00').expect(201);
      const res = await get(fin1, `/api/ledger/holders?q=${encodeURIComponent('فاطمه')}`).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).toMatchObject({
        personId: fatima, nameAr: 'فاطمة الزهراء', nameEn: 'Fatima Zahra', householdId: hh.id, householdRefCode: hh.ref,
        status: 'active', scopes: ['orphan', 'school'], validUntil: '2030-06-30',
        held: [{ currency: 'USD', held: '50.00', payoutDue: '0.00', closed: false }],
      });
      expect(res.body.items[0].wakalahs).toHaveLength(2);
      expect(res.body.items[0].wakalahs.every((w: Row) => w.revokedAt === null)).toBe(true);
      expect(res.body.items[0].wakalahs.map((w: Row) => w.status).sort()).toEqual(['active', 'expired']);

      const all = await get(fin1, '/api/ledger/holders?limit=200').expect(200);
      const text = JSON.stringify(all.body);
      for (const key of ['idLast4', 'id_last4', 'idNumber', 'id_number', 'idHmac', 'medical', 'details', 'dob']) expect(text).not.toContain(`"${key}"`);
      // the '#' in the made-up ID ending keeps it out of random ids, which can hold any four digits
      expect(text).not.toContain('98#76');
      expect(text).not.toContain('asthma');
    });

    it('personId returns only that person (the ledger page of one person), or nothing for a person with no wakalah or account', async () => {
      const hh = await household();
      const fatima = await person(hh.id, 'فاطمة', 'Fatima One');
      const none = await person(hh.id, 'لا أحد', 'Nobody Two');
      await wakalah(fatima, { scopes: ['orphan'] });
      const res = await get(fin1, `/api/ledger/holders?personId=${fatima}`).expect(200);
      expect(res.body.items.map((i: Row) => i.personId)).toEqual([fatima]);
      expect(res.body.items[0].wakalahs).toHaveLength(1);
      expect((await get(fin1, `/api/ledger/holders?personId=${none}`).expect(200)).body.items).toEqual([]);
      await get(fin1, '/api/ledger/holders?personId=not-a-uuid').expect(422);
    });

    it('a revoked wakalah row carries when it was revoked, others carry null', async () => {
      const hh = await household();
      const p = await person(hh.id, 'ليلى بركات', 'Layla Barakat');
      const w = await wakalah(p, { scopes: ['orphan'] });
      await h.admin("update wakalah_authorizations set revoked_at = '2026-03-02T10:00:00Z', revoked_by = gen_random_uuid(), revoke_reason = 'left' where id = $1", [w]);
      const res = await get(fin1, `/api/ledger/holders?personId=${p}`).expect(200);
      expect(res.body.items[0]).toMatchObject({ status: 'revoked', wakalahs: [{ id: w, status: 'revoked', revokedAt: '2026-03-02T10:00:00.000Z' }] });
    });

    it('lists only persons with a wakalah or ledger account, in name order, keyset paged; needs a ledger permission', async () => {
      const hh = await household();
      const none = await person(hh.id, 'لا شيء', 'Nobody');
      const all: string[] = [];
      let cursor: string | null = null;
      do {
        const res: { body: Row } = await get(fin1, `/api/ledger/holders?limit=2${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
        all.push(...res.body.items.map((i: Row) => i.personId));
        cursor = res.body.nextCursor;
      } while (cursor);
      expect(all).not.toContain(none);
      expect(new Set(all).size).toBe(all.length);
      const expected = (await h.admin<{ id: string }>(`
        select p.id from persons p where p.country_id = $1
          and (exists (select 1 from wakalah_authorizations w where w.person_id = p.id) or exists (select 1 from ledger_accounts a where a.person_id = p.id))
        order by coalesce(p.name_ar, p.name_en) collate "ar-x-icu", p.id`, [gz])).map((r) => r.id);
      expect(all).toEqual(expected);
      await get(caseWorker, '/api/ledger/holders').expect(403);
    });
  });

  describe('GET /api/ledger/persons/:id/journal and statement.csv', () => {
    let p: string;
    beforeAll(async () => {
      p = await person((await household()).id, 'سارة', 'Sara');
      await wakalah(p);
      await receipt(p, '324.00', 'USD', 'first gift').expect(201);
      const second = await receipt(p, '26.00').expect(201);
      await idem(inGz(h.post('/api/ledger/opening-balances', fin1, { personId: p, money: { amount: '50.00', currency: 'USD' }, sourceRef: 'old sheet row 4', asOf: '2026-10-01' }))).expect(201);
      const req = await requestReversal(fin1, 'journal', second.body.id).expect(201);
      await decide(fin2, req.body.id).expect(201);
    });

    it('lists the person\'s entries oldest first with running balances and the memo parsed', async () => {
      const res = await get(fin1, `/api/ledger/persons/${p}/journal`).expect(200);
      const rows = res.body.items as Row[];
      expect(rows.map((r) => [r.kind, r.account, r.amount, r.heldBalance])).toEqual([
        ['receipt', 'held', '324.00', '324.00'],
        ['receipt', 'held', '26.00', '350.00'],
        ['opening_balance', 'held', '50.00', '400.00'],
        ['reversal', 'held', '-26.00', '374.00'],
      ]);
      expect(rows[0]).toMatchObject({ currency: 'USD', payoutDueBalance: '0.00', donorRef: 'D-2214', memo: { receivedOn: '2026-11-01', note: 'first gift' } });
      expect(rows[2]).toMatchObject({ sourceRef: 'old sheet row 4', memo: { asOf: '2026-10-01' } });
      expect(typeof rows[3]!.memo).toBe('object');

      // keyset pages of 3 then 1
      const a = await get(fin1, `/api/ledger/persons/${p}/journal?limit=3`).expect(200);
      const b = await get(fin1, `/api/ledger/persons/${p}/journal?limit=3&cursor=${a.body.nextCursor}`).expect(200);
      expect([...a.body.items, ...b.body.items].map((r: Row) => r.entryId)).toEqual(rows.map((r) => r.entryId));
      expect(b.body.nextCursor).toBeNull();
      const bad = await get(fin1, `/api/ledger/persons/${p}/journal?cursor=${cursorOf({ v: ['yesterday'], id: randomUUID() })}`).expect(422);
      expect(bad.body.issues[0].code).toBe('invalid_cursor');
      await get(caseWorker, `/api/ledger/persons/${p}/journal`).expect(403);
      expect((await get(fin1, `/api/ledger/persons/${randomUUID()}/journal`).expect(404)).body.error).toBe('person_not_found');
    });

    const raw = (s: Session, lang?: string) => {
      const r = get(s, `/api/ledger/persons/${p}/statement.csv`);
      if (lang) r.set('Accept-Language', lang);
      return r.buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    };

    it('each statement downloaded as CSV leaves one statement_exported entry, ids only; a refused one leaves none', async () => {
      const entries = () => h.admin<Row>(`select context from audit_log where kind = 'business' and action = 'statement_exported' order by id`);
      const before = (await entries()).length;
      await raw(fin1).expect(200);
      expect((await entries()).slice(before)).toEqual([{ context: { personId: p, countryId: gz } }]);
      await get(fin1, `/api/ledger/persons/${randomUUID()}/statement.csv`).expect(404);
      await get(caseWorker, `/api/ledger/persons/${p}/statement.csv`).expect(403);
      expect(await entries()).toHaveLength(before + 1);
    });

    it('the statement is UTF-8 CSV with a BOM, an attachment, English headers by default; its last held balance is the balance', async () => {
      const res = await raw(fin1).expect(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="statement-[A-Za-z0-9-]+\.csv"$/);
      const text = (res.body as Buffer).toString('utf8');
      expect(text.startsWith(BOM)).toBe(true);
      const lines = text.slice(1).trimEnd().split('\r\n');
      expect(lines[0]).toBe('Date,Entry,Account,Currency,Amount,Held balance,Payout due balance,Donor ref,Source ref,Note');
      expect(lines).toHaveLength(5);
      const last = lines[4]!.split(',');
      expect(last[5]).toBe('374.00');
      const money = await get(caseWorker, `/api/persons/${p}/money`).expect(200);
      expect(money.body.held[0].held).toBe(last[5]);
      expect(lines[1]).toContain('first gift');
    });

    it('Arabic headers when Accept-Language prefers ar', async () => {
      const res = await raw(fin1, 'ar,en;q=0.8').expect(200);
      const text = (res.body as Buffer).toString('utf8');
      expect(text.startsWith(BOM)).toBe(true);
      expect(text.slice(1).split('\r\n')[0]).toBe('التاريخ,القيد,الحساب,العملة,المبلغ,الرصيد المحتجز,الرصيد المستحق للصرف,مرجع المتبرع,المرجع,ملاحظة');
      await raw(caseWorker).expect(403);
    });
  });

  describe('GET /api/ledger/counters', () => {
    it('counts the country and serves a second call within 5 minutes from the cache (one SQL call)', async () => {
      const svc = h.app.get(MoneyReadService);
      let clock = Date.now() + 365 * 86400000; // past any entry cached by an earlier test
      svc.now = () => clock;
      const spy = vi.spyOn(svc as unknown as { loadCounters: () => Promise<unknown> }, 'loadCounters');
      try {
        const first = await get(fin1, '/api/ledger/counters').expect(200);
        expect(first.body).toMatchObject({
          activeWakalahs: expect.any(Number), expiringIn30Days: expect.any(Number), missingNeeded: expect.any(Number),
          held: expect.arrayContaining([{ currency: 'USD', amount: expect.stringMatching(/^\d+\.\d{2}$/) }]),
          heldUsdApprox: expect.stringMatching(/^\d+\.\d{2}$/), computedAt: expect.any(String),
        });
        expect(first.body.activeWakalahs).toBeGreaterThan(0);
        clock += 4 * 60000;
        const second = await get(fin2, '/api/ledger/counters').expect(200);
        expect(second.body).toEqual(first.body);
        expect(spy).toHaveBeenCalledTimes(1);
        clock += 60000 + 1;
        await get(fin1, '/api/ledger/counters').expect(200);
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
        svc.now = () => Date.now();
      }
      await get(caseWorker, '/api/ledger/counters').expect(403);
    });
  });
});
