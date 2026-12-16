import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { AssistanceService } from './assistance.service';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('logging assistance', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let wb: string;
  let caseWorker: Session;
  let finance: Session;
  let oneOff: string;
  let monthly: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T, key: string = randomUUID()) => r.set('Idempotency-Key', key);
  const log = (s: Session, body: object, key?: string) => idem(inGz(h.post('/api/assistance-events', s, body)), key);
  const check = (s: Session, q: Record<string, string>) => inGz(h.get(`/api/assistance-events/check?${new URLSearchParams(q).toString()}`, s));

  async function household(country = gz): Promise<{ hh: string; head: string }> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [country]);
    const head = await member(hh!.id, 'head', country);
    return { hh: hh!.id, head };
  }
  async function member(hh: string, role: string, country = gz): Promise<string> {
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$4,'2015-01-01','female') returning id`,
      [country, hh, role, `P-${randomUUID().slice(0, 6)}`]);
    return p!.id;
  }
  /** validFrom/validTo are local dates in Asia/Gaza (00:00), or null for open. */
  async function determination(personId: string, status: string, validFrom = '2020-01-01', validTo: string | null = null): Promise<string> {
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,$3,'{x}','intake') returning id`,
      [gz, personId, status]);
    const [d] = await h.admin<{ id: string }>(
      `insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
       values ($1,$2,$3, ($4::date)::timestamp at time zone 'Asia/Gaza', ($5::date)::timestamp at time zone 'Asia/Gaza', $6) returning id`,
      [gz, personId, status, validFrom, validTo, a!.id]);
    return d!.id;
  }
  async function wakalah(personId: string, scopes: string[], signedBy = personId): Promise<string> {
    const [w] = await h.admin<{ id: string }>(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, other_project, wording_version, consent_method, staff_user_id, valid_from)
       values ($1,$2::uuid,$3::uuid,$2::uuid <> $3::uuid,$4::text[],$5,'v1','signature',gen_random_uuid(),'2020-01-01') returning id`,
      [gz, personId, signedBy, scopes, scopes.includes('other') ? 'project' : null]);
    return w!.id;
  }
  async function program(o: { oneOff: boolean; countries: string[] }): Promise<string> {
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,$1,$1,$2) returning id`, [`P-${randomUUID().slice(0, 8)}`, o.oneOff]);
    for (const c of o.countries) await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, c]);
    return p!.id;
  }
  const enroll = (hh: string, programId: string, personId: string | null = null, status = 'active') =>
    h.admin(`insert into enrollments (country_id, household_id, person_id, program_id, status) values ($1,$2,$3,$4,$5)`, [gz, hh, personId, programId, status]);
  const rate = (date: string, currency: string, usdPerUnit: string) =>
    h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ($1,$2,$3,'manual','confirmed')`, [date, currency, usdPerUnit]);
  const heldBalance = async (personId: string, currency: string) =>
    (await h.admin<{ b: string }>(`select balance_minor::text as b from ledger_accounts where person_id = $1 and kind = 'held' and currency = $2`, [personId, currency]))[0]?.b;
  const event = (personId: string, o: object = {}) => ({
    personId, collectedByPersonId: personId, programId: oneOff, type: 'food_parcel', method: 'cash',
    money: { amount: '50.00', currency: 'USD' }, fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-10', ...o,
  });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    wb = h.country('WB');
    caseWorker = await h.login(await h.newUser([[gz, 'case_worker']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    oneOff = await program({ oneOff: true, countries: [gz] });
    monthly = await program({ oneOff: false, countries: [gz] });
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('recent', () => {
    it('the newest events of the chosen countries with display names, USD and the logger; reversals and other countries left out', async () => {
      const { head } = await household();
      const [u] = await h.admin<{ id: string }>(`select id from users limit 1`);
      await h.admin(`update users set name_en = 'Logger Name', name_ar = null where id = $1`, [u!.id]);
      // an event takes its logger from the session's app.user_id
      const asUser = async (text: string, params: unknown[]) => {
        const c = new pg.Client({ connectionString: h.db.url });
        await c.connect();
        try {
          await c.query(`select set_config('app.user_id', $1, false)`, [u!.id]);
          return (await c.query<{ id: string }>(text, params)).rows;
        } finally {
          await c.end();
        }
      };
      const cols = `country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor, created_at, reverses_event_id`;
      const [a] = await asUser(
        `insert into assistance_events (${cols}) select $1, household_id, id, id, $2, 'food_parcel', 'cash', 5000, 'USD', 'sadaqah', 'pool', '2099-01-02', 1, 5000, '2099-01-02T10:00:00Z', null from persons where id = $3 returning id`,
        [gz, oneOff, head]);
      await asUser(
        `insert into assistance_events (${cols}) select $1, household_id, id, id, $2, 'food_parcel', 'cash', -5000, 'USD', 'sadaqah', 'pool', '2099-01-03', 1, -5000, '2099-01-03T10:00:00Z', $4 from persons where id = $3`,
        [gz, oneOff, head, a!.id]);
      const svc = h.app.get(AssistanceService, { strict: false });
      const ctx = { userId: u!.id, countryIds: [gz], requestId: randomUUID() };
      const rows = await svc.recent(ctx, [gz], 10);
      expect(rows[0]).toMatchObject({ date: '2099-01-02', countryCode: 'GZ', amount: { amount: '50.00', currency: 'USD' }, usd: '50.00', by: 'Logger Name' });
      expect(rows[0]!.name).toMatch(/^P-/);
      expect(rows.every((r) => Number(r.amount.amount) > 0)).toBe(true);
      expect(await svc.recent(ctx, [gz], 1)).toHaveLength(1);
      expect(await svc.recent({ ...ctx, countryIds: [eg] }, [gz], 10)).toEqual([]);
    });
  });

  describe('USD value', () => {
    it('a sadaqah one-off event saves with USD from the latest confirmed rate on or before the date', async () => {
      const { head } = await household();
      await rate('2026-11-08', 'ILS', '0.3');
      await rate('2026-11-10', 'ILS', '0.2702702703');
      await rate('2026-11-13', 'ILS', '0.5'); // after the event: not used
      const res = await log(caseWorker, event(head, { money: { amount: '555.00', currency: 'ILS' }, eventDate: '2026-11-12' })).expect(201);
      expect(res.body).toMatchObject({
        personId: head, collectedByPersonId: head, programId: oneOff, type: 'food_parcel', method: 'cash', amount: '555.00', currency: 'ILS',
        usdAmount: '150.00', fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-11-12', status: 'recorded', flags: [],
        reversesEventId: null, journalId: null, typeOther: null, item: null, quantity: null,
      });
      const [row] = await h.admin<{ usd_per_unit: string; rate_date: string; household_id: string }>(
        `select e.usd_per_unit::text, to_char(r.rate_date, 'YYYY-MM-DD') as rate_date, e.household_id from assistance_events e join rates r on r.id = e.rate_id where e.id = $1`, [res.body.id]);
      expect(row).toMatchObject({ usd_per_unit: '0.2702702703', rate_date: '2026-11-10' });
    });

    it('with no rate it saves with pending_rate and no USD value', async () => {
      const { head } = await household();
      const res = await log(caseWorker, event(head, { money: { amount: '10.500', currency: 'JOD' } })).expect(201);
      expect(res.body).toMatchObject({ amount: '10.500', currency: 'JOD', usdAmount: null, flags: ['pending_rate'] });
    });

    it('a USD event has the implicit rate 1', async () => {
      const { head } = await household();
      const res = await log(caseWorker, event(head, { money: { amount: '12.34', currency: 'USD' } })).expect(201);
      expect(res.body).toMatchObject({ usdAmount: '12.34', flags: [] });
      const [row] = await h.admin<{ rate_id: string | null; usd_per_unit: string }>(`select rate_id, usd_per_unit::text from assistance_events where id = $1`, [res.body.id]);
      expect(row).toEqual({ rate_id: null, usd_per_unit: '1.0000000000' });
    });

    it('a 4-day-old rate saves, and the check endpoint says stale; 3 days is not stale', async () => {
      const { head } = await household();
      await rate('2025-06-01', 'EGP', '0.02');
      const res = await log(caseWorker, event(head, { money: { amount: '100.00', currency: 'EGP' }, eventDate: '2025-06-05' })).expect(201);
      expect(res.body).toMatchObject({ usdAmount: '2.00', flags: [] });
      const q = { personId: head, programId: oneOff, type: 'medical', currency: 'EGP' };
      expect((await check(caseWorker, { ...q, eventDate: '2025-06-05' }).expect(200)).body.rate).toEqual({ usdPerUnit: '0.0200000000', stale: true });
      expect((await check(caseWorker, { ...q, eventDate: '2025-06-04' }).expect(200)).body.rate).toEqual({ usdPerUnit: '0.0200000000', stale: false });
      expect((await check(caseWorker, { ...q, eventDate: '2025-05-01' }).expect(200)).body.rate).toBeNull();
      expect((await check(caseWorker, { ...q, currency: 'USD', eventDate: '2025-06-05' }).expect(200)).body.rate).toEqual({ usdPerUnit: '1', stale: false });
    });
  });

  describe('zakat eligibility on the event date', () => {
    it('eligible until 1 Nov, not_eligible_nisab from 2 Nov: 31 Oct and 1 Nov save with the earlier determination, 2 and 3 Nov are refused', async () => {
      const { head } = await household();
      const eligible = await determination(head, 'eligible', '2026-01-01', '2026-11-02');
      await determination(head, 'not_eligible_nisab', '2026-11-02', null);
      const zakat = (eventDate: string, type: string) => event(head, { fund: 'zakat', eventDate, type });

      const ok = await log(caseWorker, zakat('2026-10-31', 'food_parcel')).expect(201);
      const [row] = await h.admin<{ eligibility_id: string }>(`select eligibility_id from assistance_events where id = $1`, [ok.body.id]);
      expect(row!.eligibility_id).toBe(eligible);
      await log(caseWorker, zakat('2026-11-01', 'medical')).expect(201);
      expect((await log(caseWorker, zakat('2026-11-02', 'rent')).expect(422)).body).toMatchObject({ error: 'not_eligible' });
      expect((await log(caseWorker, zakat('2026-11-03', 'rent')).expect(422)).body).toMatchObject({ error: 'not_eligible' });

      const q = { personId: head, programId: oneOff, type: 'rent', fund: 'zakat' };
      expect((await check(caseWorker, { ...q, eventDate: '2026-10-31' }).expect(200)).body.zakat).toBe('ok');
      expect((await check(caseWorker, { ...q, eventDate: '2026-11-03' }).expect(200)).body.zakat).toBe('not_eligible');
    });

    it('an event date after today in the country is refused', async () => {
      const { head } = await household();
      await determination(head, 'eligible');
      expect((await log(caseWorker, event(head, { fund: 'zakat', eventDate: '2999-01-01' })).expect(422)).body).toMatchObject({ error: 'future_date' });
    });

    it("a zakat event for a child stores the child's determination; a not-eligible child is refused though the guardian is eligible", async () => {
      const { hh, head } = await household();
      await determination(head, 'eligible');
      const child = await member(hh, 'child');
      const childDet = await determination(child, 'eligible');
      const other = await member(hh, 'child');
      await determination(other, 'not_eligible_banu_hashim');
      const res = await log(caseWorker, event(child, { collectedByPersonId: head, fund: 'zakat' })).expect(201);
      expect(res.body).toMatchObject({ personId: child, collectedByPersonId: head });
      const [row] = await h.admin<{ eligibility_id: string }>(`select eligibility_id from assistance_events where id = $1`, [res.body.id]);
      expect(row!.eligibility_id).toBe(childDet);
      expect((await log(caseWorker, event(other, { collectedByPersonId: head, fund: 'zakat' })).expect(422)).body).toMatchObject({ error: 'not_eligible' });
      // a child with no determination at all
      const third = await member(hh, 'child');
      expect((await log(caseWorker, event(third, { collectedByPersonId: head, fund: 'zakat' })).expect(422)).body).toMatchObject({ error: 'not_eligible' });
    });
  });

  describe('held trust', () => {
    async function heldPerson(scopes: string[], usd = '100.00') {
      const { hh, head } = await household();
      await determination(head, 'eligible');
      await wakalah(head, scopes);
      await idem(inGz(h.post('/api/ledger/receipts', finance, {
        personId: head, money: { amount: usd, currency: 'USD' }, donorRef: 'D-2214', receivedOn: '2026-11-01', scope: scopes[0],
      }))).expect(201);
      return { hh, head };
    }
    const spend = (personId: string, o: object = {}) =>
      event(personId, { fund: 'zakat', fundingSource: 'held_trust', type: 'education', money: { amount: '60.00', currency: 'USD' }, ...o });

    it('a 60.00 USD education spend with an orphan wakalah posts a journal and lowers the balance', async () => {
      const { head } = await heldPerson(['orphan']);
      expect(await heldBalance(head, 'USD')).toBe('10000');
      const res = await log(finance, spend(head)).expect(201);
      expect(res.body).toMatchObject({ fund: 'zakat', fundingSource: 'held_trust', amount: '60.00', usdAmount: '60.00', flags: [] });
      expect(res.body.journalId).toEqual(expect.any(String));
      expect(await heldBalance(head, 'USD')).toBe('4000');
      const [j] = await h.admin<{ kind: string; event_id: string; scope: string }>(`select kind, event_id, scope from ledger_journals where id = $1`, [res.body.journalId]);
      expect(j).toEqual({ kind: 'spend', event_id: res.body.id, scope: 'orphan' });
      const lines = await h.admin<{ kind: string; amount_minor: string }>(
        `select a.kind, e.amount_minor::text from ledger_entries e join ledger_accounts a on a.id = e.account_id where e.journal_id = $1 order by a.kind`, [res.body.journalId]);
      expect(lines).toEqual([{ kind: 'held', amount_minor: '-6000' }, { kind: 'zakat_paid_out', amount_minor: '6000' }]);
      const [ev] = await h.admin<{ wakalah_id: string }>(`select wakalah_id from assistance_events where id = $1`, [res.body.id]);
      expect(ev!.wakalah_id).toEqual(expect.any(String));
    });

    it('with only a rent wakalah an education spend is 422 wakalah_scope; with none it is 422 no_wakalah', async () => {
      const { head } = await heldPerson(['rent']);
      expect((await log(finance, spend(head)).expect(422)).body).toMatchObject({ error: 'wakalah_scope' });
      expect((await check(finance, { personId: head, programId: oneOff, type: 'education', fund: 'zakat', fundingSource: 'held_trust', method: 'cash', eventDate: '2026-11-10' })
        .expect(200)).body.zakat).toBe('wakalah_scope');
      const { head: bare } = await household();
      await determination(bare, 'eligible');
      expect((await log(finance, spend(bare)).expect(422)).body).toMatchObject({ error: 'no_wakalah' });
      expect(await heldBalance(head, 'USD')).toBe('10000');
    });

    it('a spend larger than the balance is 409 insufficient_balance and saves nothing', async () => {
      const { head } = await heldPerson(['orphan'], '10.00');
      expect((await log(finance, spend(head)).expect(409)).body).toMatchObject({ error: 'insufficient_balance' });
      expect(await h.admin(`select 1 from assistance_events where person_id = $1`, [head])).toHaveLength(0);
    });

    it('the same Idempotency-Key twice gives one event and one journal; the same key with another amount is 422', async () => {
      const { head } = await heldPerson(['orphan']);
      const key = randomUUID();
      const first = await log(finance, spend(head), key).expect(201);
      const again = await log(finance, spend(head), key).expect(201);
      expect(again.body.id).toBe(first.body.id);
      expect(again.body.journalId).toBe(first.body.journalId);
      expect(await h.admin(`select 1 from assistance_events where person_id = $1`, [head])).toHaveLength(1);
      expect(await h.admin(`select 1 from ledger_journals where person_id = $1 and kind = 'spend'`, [head])).toHaveLength(1);
      expect((await log(finance, spend(head, { money: { amount: '61.00', currency: 'USD' } }), key).expect(422)).body).toMatchObject({ error: 'idempotency_key_reused' });
      expect(await heldBalance(head, 'USD')).toBe('4000');
    });

    it('a Case Worker sending held_trust is 403 forbidden_fund; Finance sending a pool event is 403 forbidden_fund', async () => {
      const { head } = await heldPerson(['orphan']);
      expect((await log(caseWorker, spend(head)).expect(403)).body).toMatchObject({ error: 'forbidden_fund' });
      expect((await log(finance, event(head)).expect(403)).body).toMatchObject({ error: 'forbidden_fund' });
      expect(await heldBalance(head, 'USD')).toBe('10000');
    });
  });

  describe('programs', () => {
    it('a monthly program the household is not enrolled in is 422 not_enrolled; enrolled (household or person) passes; one-off passes', async () => {
      const { hh, head } = await household();
      expect((await log(caseWorker, event(head, { programId: monthly })).expect(422)).body).toMatchObject({ error: 'not_enrolled' });
      await enroll(hh, monthly, null, 'waiting_list');
      expect((await log(caseWorker, event(head, { programId: monthly })).expect(422)).body).toMatchObject({ error: 'not_enrolled' });
      await log(caseWorker, event(head, { programId: oneOff })).expect(201);

      const { hh: hh2, head: head2 } = await household();
      await enroll(hh2, monthly);
      await log(caseWorker, event(head2, { programId: monthly })).expect(201);

      const { hh: hh3, head: head3 } = await household();
      await enroll(hh3, monthly, head3);
      await log(caseWorker, event(head3, { programId: monthly })).expect(201);
    });

    it('a program that does not run in the country is 422 program_country', async () => {
      const { head } = await household();
      const egOnly = await program({ oneOff: true, countries: [eg] });
      expect((await log(caseWorker, event(head, { programId: egOnly })).expect(422)).body).toMatchObject({ error: 'program_country' });
      expect((await log(caseWorker, event(head, { programId: randomUUID() })).expect(422)).body).toMatchObject({ error: 'program_country' });
    });
  });

  describe('duplicates', () => {
    it('a second monthly_cash for the same person and program within 30 days is 409 possible_duplicate; with a reason it saves flagged', async () => {
      const { hh, head } = await household();
      await enroll(hh, monthly);
      const first = await log(caseWorker, event(head, { programId: monthly, type: 'monthly_cash', eventDate: '2026-11-01' })).expect(201);
      const second = event(head, { programId: monthly, type: 'monthly_cash', eventDate: '2026-11-20', money: { amount: '75.00', currency: 'USD' } });
      const dup = await log(caseWorker, second).expect(409);
      expect(dup.body).toMatchObject({
        error: 'possible_duplicate',
        previous: { id: first.body.id, eventDate: '2026-11-01', amount: '50.00', currency: 'USD', programId: monthly, type: 'monthly_cash' },
      });
      const c = await check(caseWorker, { personId: head, programId: monthly, type: 'monthly_cash', eventDate: '2026-11-20' }).expect(200);
      expect(c.body.duplicate).toMatchObject({ id: first.body.id });
      const saved = await log(caseWorker, { ...second, duplicateReason: 'second instalment approved by manager' }).expect(201);
      expect(saved.body.flags).toEqual(['duplicate']);
      const [row] = await h.admin<{ duplicate_reason: string }>(`select duplicate_reason from assistance_events where id = $1`, [saved.body.id]);
      expect(row!.duplicate_reason).toBe('second instalment approved by manager');
      // outside the window, another type, or before it (within 30 days either side)
      await log(caseWorker, event(head, { programId: monthly, type: 'monthly_cash', eventDate: '2026-09-30' })).expect(201);
      await log(caseWorker, event(head, { programId: monthly, type: 'food_parcel', eventDate: '2026-11-21' })).expect(201);
      expect((await log(caseWorker, event(head, { programId: monthly, type: 'monthly_cash', eventDate: '2026-10-15' })).expect(409)).body.error).toBe('possible_duplicate');
    });
  });

  describe('scope and ownership', () => {
    it('a GZ Case Worker posting with x-country-id WB is 403', async () => {
      const { head } = await household();
      await idem(h.post('/api/assistance-events', caseWorker, event(head)).set('x-country-id', wb)).expect(403);
      await h.get(`/api/assistance-events/check?personId=${head}&programId=${oneOff}&type=rent`, caseWorker).set('x-country-id', wb).expect(403);
    });

    it('a person of another country is 404', async () => {
      const { head } = await household(eg);
      await log(caseWorker, event(head)).expect(404);
      await check(caseWorker, { personId: head, programId: oneOff, type: 'rent' }).expect(404);
    });

    it('the collector must be in the same household: else 422 person_household', async () => {
      const { head } = await household();
      const { head: stranger } = await household();
      expect((await log(caseWorker, event(head, { collectedByPersonId: stranger })).expect(422)).body).toMatchObject({ error: 'person_household' });
    });

    it('a proof document must be an assistance document of the same household', async () => {
      const { hh, head } = await household();
      const { hh: otherHh, head: otherHead } = await household();
      const doc = async (household: string, person: string, area: string) => {
        const [t] = await h.admin<{ id: string }>(`select id from document_types where area = $1 limit 1`, [area]);
        const [d] = await h.admin<{ id: string }>(
          `insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason) values ($1,$2,$3,$4,$5,'missing','lost') returning id`,
          [gz, household, person, t!.id, area]);
        return d!.id;
      };
      expect((await log(caseWorker, event(head, { proofDocumentId: await doc(otherHh, otherHead, 'assistance') })).expect(422)).body).toMatchObject({ error: 'proof_document' });
      expect((await log(caseWorker, event(head, { proofDocumentId: await doc(hh, head, 'general') })).expect(422)).body).toMatchObject({ error: 'proof_document' });
      await log(caseWorker, event(head, { proofDocumentId: await doc(hh, head, 'assistance') })).expect(201);
    });

    it('validates the body and the query with 422', async () => {
      const { head } = await household();
      await log(caseWorker, event(head, { money: { amount: '0.00', currency: 'USD' } })).expect(422);
      await log(caseWorker, event(head, { type: 'other' })).expect(422);
      await check(caseWorker, { personId: head, programId: oneOff, type: 'nope' }).expect(422);
    });

    it('a too-large amount or quantity is 422 validation_failed with the amount_too_large message, not a 500', async () => {
      const { head } = await household();
      const big = await log(caseWorker, event(head, { money: { amount: '99999999999999999999.99', currency: 'ILS' } })).expect(422);
      expect(big.body).toMatchObject({ error: 'validation_failed', issues: [{ path: ['money', 'amount'], message: expect.stringMatching(/^amount_too_large:/) }] });
      // 10^13 minor units fit in bigint but exceed the cap by one
      await log(caseWorker, event(head, { money: { amount: '100000000000.01', currency: 'USD' } })).expect(422);
      const qty = await log(caseWorker, event(head, { method: 'in_kind', item: 'Blanket', quantity: 100001 })).expect(422);
      expect(qty.body.issues[0].message).toMatch(/^quantity_too_large:/);
      expect(await h.admin(`select 1 from assistance_events where person_id = $1`, [head])).toHaveLength(0);
    });
  });
});
