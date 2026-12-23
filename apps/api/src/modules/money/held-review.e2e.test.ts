import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { AssistanceService } from './assistance.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Decision = 'approve' | 'post' | 'reject' | 'move_to_sadaqah';
interface Family { id: string; household_id: string; head: string }
interface EventRow { id: string; status: string; fund: string; amount_minor: string; flag_needs_review: boolean; flag_duplicate: boolean; item: string | null }

/** Held zakat handed over offline: its decisions, its refusals and what each leaves behind (completion plan, rules 21 and 22). */
describe('held zakat handed over offline', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string, issuer: string;
  let manager: Session, manager2: Session, finance: Session, finance2: Session, worker: Session, both: Session, managerId: string;
  let n = 0;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => inGz(r).set('Idempotency-Key', randomUUID());

  /** A signed-in phone of a new user. */
  const phone = async (roles: Array<[string, string]> = [[gz, 'case_worker']]) => {
    const u = await h.newUser(roles);
    const device = `00000000-0000-4000-8000-${(++n + 0x9000).toString(16).padStart(12, '0')}`;
    const token = await h.loginField(u, device);
    const post = (path: string, body: object) => h.withOrigin(h.http().post(path)).set('Authorization', `Bearer ${token}`)
      .set('X-Device-Id', device).set('X-App-Version', '1.0.0').set('x-country-id', gz).send(body);
    expect((await post('/api/field/devices', { deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: '1.0.0' })).status).toBe(201);
    const get = (path: string) => h.withOrigin(h.http().get(path)).set('Authorization', `Bearer ${token}`)
      .set('X-Device-Id', device).set('X-App-Version', '1.0.0').set('x-country-id', gz);
    return { u, device, post, get };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;

  async function zakatRecords(person: string): Promise<void> {
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}','eligible','{x}','intake') returning id`, [gz, person]);
    await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, assessment_id) values ($1,$2,'eligible','2020-01-01',$3)`, [gz, person, a!.id]);
    await h.admin(`insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from)
      values ($1,$2,$2,'{orphan}','v1','signature',gen_random_uuid(),'2020-01-01')`, [gz, person]);
  }
  const receive = (person: string, amount: string) => idem(h.post('/api/ledger/receipts', finance, {
    personId: person, money: { amount, currency: 'ILS' }, donorRef: 'D-1', receivedOn: today, scope: 'orphan',
  })).expect(201);

  /** A held-zakat distribution of today with `amounts.length` families; each amount is what the family has in trust (null: nothing, and no records). */
  async function setup(amounts: Array<string | null> = ['200.00'], items: Array<[string, number]> = [['cash', 10000]]) {
    const p = await phone();
    const [d] = await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,'zakat_only','held_trust','household','ILS') returning id`, [gz, `HR-${randomUUID().slice(0, 8)}`, programId, today, locationId]);
    for (const [kind, amount] of items) await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,$2,$3)`, [d!.id, kind, amount]);
    const families: Family[] = [];
    for (const amount of amounts) {
      const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
        values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
      const [head] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Head') returning id`, [gz, hh!.id]);
      const [r] = await h.admin<{ id: string }>(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning id`, [gz, d!.id, hh!.id]);
      await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2::uuid,'family',sha256(('family-' || $2::uuid::text)::bytea),$3)`, [gz, hh!.id, issuer]);
      if (amount) {
        await zakatRecords(head!.id);
        await receive(head!.id, amount);
      }
      families.push({ id: r!.id, household_id: hh!.id, head: head!.id });
    }
    await h.admin(`update distributions set recipients_total = $2 where id = $1`, [d!.id, amounts.length]);
    await h.admin(`insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [d!.id, p.u.id]);
    await h.admin(`update distributions set status = 'scheduled' where id = $1`, [d!.id]);
    return { id: d!.id, p, families };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const eventsOf = (collectionId: string) => h.admin<EventRow>(
    `select id, status, fund, amount_minor::text, flag_needs_review, flag_duplicate, item from assistance_events where collection_id = $1 and reverses_event_id is null order by created_at, id`, [collectionId]);
  /** One offline handover sent by the phone; returns the collection and its events. */
  async function handOver(s: Setup, i = 0, p: Phone = s.p) {
    const f = s.families[i]!;
    const [t] = await h.admin<{ h: string; eligibility: string | null }>(
      `select encode(sha256(('family-' || $1::text)::bytea), 'hex') as h, (select id from zakat_eligibility_determinations where person_id = $2) as eligibility`, [f.household_id, f.head]);
    const id = randomUUID();
    const res = await p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [{ type: 'collection', distributionId: s.id, collection: {
      id, recipientId: f.id, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true,
      receipt: 'signature', tokenHash: t!.h, deviceId: p.device, ...(t!.eligibility ? { eligibilityId: t!.eligibility } : {}),
    } }] });
    expect(res.status).toBe(201);
    expect(['accepted', 'duplicate']).toContain(res.body.items[0].status);
    const events = await eventsOf(id);
    return { id, events, event: events[0]!.id };
  }

  const reason = 'Original records checked';
  const decide = (event: string, who: Session, decision: Decision, why = reason) =>
    idem(h.post(`/api/assistance-events/${event}/held-review`, who, { decision, reason: why }));
  const resolve = (event: string, who: Session, flag: string) => idem(h.post(`/api/assistance-events/${event}/resolve`, who, { flag, reason }));
  const listed = async (event: string, who: Session = manager) =>
    (await inGz(h.get('/api/money/flagged?limit=200', who)).expect(200)).body.items.find((x: { id: string }) => x.id === event);
  const balance = async (person: string) =>
    (await h.admin<{ b: string }>(`select balance_minor::text as b from ledger_accounts where kind = 'held' and person_id = $1`, [person]))[0]!.b;
  const journalsOf = (event: string) => h.admin(`select id from ledger_journals where event_id = $1`, [event]);
  const heldRow = async (event: string) => (await h.admin<{ state: string; rejected_by: string | null; reject_reason: string | null; sadaqah_event_id: string | null }>(
    `select state, rejected_by, reject_reason, sadaqah_event_id from field_held_journals where event_id = $1`, [event]))[0]!;
  const requestsOf = (event: string) => h.admin<{ id: string; status: string; needs_finance: boolean; needs_manager: boolean }>(
    `select id, status, needs_finance, needs_manager from reversal_requests where event_id = $1`, [event]);
  const recipient = async (id: string) => (await h.admin<{ status: string }>(`select status from distribution_recipients where id = $1`, [id]))[0]!.status;
  const refused = async (r: ReturnType<typeof decide>, status: number, error: string, more: object = {}) => {
    const res = await r;
    expect({ status: res.status, error: res.body.error }).toEqual({ status, error });
    expect(res.body).toMatchObject(more);
    expect(typeof res.body.message).toBe('string');
    return res;
  };

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const m = await h.newUser([[gz, 'country_manager']]);
    managerId = issuer = m.id;
    manager = await h.login(m);
    manager2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    finance2 = await h.login(await h.newUser([[gz, 'finance']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    both = await h.login(await h.newUser([[gz, 'country_manager'], [gz, 'finance']]));
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
    await h.admin(`insert into rates (rate_date, currency, usd_per_unit, source, status) values ($1,'ILS',0.27,'manual','confirmed'), ($1::date - 5,'ILS',0.27,'manual','confirmed')`, [today]);
  }, 120_000);
  afterAll(() => h?.stop());

  describe('approve, then post', () => {
    it('a Country Manager approves, Finance posts, and only then the balance falls and the event leaves the list', async () => {
      const s = await setup();
      const c = await handOver(s);
      expect(await listed(c.event)).toMatchObject({
        heldState: 'held', approvedBy: null, approvedByMe: false, reviewReasons: [], clockGap: false, recordedBy: { id: s.p.u.id }, flags: ['needs_review'],
      });
      await refused(decide(c.event, finance, 'post'), 409, 'held_review_state', { state: 'held' });
      await decide(c.event, manager, 'approve').expect(201);
      expect(await balance(s.families[0]!.head)).toBe('20000');
      expect(await listed(c.event)).toMatchObject({ heldState: 'approved', approvedByMe: true, approvedBy: { id: managerId, reason } });
      expect(await listed(c.event, finance)).toMatchObject({ heldState: 'approved', approvedByMe: false, approvedBy: { id: managerId, reason } });
      await refused(decide(c.event, manager2, 'approve'), 409, 'held_review_state', { state: 'approved' });
      const res = await decide(c.event, finance, 'post').expect(201);
      expect(res.body).toMatchObject({ id: c.event, status: 'recorded', flags: [] });
      expect(res.body.journalId).toBeTruthy();
      expect(await balance(s.families[0]!.head)).toBe('10000');
      expect(await listed(c.event)).toBeUndefined();
      for (const [who, d] of [[manager, 'approve'], [finance, 'post'], [manager, 'reject'], [manager, 'move_to_sadaqah']] as Array<[Session, Decision]>) {
        await refused(decide(c.event, who, d), 409, 'held_review_state', { state: 'posted' });
      }
      expect(await journalsOf(c.event)).toHaveLength(1);
    });

    it('a family no longer enrolled in the program still gets its handover posted: the distribution decided who receives', async () => {
      const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',false) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
      await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [prog!.id, gz]);
      const s = await setup();
      await h.admin(`update distributions set program_id = $2 where id = $1`, [s.id, prog!.id]);
      const c = await handOver(s);
      await decide(c.event, manager, 'approve').expect(201);
      await decide(c.event, finance, 'post').expect(201);
      expect(await balance(s.families[0]!.head)).toBe('10000');
    });

    it('two Finance people posting at the same moment post one journal', async () => {
      const s = await setup();
      const c = await handOver(s);
      await decide(c.event, manager, 'approve').expect(201);
      const res = await Promise.all([decide(c.event, finance, 'post'), decide(c.event, finance2, 'post')]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(res.find((r) => r.status === 409)!.body).toMatchObject({ error: 'held_review_state', state: 'posted' });
      expect(await journalsOf(c.event)).toHaveLength(1);
      expect(await balance(s.families[0]!.head)).toBe('10000');
    });

    it('a post and an approved reversal at the same moment never leave a journal for a reversed event', async () => {
      for (let i = 0; i < 3; i++) {
        const s = await setup();
        const c = await handOver(s);
        await decide(c.event, manager, 'approve').expect(201);
        const [post, reject] = await Promise.all([decide(c.event, finance, 'post'), decide(c.event, manager2, 'reject')]);
        const [e] = await eventsOf(c.id);
        const posted = post.status === 201;
        expect([post.status, reject.status].sort()).toEqual([201, 409]);
        expect(e!.status).toBe(posted ? 'recorded' : 'reversed');
        expect(await journalsOf(c.event)).toHaveLength(posted ? 1 : 0);
        expect(await balance(s.families[0]!.head)).toBe(posted ? '10000' : '20000');
      }
    });
  });

  describe('reject', () => {
    it('by a Country Manager reverses the aid at once without Finance: no journal, the balance stays, the family waits again', async () => {
      const s = await setup();
      const c = await handOver(s);
      expect(await recipient(s.families[0]!.id)).toBe('collected');
      const res = await decide(c.event, manager, 'reject', 'wrong').expect(201);
      expect(res.body).toMatchObject({ status: 'reversed', flags: [], journalId: null });
      expect(await requestsOf(c.event)).toMatchObject([{ status: 'done', needs_manager: true, needs_finance: false }]);
      expect(await heldRow(c.event)).toMatchObject({ state: 'rejected', rejected_by: managerId, reject_reason: 'wrong', sadaqah_event_id: null });
      expect(await journalsOf(c.event)).toHaveLength(0);
      expect(await balance(s.families[0]!.head)).toBe('20000');
      expect(await recipient(s.families[0]!.id)).toBe('waiting');
      expect(await listed(c.event)).toBeUndefined();
      await refused(decide(c.event, manager2, 'move_to_sadaqah'), 409, 'held_review_state', { state: 'reversed' });
    });

    it('works after the approval too, and Finance cannot post it any more', async () => {
      const s = await setup();
      const c = await handOver(s);
      await decide(c.event, manager, 'approve').expect(201);
      await decide(c.event, manager2, 'reject').expect(201);
      await refused(decide(c.event, finance, 'post'), 409, 'held_review_state', { state: 'reversed' });
      expect(await balance(s.families[0]!.head)).toBe('20000');
    });

    it('by Finance ends the wait and asks a Country Manager for the reversal', async () => {
      const s = await setup();
      const c = await handOver(s);
      const res = await decide(c.event, finance, 'reject').expect(201);
      expect(res.body).toMatchObject({ status: 'recorded', flags: ['needs_review'] });
      expect(await listed(c.event)).toMatchObject({ heldState: 'rejected' });
      const [req] = await requestsOf(c.event);
      expect(req).toMatchObject({ status: 'open', needs_manager: true, needs_finance: false });
      await refused(decide(c.event, finance, 'post'), 409, 'held_review_state', { state: 'rejected' });
      await refused(decide(c.event, finance2, 'reject'), 409, 'held_review_state', { state: 'rejected' });
      await refused(decide(c.event, manager, 'approve'), 409, 'held_review_state', { state: 'rejected' });
      await idem(h.post(`/api/reversals/${req!.id}/decision`, manager, { decision: 'approve' })).expect(201);
      expect((await eventsOf(c.id))[0]).toMatchObject({ status: 'reversed', flag_needs_review: false });
      expect(await listed(c.event)).toBeUndefined();
      expect(await recipient(s.families[0]!.id)).toBe('waiting');
    });

    it('by Finance leaves a Country Manager both ways out in the list: reverse it, or move it to sadaqah', async () => {
      const s = await setup(['200.00', '200.00']);
      const [a, b] = [await handOver(s, 0), await handOver(s, 1)];
      await decide(a.event, finance, 'reject').expect(201);
      await decide(b.event, finance, 'reject').expect(201);
      await decide(a.event, manager, 'reject').expect(201);
      await decide(b.event, manager, 'move_to_sadaqah').expect(201);
      for (const c of [a, b]) {
        expect((await eventsOf(c.id)).filter((e) => e.fund === 'zakat')).toMatchObject([{ status: 'reversed' }]);
        expect(await requestsOf(c.event)).toMatchObject([{ status: 'done' }]);
      }
      expect((await heldRow(b.event)).sadaqah_event_id).toBeTruthy();
      expect([await recipient(s.families[0]!.id), await recipient(s.families[1]!.id)]).toEqual(['waiting', 'collected']);
    });
  });

  describe('move to sadaqah', () => {
    it('records the same aid as sadaqah, reverses the zakat event and keeps the family collected', async () => {
      const s = await setup(['300.00'], [['cash', 10000], ['food_parcel', 5000]]);
      const c = await handOver(s);
      expect(c.events).toHaveLength(2);
      // saved in one transaction, so they share their time: the cash (100.00) and the parcel (50.00) by amount
      const first = c.events.find((e) => e.amount_minor === '10000');
      const second = c.events.find((e) => e.amount_minor === '5000');
      await decide(first!.id, manager, 'move_to_sadaqah').expect(201);
      expect(await recipient(s.families[0]!.id)).toBe('collected');
      const { sadaqah_event_id: moved } = await heldRow(first!.id);
      const [copy] = await h.admin(`select fund, funding_source, status, amount_minor::text as amount, eligibility_id, wakalah_id, flag_needs_review, person_id from assistance_events where id = $1`, [moved]);
      expect(copy).toEqual({
        fund: 'sadaqah', funding_source: 'pool', status: 'recorded', amount: first!.amount_minor, eligibility_id: null, wakalah_id: null, flag_needs_review: false, person_id: s.families[0]!.head,
      });
      expect((await eventsOf(c.id)).find((e) => e.id === first!.id)).toMatchObject({ status: 'reversed', flag_needs_review: false });
      expect(await journalsOf(first!.id)).toHaveLength(0);
      expect(await balance(s.families[0]!.head)).toBe('30000');
      // the other item of the same handover is decided on its own
      await decide(second!.id, manager, 'approve').expect(201);
      await decide(second!.id, finance, 'post').expect(201);
      expect(await balance(s.families[0]!.head)).toBe('25000');
      expect(await recipient(s.families[0]!.id)).toBe('collected');
    });

    it('is refused to Finance, who are told that a Country Manager must do it', async () => {
      const s = await setup();
      const c = await handOver(s);
      await refused(decide(c.event, finance, 'move_to_sadaqah'), 403, 'permission_denied');
      expect((await eventsOf(c.id))[0]!.status).toBe('recorded');
    });
  });

  describe('a family that collected twice', () => {
    const twice = async () => {
      const s = await setup(['500.00']);
      const first = await handOver(s);
      const second = await handOver(s);
      expect(second.events[0]).toMatchObject({ flag_duplicate: true, flag_needs_review: true });
      return { s, first, second };
    };
    const collected = (collectionId: string, outcome: string) =>
      idem(h.post(`/api/distribution-review/duplicates/${collectionId}/decision`, manager2, { outcome, reason: 'staff_error' }));

    it('needs the collected-twice decision before any other', async () => {
      const { second } = await twice();
      for (const [who, d] of [[manager, 'approve'], [finance, 'post'], [finance, 'reject'], [manager, 'reject'], [manager, 'move_to_sadaqah']] as Array<[Session, Decision]>) {
        await refused(decide(second.event, who, d), 409, 'held_duplicate_open');
      }
      await refused(resolve(second.event, manager, 'duplicate'), 409, 'held_duplicate_open');
      expect(await heldRow(second.event)).toMatchObject({ state: 'held' });
      expect(await requestsOf(second.event)).toHaveLength(0);
    });

    it('keep_as_recorded lets the second one be approved and posted', async () => {
      const { s, second } = await twice();
      await collected(second.id, 'keep_as_recorded').expect(201);
      await decide(second.event, manager, 'approve').expect(201);
      await decide(second.event, finance, 'post').expect(201);
      expect(await balance(s.families[0]!.head)).toBe('40000');
    });

    it.each(['reverse', 'move_to_sadaqah'])('%s settles the second one without Finance: its wait ends and nothing is charged', async (outcome) => {
      const { s, first, second } = await twice();
      await collected(second.id, outcome).expect(201);
      expect(await requestsOf(second.event)).toMatchObject([{ status: 'done', needs_finance: false }]);
      expect(await heldRow(second.event)).toMatchObject({ state: 'rejected' });
      expect(await listed(second.event)).toBeUndefined();
      await refused(decide(second.event, manager, 'approve'), 409, 'held_review_state', { state: 'reversed' });
      const standing = await h.admin<{ fund: string }>(
        `select fund from assistance_events where person_id = $1 and status = 'recorded' and reverses_event_id is null and id <> $2`, [s.families[0]!.head, first.event]);
      expect(standing.map((e) => e.fund)).toEqual(outcome === 'reverse' ? [] : ['sadaqah']);
      // the first handover stands and is still decided as usual
      expect(await recipient(s.families[0]!.id)).toBe('collected');
      await decide(first.event, manager, 'approve').expect(201);
      await decide(first.event, finance, 'post').expect(201);
      expect(await balance(s.families[0]!.head)).toBe('40000');
    });
  });

  describe('why held zakat cannot pay', () => {
    it('held_not_eligible and held_no_wakalah say so at the approval, and the reviewer sees the same reasons in the list', async () => {
      const s = await setup([null]);
      const f = s.families[0]!;
      const c = await handOver(s);
      expect((await listed(c.event)).reviewReasons).toEqual(expect.arrayContaining(['not_eligible']));
      await refused(decide(c.event, manager, 'approve'), 409, 'held_not_eligible');
      // records made after the handover do not reach back to an event saved without them
      await zakatRecords(f.head);
      await refused(decide(c.event, manager, 'approve'), 409, 'held_not_eligible');
      await decide(c.event, manager, 'move_to_sadaqah').expect(201);
    });

    it('held_no_wakalah when no wakalah was in force that day', async () => {
      const s = await setup();
      await h.admin(`update wakalah_authorizations set revoked_at = '2020-02-01', revoked_by = $2, revoke_reason = 'moved' where person_id = $1`, [s.families[0]!.head, managerId]);
      const c = await handOver(s);
      expect((await listed(c.event)).reviewReasons).toEqual(['no_wakalah']);
      await refused(decide(c.event, manager, 'approve'), 409, 'held_no_wakalah');
    });

    it('a wakalah revoked just after midnight still covers the day before, by the clock of the country and not in UTC', async () => {
      const s = await setup();
      await h.admin(`update distributions set date = date - 1, late_until = date where id = $1`, [s.id]);
      await h.admin(`update wakalah_authorizations set revoked_at = ($3::date + time '00:30') at time zone 'Asia/Gaza', revoked_by = $2, revoke_reason = 'moved' where person_id = $1`,
        [s.families[0]!.head, managerId, today]);
      const c = await handOver(s);
      expect((await listed(c.event)).reviewReasons).toEqual([]);
      await decide(c.event, manager, 'approve').expect(201);
      await decide(c.event, finance, 'post').expect(201);
    });

    it('insufficient_balance: two handovers against a balance that covers one', async () => {
      const s = await setup(['100.00']);
      const s2 = await setup(['100.00']);
      const c = await handOver(s);
      // the same person on a second list
      await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3)`, [gz, s2.id, s.families[0]!.household_id]);
      const [r] = await h.admin<{ id: string }>(`select id from distribution_recipients where distribution_id = $1 and household_id = $2`, [s2.id, s.families[0]!.household_id]);
      s2.families.push({ ...s.families[0]!, id: r!.id });
      const c2 = await handOver(s2, 1);
      for (const e of [c.event, c2.event]) await decide(e, manager, 'approve').expect(201);
      await decide(c.event, finance, 'post').expect(201);
      await refused(decide(c2.event, finance, 'post'), 409, 'insufficient_balance');
      expect(await heldRow(c2.event)).toMatchObject({ state: 'approved' });
      await receive(s.families[0]!.head, '100.00');
      await decide(c2.event, finance, 'post').expect(201);
      expect(await balance(s.families[0]!.head)).toBe('0');
    });

    it('account_closed: the balance was paid out before the phone sent the handover', async () => {
      const s = await setup();
      const f = s.families[0]!;
      // yesterday's distribution: the wakalah was in force that day and is revoked today
      await h.admin(`update distributions set date = date - 1, late_until = date where id = $1`, [s.id]);
      const [w] = await h.admin<{ id: string }>(`select id from wakalah_authorizations where person_id = $1`, [f.head]);
      await idem(h.post('/api/ledger/revoke-payout', finance, { wakalahId: w!.id, reason: 'moved away', method: 'cash' })).expect(201);
      const c = await handOver(s);
      await decide(c.event, manager, 'approve').expect(201);
      await refused(decide(c.event, finance, 'post'), 409, 'account_closed');
      await decide(c.event, manager, 'move_to_sadaqah').expect(201);
    });
  });

  describe('who may decide', () => {
    it('the person who approved cannot post, and the person who recorded the handover cannot decide it', async () => {
      const s = await setup();
      const c = await handOver(s);
      await decide(c.event, both, 'approve').expect(201);
      expect((await heldRow(c.event)).state).toBe('approved');
      await refused(decide(c.event, both, 'post'), 403, 'held_same_approver');
      await decide(c.event, finance, 'post').expect(201);

      const own = await setup();
      const lead = await phone([[gz, 'country_manager'], [gz, 'finance']]);
      await h.admin(`insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [own.id, lead.u.id]);
      const mine = await handOver(own, 0, lead);
      const me = await h.login(lead.u);
      for (const d of ['approve', 'reject', 'move_to_sadaqah'] as const) await refused(decide(mine.event, me, d), 403, 'own_entry', { approverRole: 'country_manager' });
      await decide(mine.event, manager, 'approve').expect(201);
      await refused(decide(mine.event, me, 'post'), 403, 'own_entry', { approverRole: 'finance' });
    });

    it('a Case Worker and the wrong role get permission_denied, and an event of another country is not found', async () => {
      const s = await setup();
      const c = await handOver(s);
      await refused(decide(c.event, worker, 'approve'), 403, 'permission_denied');
      await refused(decide(c.event, manager, 'post'), 403, 'permission_denied');
      await refused(decide(c.event, finance, 'approve'), 403, 'permission_denied');
      const eg = h.country('EG');
      const other = await h.login(await h.newUser([[eg, 'country_manager']]));
      const res = await h.post(`/api/assistance-events/${c.event}/held-review`, other, { decision: 'approve', reason }).set('x-country-id', eg).set('Idempotency-Key', randomUUID());
      expect({ status: res.status, error: res.body.error }).toEqual({ status: 404, error: 'event_not_found' });
    });

    it('a reversal request that is still open comes first', async () => {
      const s = await setup();
      const c = await handOver(s);
      const req = await idem(h.post('/api/reversals', worker, { target: 'event', targetId: c.event, reason: 'given to the wrong family' })).expect(201);
      expect(req.body.needs).toEqual(['country_manager']);
      await refused(decide(c.event, manager, 'approve'), 409, 'held_review_state', { state: 'reversal_open' });
      await idem(h.post(`/api/reversals/${req.body.id}/decision`, manager, { decision: 'reject', comment: 'the family is right' })).expect(201);
      await decide(c.event, manager, 'approve').expect(201);
    });
  });

  it('every decision is in the audit log of the country, with its reason', async () => {
    const s = await setup();
    const c = await handOver(s);
    await decide(c.event, manager, 'approve', 'the paper list agrees').expect(201);
    const log = (await h.get('/api/audit?limit=200', manager).expect(200)).body.items as Array<{ action: string; reason: string | null; tableName: string | null }>;
    expect(log.find((x) => x.action === 'field_held_decision' && x.reason === 'the paper list agrees')).toBeTruthy();
    expect(log.some((x) => x.tableName === 'field_held_journals')).toBe(true);
  });

  it('its flag cannot be cleared by hand: the refusal names the decisions', async () => {
    const s = await setup();
    const c = await handOver(s);
    const res = await refused(resolve(c.event, manager, 'needs_review'), 422, 'held_review_not_available');
    expect(res.body.message).toMatch(/approves it for Finance/);
  });

  describe('a handover given by one person and sent by the hub phone of another', () => {
    /** As the relay saves it: the event is created by whoever sent it, the collection names who gave the aid. */
    const givenBy = (collection: string, user: string) =>
      h.admin(`set session_replication_role = replica; update collection_events set staff_user_id = '${user}' where id = '${collection}'; set session_replication_role = default`);

    it('the giver cannot approve its reversal, another Country Manager can', async () => {
      const s = await setup();
      const c = await handOver(s);
      await givenBy(c.id, managerId);
      const req = await idem(h.post('/api/reversals', worker, { target: 'event', targetId: c.event, reason: 'given to the wrong family' })).expect(201);
      const by = (who: Session) => idem(h.post(`/api/reversals/${req.body.id}/decision`, who, { decision: 'approve' }));
      const no = await by(manager);
      expect({ status: no.status, error: no.body.error, role: no.body.approverRole }).toEqual({ status: 403, error: 'own_entry', role: 'country_manager' });
      expect((await eventsOf(c.id))[0]!.status).toBe('recorded');
      await by(manager2).expect(201);
      expect((await eventsOf(c.id))[0]!.status).toBe('reversed');
    });

    it('the giver cannot clear its flag', async () => {
      const s = await setup();
      await h.admin(`update distributions set funding_source = 'pool' where id = $1`, [s.id]);
      await handOver(s);
      const c = await handOver(s);
      expect(c.events[0]).toMatchObject({ flag_duplicate: true });
      await givenBy(c.id, managerId);
      await refused(resolve(c.event, manager, 'duplicate'), 403, 'own_entry', { approverRole: 'country_manager' });
      await resolve(c.event, manager2, 'duplicate').expect(201);
    });
  });

  describe('a reversed handover', () => {
    const reverse = async (event: string, who: Session = manager) => {
      const req = await idem(h.post('/api/reversals', worker, { target: 'event', targetId: event, reason: 'given to the wrong family' })).expect(201);
      await idem(h.post(`/api/reversals/${req.body.id}/decision`, who, { decision: 'approve' })).expect(201);
    };

    it('is no longer shown as aid given on the dashboard, and a reversed second collection leaves Needs review', async () => {
      const s = await setup();
      const first = await handOver(s);
      const second = await handOver(s);
      const recent = async () => (await h.app.get(AssistanceService, { strict: false }).recent({ userId: managerId, countryIds: [gz], requestId: randomUUID() }, [gz], 200)).length;
      const waiting = async () => (await inGz(h.get('/api/distribution-review?kind=duplicate&limit=200', manager)).expect(200)).body.items.map((x: { id: string }) => x.id);
      const before = await recent();
      expect(await waiting()).toContain(second.id);
      await reverse(second.event);
      expect(await recent()).toBe(before - 1);
      expect(await waiting()).not.toContain(second.id);
      expect((await eventsOf(first.id))[0]!.status).toBe('recorded');
    });

    it('moved to sadaqah and then reversed too: the family waits again, so the right handover can be recorded', async () => {
      const s = await setup(['300.00'], [['cash', 10000], ['food_parcel', 5000]]);
      const f = s.families[0]!;
      const c = await handOver(s);
      const [a, b] = c.events as [EventRow, EventRow];
      await decide(a.id, manager, 'move_to_sadaqah').expect(201);
      const copy = (await heldRow(a.id)).sadaqah_event_id!;
      await reverse(copy, manager2);
      expect(await recipient(f.id)).toBe('collected'); // the other item still stands
      await reverse(b.id);
      expect(await recipient(f.id)).toBe('waiting');
      const again = await handOver(s);
      expect(again.events.every((e) => !e.flag_duplicate)).toBe(true);
      // the same when the sadaqah copy is the last to go
      const d = await setup();
      const e = await handOver(d);
      await decide(e.event, manager, 'move_to_sadaqah').expect(201);
      await reverse((await heldRow(e.event)).sadaqah_event_id!, manager2);
      expect(await recipient(d.families[0]!.id)).toBe('waiting');
      expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(0);
    });

    it('can be ended although its distribution was cancelled since: rejected, or decided as collected twice', async () => {
      const s = await setup(['500.00']);
      const [first, second] = [await handOver(s), await handOver(s)];
      await h.admin(`update distributions set status = 'cancelled' where id = $1`, [s.id]);
      await idem(h.post(`/api/distribution-review/duplicates/${second.id}/decision`, manager, { outcome: 'reverse', reason: 'staff_error' })).expect(201);
      await decide(first.event, manager, 'reject').expect(201);
      for (const c of [first, second]) expect((await eventsOf(c.id))[0]!.status).toBe('reversed');
    });

    it.each(['keep_as_recorded', 'reverse', 'move_to_sadaqah'])('with a second one undecided keeps the family collected, for the phones too; then %s settles it', async (outcome) => {
      const s = await setup(['500.00']);
      const f = s.families[0]!;
      const [first, second] = [await handOver(s), await handOver(s)];
      const feed = async () => {
        const { body } = await s.p.get(`/api/field/distributions/${s.id}/changes`).expect(200);
        return { collected: body.collectedRecipientIds.map((x: { collectionId: string }) => x.collectionId), reversed: body.reversedRecipientIds };
      };
      const counted = async () => (await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [s.id]))[0]!.n;
      await decide(first.event, manager, 'reject').expect(201);
      expect(await recipient(f.id)).toBe('collected');
      expect(await counted()).toBe(1);
      expect(await feed()).toEqual({ collected: [second.id], reversed: [] });
      await idem(h.post(`/api/distribution-review/duplicates/${second.id}/decision`, manager2, { outcome, reason: 'staff_error' })).expect(201);
      const stands = outcome !== 'reverse';
      expect(await recipient(f.id)).toBe(stands ? 'collected' : 'waiting');
      expect(await counted()).toBe(stands ? 1 : 0);
      expect(await feed()).toEqual(stands ? { collected: [second.id], reversed: [] } : { collected: [], reversed: [f.id] });
      if (outcome !== 'keep_as_recorded') return;
      // kept: charged once, like any handover
      await decide(second.event, manager, 'approve').expect(201);
      await decide(second.event, finance, 'post').expect(201);
      expect(await balance(f.head)).toBe('40000');
      expect(await recipient(f.id)).toBe('collected');
    });

    it('two Country Managers ending it at the same moment, one here and one in the reversals list: one decides, the other is told', async () => {
      for (let i = 0; i < 6; i++) {
        const s = await setup();
        const c = await handOver(s);
        await decide(c.event, finance, 'reject').expect(201);
        const [req] = await requestsOf(c.event);
        const res = await Promise.all([
          decide(c.event, manager2, 'reject'), idem(h.post(`/api/reversals/${req!.id}/decision`, manager, { decision: 'approve' })),
        ]);
        expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
        expect(await h.admin(`select 1 from assistance_events where reverses_event_id = $1`, [c.event])).toHaveLength(1);
      }
    });
  });

  it('the journals of a posted and then reversed handover, line by line: the balance and the paid-out total return to where they were', async () => {
    const s = await setup(['200.00']);
    const c = await handOver(s);
    await decide(c.event, manager, 'approve').expect(201);
    await decide(c.event, finance, 'post').expect(201);
    const req = await idem(h.post('/api/reversals', worker, { target: 'event', targetId: c.event, reason: 'given to the wrong family' })).expect(201);
    expect(req.body.needs).toEqual(['country_manager', 'finance']);
    const by = (who: Session) => idem(h.post(`/api/reversals/${req.body.id}/decision`, who, { decision: 'approve' }));
    await by(manager2).expect(201);
    expect((await by(finance)).body.error).toBe('own_entry'); // finance posted the journal
    await by(finance2).expect(201);
    const lines = await h.admin(`select j.kind, a.kind as account, e.amount_minor::text as minor, trim(e.currency) as currency from ledger_entries e
      join ledger_journals j on j.id = e.journal_id join ledger_accounts a on a.id = e.account_id where j.person_id = $1 order by j.created_at, e.amount_minor`, [s.families[0]!.head]);
    expect(lines).toEqual([
      { kind: 'receipt', account: 'zakat_received', minor: '-20000', currency: 'ILS' }, { kind: 'receipt', account: 'held', minor: '20000', currency: 'ILS' },
      { kind: 'spend', account: 'held', minor: '-10000', currency: 'ILS' }, { kind: 'spend', account: 'zakat_paid_out', minor: '10000', currency: 'ILS' },
      { kind: 'reversal', account: 'zakat_paid_out', minor: '-10000', currency: 'ILS' }, { kind: 'reversal', account: 'held', minor: '10000', currency: 'ILS' },
    ]);
    expect(await balance(s.families[0]!.head)).toBe('20000');
  });

  describe('the balance while handovers wait', () => {
    it('cannot be paid out, and what waits cannot be spent a second time', async () => {
      const s = await setup(['300.00', '300.00']);
      const [f, g] = s.families as [Family, Family];
      await handOver(s, 0);
      const c = await handOver(s, 1);
      const [w] = await h.admin<{ id: string }>(`select id from wakalah_authorizations where person_id = $1`, [f.head]);
      const pay = () => idem(h.post('/api/ledger/revoke-payout', finance, { wakalahId: w!.id, reason: 'moved away', method: 'cash' }));
      const res = await pay().expect(409);
      expect(res.body).toMatchObject({ error: 'held_handovers_waiting', params: { count: 1 } });
      expect(res.body.message).toMatch(/Country Manager/);
      expect(await balance(f.head)).toBe('30000');
      const [z] = await h.admin<{ revoked_at: Date | null }>(`select revoked_at from wakalah_authorizations where id = $1`, [w!.id]);
      expect(z!.revoked_at).toBeNull();
      // 300.00 held, 100.00 waiting: 200.00 may still move, 250.00 may not
      const move = (amount: string) => idem(h.post('/api/ledger/conversions', finance, { personId: g.head, from: { amount, currency: 'ILS' }, toCurrency: 'USD', reason: 'kept in dollars' }));
      const no = await move('250.00');
      expect({ status: no.status, error: no.body.error }).toEqual({ status: 409, error: 'held_handovers_waiting' });
      await move('200.00').expect(201);
      // the waiting handover itself is posted from what was kept for it
      await decide(c.event, manager, 'approve').expect(201);
      await decide(c.event, finance, 'post').expect(201);
      expect((await h.admin<{ b: string }>(`select balance_minor::text as b from ledger_accounts where kind = 'held' and currency = 'ILS' and person_id = $1`, [g.head]))[0]!.b).toBe('0');
    });

    it('is not promised or given out again online: listing, a second handover and logged aid are refused while it waits', async () => {
      const s = await setup(['150.00']);
      const f = s.families[0]!;
      const listedToo = await setup([]);
      const [r] = await h.admin<{ id: string }>(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning id`, [gz, listedToo.id, f.household_id]);
      const c = await handOver(s);

      const later = await setup([]);
      const add = () => idem(h.post(`/api/distributions/${later.id}/recipients`, worker, { ids: [f.household_id] })).expect(201);
      expect((await add()).body).toMatchObject({ added: 0, refused: [{ id: f.household_id, error: 'held_handovers_waiting', params: { names: 'Head', count: 1 } }] });

      const collection = randomUUID();
      const collect = await inGz(h.post(`/api/distributions/${listedToo.id}/collections`, manager, {
        id: collection, recipientId: r!.id, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true,
      }));
      expect({ status: collect.status, error: collect.body.error, params: collect.body.params }).toEqual({ status: 409, error: 'held_handovers_waiting', params: { names: 'Head', count: 1 } });
      expect(collect.body.message).toMatch(/Country Manager/);
      expect(await eventsOf(collection)).toEqual([]);
      expect(await recipient(r!.id)).toBe('waiting');

      const aid = (amount: string) => idem(h.post('/api/assistance-events', finance, {
        personId: f.head, collectedByPersonId: f.head, programId, type: 'monthly_cash', method: 'cash', money: { amount, currency: 'ILS' },
        fund: 'zakat', fundingSource: 'held_trust', eventDate: today, duplicateReason: 'another month',
      }));
      const no = await aid('60.00');
      expect({ status: no.status, error: no.body.error, params: no.body.params }).toEqual({ status: 409, error: 'held_handovers_waiting', params: { count: 1 } });
      await aid('50.00').expect(201);

      // rejected: the money is free again
      await decide(c.event, manager, 'reject').expect(201);
      expect((await add()).body).toMatchObject({ added: 1, refused: [] });
      expect(await balance(f.head)).toBe('10000');
    });

    it('the last wakalah cannot be revoked by a Case Worker either, also when nothing is left in the balance', async () => {
      const s = await setup(['100.00']);
      const f = s.families[0]!;
      const c = await handOver(s);
      await idem(h.post('/api/ledger/conversions', finance, { personId: f.head, from: { amount: '1.00', currency: 'ILS' }, toCurrency: 'USD', reason: 'kept in dollars' })).expect(409);
      const other = await setup([]);
      await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3)`, [gz, other.id, f.household_id]);
      const [r] = await h.admin<{ id: string }>(`select id from distribution_recipients where distribution_id = $1`, [other.id]);
      other.families.push({ ...f, id: r!.id });
      const c2 = await handOver(other);
      for (const e of [c.event, c2.event]) await decide(e, manager, 'approve').expect(201);
      await decide(c.event, finance, 'post').expect(201);
      expect(await balance(f.head)).toBe('0');
      const [w] = await h.admin<{ id: string }>(`select id from wakalah_authorizations where person_id = $1`, [f.head]);
      const revoke = () => idem(h.post(`/api/wakalah/${w!.id}/revoke`, worker, { reason: 'moved away' }));
      const no = await revoke();
      expect({ status: no.status, error: no.body.error, params: no.body.params }).toEqual({ status: 409, error: 'held_handovers_waiting', params: { count: 1 } });
      await receive(f.head, '100.00');
      await decide(c2.event, finance, 'post').expect(201);
      await revoke().expect(201);
    });

    it('pays out once the handover is decided', async () => {
      const s = await setup();
      const f = s.families[0]!;
      const c = await handOver(s);
      await decide(c.event, manager, 'reject').expect(201);
      const [w] = await h.admin<{ id: string }>(`select id from wakalah_authorizations where person_id = $1`, [f.head]);
      await idem(h.post('/api/ledger/revoke-payout', finance, { wakalahId: w!.id, reason: 'moved away', method: 'cash' })).expect(201);
      expect(await balance(f.head)).toBe('0');
    });
  });
});
