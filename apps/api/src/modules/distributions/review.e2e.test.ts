import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string };
type Fam = { hh: string; head: string };
type Ev = { id: string; fund: string; amount_minor: string; currency: string; status: string; eligibility_id: string | null; flag_duplicate: boolean; source: string; reverses_event_id: string | null; collection_id: string | null };

describe('collected-twice review', () => {
  let h: H;
  let gz: string;
  let today: string;
  let worker: Session;
  let maker: Session; // the Country Manager who makes the override
  let makerId: string;
  let decider: Session; // another Country Manager
  let deciderId: string;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: today, locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as Dist;
  async function household(name: string, eligible: boolean): Promise<Fam> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1990-01-01','female') returning id`, [gz, hh!.id, name]);
    if (eligible) {
      const [a] = await h.admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, p!.id]);
      await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id) values ($1,$2,'eligible', ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, p!.id, a!.id]);
    }
    return { hh: hh!.id, head: p!.id };
  }
  const body = (rid: string, by: string, o: object = {}) => ({
    id: randomUUID(), recipientId: rid, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: by, identityChecked: true, ...o,
  });
  const events = (collectionId: string) => h.admin<Ev>(`select * from assistance_events where collection_id = $1 or reverses_event_id in (select id from assistance_events where collection_id = $1) order by created_at, id`, [collectionId]);
  const decisions = (collectionId: string) => h.admin<Record<string, any>>(`select * from duplicate_decisions where collection_id = $1`, [collectionId]); // eslint-disable-line @typescript-eslint/no-explicit-any

  /** A family collected once by a Case Worker, then a second time by `maker` as an override. */
  async function twice(o: { eligible?: boolean; distribution?: object } = {}): Promise<{ d: Dist; f: Fam; rid: string; first: string; second: string }> {
    const d = await dist(o.distribution);
    const f = await household('Amal', o.eligible ?? true);
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [f.hh] }))).expect(201);
    const rid = (await inC(h.get(`/api/distributions/${d.id}/recipients`, worker)).expect(200)).body.items.find((r: { householdId: string }) => r.householdId === f.hh).id as string;
    const a = body(rid, f.head);
    await inC(h.post(`/api/distributions/${d.id}/collections`, worker, a)).expect(201);
    const b = { ...body(rid, f.head), reason: 'the first handover was not signed' };
    await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, maker, b)).expect(201);
    return { d, f, rid, first: a.id, second: b.id };
  }
  const decide = (c: string, b: object, s: Session = decider) => idem(inC(h.post(`/api/distribution-review/duplicates/${c}/decision`, s, b)));

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const m = await h.newUser([[gz, 'country_manager']]);
    makerId = m.id;
    maker = await h.login(m);
    const dc = await h.newUser([[gz, 'country_manager']]);
    deciderId = dc.id;
    decider = await h.login(dc);
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', maker, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('lists the duplicate with the two handovers side by side, and a Case Worker may not see the review', async () => {
    const t = await twice();
    const list = (await inC(h.get('/api/distribution-review?kind=duplicate&limit=200', decider)).expect(200)).body;
    expect(list.items.find((i: { id: string }) => i.id === t.second)).toMatchObject({ kind: 'duplicate', distributionId: t.d.id, householdId: t.f.hh, reason: 'the first handover was not signed' });
    const pair = (await inC(h.get(`/api/distribution-review/duplicates/${t.second}`, decider)).expect(200)).body;
    expect(pair.first).toMatchObject({ id: t.first, duplicate: false, station: { name: 'Main station' }, items: [{ amount: '100.00', currency: 'ILS', fund: 'zakat', status: 'recorded' }] });
    expect(pair.second).toMatchObject({ id: t.second, duplicate: true, staff: { id: makerId }, items: [{ amount: '100.00', currency: 'ILS', fund: 'zakat' }] });
    expect(pair.first.receivedAt < pair.second.receivedAt).toBe(true);
    expect(pair.first.staff.id).not.toBe(pair.second.staff.id);
    expect(pair.decision).toBeNull();
    for (const s of [worker]) {
      expect((await inC(h.get('/api/distribution-review', s))).status).toBe(403);
      expect((await decide(t.second, { outcome: 'keep_as_recorded' }, s)).status).toBe(403);
    }
    // the first handover is not a duplicate
    const nd = await inC(h.get(`/api/distribution-review/duplicates/${t.first}`, decider)).expect(409);
    expect(nd.body.error).toBe('not_a_duplicate');
    expect((await inC(h.get(`/api/distribution-review/duplicates/${randomUUID()}`, decider)).expect(404)).body.error).toBe('collection_not_found');
  });

  it('keep_as_recorded clears the flag, writes one decision, keeps collected_twice, and drops the item from the list', async () => {
    const t = await twice();
    const res = await decide(t.second, { outcome: 'keep_as_recorded', reason: 'staff_error' }).expect(201);
    expect(res.body).toMatchObject({ collectionId: t.second, outcome: 'keep_as_recorded', reason: 'staff_error', decidedBy: deciderId, reversalRequestIds: [], sadaqahEventIds: [], flaggedFraud: false });
    expect(await decisions(t.second)).toHaveLength(1);
    const ev = await events(t.second);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ flag_duplicate: false, status: 'recorded', fund: 'zakat' });
    expect((await h.admin<{ collected_twice: boolean }>(`select collected_twice from households where id = $1`, [t.f.hh]))[0]!.collected_twice).toBe(true);
    const list = (await inC(h.get('/api/distribution-review?kind=duplicate&limit=200', decider)).expect(200)).body;
    expect(list.items.some((i: { id: string }) => i.id === t.second)).toBe(false);
    expect((await inC(h.get(`/api/distribution-review/duplicates/${t.second}`, decider)).expect(200)).body.decision).toMatchObject({ outcome: 'keep_as_recorded' });
    // a second decision
    const again = await decide(t.second, { outcome: 'keep_as_recorded' }).expect(409);
    expect(again.body).toMatchObject({ error: 'already_decided', params: { previousAt: res.body.decidedAt } });
    expect(await decisions(t.second)).toHaveLength(1);
  });

  it('refuses the Country Manager who made the override with own_entry, and records nothing', async () => {
    const t = await twice();
    const res = await decide(t.second, { outcome: 'reverse', reason: 'fraud' }, maker).expect(403);
    expect(res.body).toMatchObject({ error: 'own_entry', params: { needsRole: 'Country Manager' } });
    expect(res.body.message).toMatch(/Another Country Manager/);
    expect(await decisions(t.second)).toHaveLength(0);
    expect((await events(t.second))[0]).toMatchObject({ status: 'recorded', flag_duplicate: true });
  });

  it('move_to_sadaqah reverses the zakat duplicate and adds one sadaqah event of the same amount, counted once', async () => {
    const t = await twice();
    const res = await decide(t.second, { outcome: 'move_to_sadaqah', reason: 'staff_error' }).expect(201);
    expect(res.body.reversalRequestIds).toHaveLength(1);
    expect(res.body.sadaqahEventIds).toHaveLength(1);
    const [row] = await decisions(t.second);
    expect(row).toMatchObject({ outcome: 'move_to_sadaqah', reason: 'staff_error', reversal_request_id: res.body.reversalRequestIds[0], sadaqah_event_id: res.body.sadaqahEventIds[0] });
    const [req] = await h.admin<{ status: string }>(`select status from reversal_requests where id = $1`, [row!.reversal_request_id]);
    expect(req!.status).toBe('done');
    const [s] = await h.admin<Ev>(`select * from assistance_events where id = $1`, [row!.sadaqah_event_id]);
    expect(s).toMatchObject({ fund: 'sadaqah', amount_minor: '10000', currency: 'ILS', eligibility_id: null, status: 'recorded', flag_duplicate: false });
    // no zakat event of the collection stays standing; the aid of the duplicate is counted once, as sadaqah
    const standing = await h.admin<Ev>(`select * from assistance_events where (collection_id = $1 or id = $2) and reverses_event_id is null and status = 'recorded'`, [t.second, s!.id]);
    expect(standing.map((e) => e.fund)).toEqual(['sadaqah']);
    expect((await h.admin(`select 1 from assistance_events where collection_id = $1 and fund = 'zakat' and status <> 'reversed'`, [t.second]))).toHaveLength(0);
    // the family has the aid, so the collection stands until that sadaqah event is reversed too
    expect((await h.admin<{ reversed: boolean }>(`select reversed from collection_events where id = $1`, [t.second]))[0]!.reversed).toBe(false);
    // the first collection and the recipient are untouched; the household stays marked
    expect((await h.admin(`select 1 from assistance_events where collection_id = $1 and status = 'recorded' and fund = 'zakat'`, [t.first]))).toHaveLength(1);
    expect((await h.admin<{ status: string }>(`select status from distribution_recipients where id = $1`, [t.rid]))[0]!.status).toBe('collected');
    expect((await h.admin<{ collected_twice: boolean }>(`select collected_twice from households where id = $1`, [t.f.hh]))[0]!.collected_twice).toBe(true);
    expect((await h.admin(`select 1 from assistance_events where id = $1 and flag_duplicate`, [(await events(t.second))[0]!.id]))).toHaveLength(0);
  });

  it('move_to_sadaqah on a duplicate already paid as sadaqah creates no new event', async () => {
    const t = await twice({ eligible: false });
    const res = await decide(t.second, { outcome: 'move_to_sadaqah', reason: 'staff_error' }).expect(201);
    expect(res.body).toMatchObject({ reversalRequestIds: [], sadaqahEventIds: [] });
    const ev = await events(t.second);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ fund: 'sadaqah', status: 'recorded', flag_duplicate: false });
    expect(await h.admin(`select 1 from assistance_events where notes like $1`, [`%${t.second}%`])).toHaveLength(0);
    expect(await decisions(t.second)).toHaveLength(1);
  });

  it('reverse reverses the duplicate, which is no longer counted, and adds no sadaqah event', async () => {
    const t = await twice();
    const res = await decide(t.second, { outcome: 'reverse', reason: 'other', note: 'handed over twice by mistake' }).expect(201);
    expect(res.body).toMatchObject({ outcome: 'reverse', reason: 'other', note: 'handed over twice by mistake', sadaqahEventIds: [] });
    expect(res.body.reversalRequestIds).toHaveLength(1);
    const ev = await events(t.second);
    expect(ev.filter((e) => e.reverses_event_id === null)[0]).toMatchObject({ status: 'reversed', flag_duplicate: false });
    expect(ev.filter((e) => e.reverses_event_id !== null)).toHaveLength(1);
    expect((await h.admin<{ reversed: boolean }>(`select reversed from collection_events where id = $1`, [t.second]))[0]!.reversed).toBe(true);
    expect((await h.admin(`select 1 from assistance_events where notes like $1`, [`%${t.second}%`]))).toHaveLength(0);
    // the first handover is the only aid left standing for the family
    const standing = await h.admin<{ n: string }>(`select count(*)::text n from assistance_events where household_id = $1 and reverses_event_id is null and status = 'recorded'`, [t.f.hh]);
    expect(standing[0]!.n).toBe('1');
  });

  it('reason fraud flags the household; reason other without a note is 422; move and reverse need a reason', async () => {
    const t = await twice();
    expect((await decide(t.second, { outcome: 'reverse', reason: 'other' }).expect(422)).body.error).toBe('validation_failed');
    expect((await decide(t.second, { outcome: 'move_to_sadaqah' }).expect(422)).body.error).toBe('validation_failed');
    expect((await decide(t.second, { outcome: 'wrong' }).expect(422)).body.error).toBe('validation_failed');
    expect(await decisions(t.second)).toHaveLength(0);
    expect((await h.admin<{ f: Date | null }>(`select flagged_fraud_at as f from households where id = $1`, [t.f.hh]))[0]!.f).toBeNull();
    const res = await decide(t.second, { outcome: 'reverse', reason: 'fraud' }).expect(201);
    expect(res.body.flaggedFraud).toBe(true);
    expect((await h.admin<{ f: Date | null }>(`select flagged_fraud_at as f from households where id = $1`, [t.f.hh]))[0]!.f).not.toBeNull();
    // keep_as_recorded with reason fraud flags too
    const u = await twice();
    await decide(u.second, { outcome: 'keep_as_recorded', reason: 'fraud' }).expect(201);
    expect((await h.admin<{ f: Date | null }>(`select flagged_fraud_at as f from households where id = $1`, [u.f.hh]))[0]!.f).not.toBeNull();
  });

  it('on a closed distribution a move or reverse is refused whole with the way forward, and keep still works', async () => {
    const t = await twice({ distribution: { currency: 'USD', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'USD' } }] } });
    await inC(h.post(`/api/distributions/${t.d.id}/close`, maker, {})).expect(200);
    const res = await decide(t.second, { outcome: 'move_to_sadaqah', reason: 'staff_error' }).expect(409);
    expect(res.body.error).toBe('decision_needs_reopen');
    expect(res.body.params.needsPermission).toBe('approve_overrides');
    expect(res.body.message).toMatch(/reopen/);
    expect(await decisions(t.second)).toHaveLength(0);
    expect((await events(t.second))[0]).toMatchObject({ status: 'recorded', flag_duplicate: true });
    expect((await decide(t.second, { outcome: 'reverse', reason: 'staff_error' }).expect(409)).body.error).toBe('decision_needs_reopen');
    // reopen (a Country Manager), then the decision goes through
    await inC(h.post(`/api/distributions/${t.d.id}/reopen`, decider, { reason: 'to decide the duplicate', lateUntil: shift(today, 3) })).expect(200);
    await decide(t.second, { outcome: 'reverse', reason: 'staff_error' }).expect(201);
    const t2 = await twice({ distribution: { currency: 'USD', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'USD' } }] } });
    await inC(h.post(`/api/distributions/${t2.d.id}/close`, maker, {})).expect(200);
    await decide(t2.second, { outcome: 'keep_as_recorded' }).expect(201);
  });

  it('lists overrides and distributions closed without a sheet, and a Country Manager other than the adder acknowledges an override', async () => {
    const d = await dist();
    const f = await household('Late', true);
    const added = (await inC(h.post(`/api/distributions/${d.id}/overrides/add`, worker, { householdId: f.hh, reason: 'newly_displaced', markReceived: false })).expect(201)).body;
    const rid = added.recipient.id as string;
    const open = (kind: string) => inC(h.get(`/api/distribution-review?kind=${kind}&limit=200`, decider)).expect(200).then((r) => r.body.items as { id: string; kind: string; reason: string | null; householdId: string | null }[]);
    expect((await open('override')).find((i) => i.id === rid)).toMatchObject({ kind: 'override', reason: 'newly_displaced', householdId: f.hh });
    const cl = await dist({ currency: 'USD', items: [{ kind: 'cash', money: { amount: '5.00', currency: 'USD' } }] });
    await inC(h.post(`/api/distributions/${cl.id}/close`, maker, {})).expect(200);
    expect((await open('missing_sheet')).find((i) => i.id === cl.id)).toMatchObject({ kind: 'missing_sheet', householdId: null });
    expect((await inC(h.get('/api/distribution-review?limit=200', decider)).expect(200)).body.items.some((i: { id: string }) => i.id === cl.id)).toBe(true);
    // acknowledging
    expect((await inC(h.post(`/api/distribution-review/overrides/${rid}/ack`, worker, {}))).status).toBe(403);
    const ack = await inC(h.post(`/api/distribution-review/overrides/${rid}/ack`, decider, {})).expect(201);
    expect(ack.body).toMatchObject({ recipientId: rid, ackedBy: deciderId });
    expect((await inC(h.post(`/api/distribution-review/overrides/${rid}/ack`, maker, {})).expect(201)).body.ackedBy).toBe(deciderId);
    expect((await open('override')).some((i) => i.id === rid)).toBe(false);
    // a Country Manager who added the family cannot acknowledge it
    const own = (await inC(h.post(`/api/distributions/${d.id}/overrides/add`, maker, { householdId: (await household('Own', true)).hh, reason: 'emergency_need', markReceived: false })).expect(201)).body.recipient.id as string;
    const refused = await inC(h.post(`/api/distribution-review/overrides/${own}/ack`, maker, {})).expect(403);
    expect(refused.body).toMatchObject({ error: 'own_entry', params: { needsRole: 'Country Manager' } });
    expect((await inC(h.post(`/api/distribution-review/overrides/${randomUUID()}/ack`, decider, {})).expect(404)).body.error).toBe('recipient_not_found');
  });

  it('two simultaneous decisions on one duplicate: one is recorded, the other is already_decided', async () => {
    const t = await twice();
    const rs = await Promise.all([
      decide(t.second, { outcome: 'move_to_sadaqah', reason: 'staff_error' }),
      decide(t.second, { outcome: 'reverse', reason: 'staff_error' }, await h.login(await h.newUser([[gz, 'country_manager']]))),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(rs.find((r) => r.status === 409)!.body.error).toBe('already_decided');
    expect(await decisions(t.second)).toHaveLength(1);
    expect((await h.admin(`select 1 from assistance_events where collection_id = $1 and reverses_event_id is null and status = 'recorded'`, [t.second]))).toHaveLength(0);
  });

  it('refuses to move or reverse a duplicate whose aid was already reversed, and records nothing', async () => {
    const t = await twice();
    const [ev] = await events(t.second);
    const rq = (await idem(inC(h.post('/api/reversals', maker, { target: 'event', targetId: ev!.id, reason: 'reversed the usual way' }))).expect(201)).body.id;
    await idem(inC(h.post(`/api/reversals/${rq}/decision`, decider, { decision: 'approve' }))).expect(201);
    for (const outcome of ['move_to_sadaqah', 'reverse']) {
      const res = await decide(t.second, { outcome, reason: 'staff_error' }).expect(409);
      expect(res.body.error).toBe('duplicate_already_reversed');
      expect(res.body.message).toMatch(/Keep as recorded/);
    }
    expect(await decisions(t.second)).toHaveLength(0);
    expect(await h.admin(`select 1 from assistance_events where notes like $1`, [`%${t.second}%`])).toHaveLength(0);
    await decide(t.second, { outcome: 'keep_as_recorded' }).expect(201);
  });

  it('a two-item duplicate: move reverses both zakat events and adds one sadaqah event per item; reverse reverses both', async () => {
    const items = [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }, { kind: 'blankets', money: { amount: '45.00', currency: 'ILS' }, quantity: 2 }];
    const t = await twice({ distribution: { items } });
    const res = await decide(t.second, { outcome: 'move_to_sadaqah', reason: 'staff_error' }).expect(201);
    expect(res.body.reversalRequestIds).toHaveLength(2);
    expect(res.body.sadaqahEventIds).toHaveLength(2);
    const sad = await h.admin<Ev & { item: string | null }>(`select * from assistance_events where id = any($1::uuid[]) order by amount_minor desc`, [res.body.sadaqahEventIds]);
    expect(sad.map((e) => `${e.amount_minor} ${e.fund}`)).toEqual(['10000 sadaqah', '4500 sadaqah']);
    expect((await h.admin(`select 1 from assistance_events where collection_id = $1 and reverses_event_id is null and status <> 'reversed'`, [t.second]))).toHaveLength(0);
    expect((await h.admin<{ reversed: boolean }>(`select reversed from collection_events where id = $1`, [t.second]))[0]!.reversed).toBe(false); // the sadaqah events stand for it
    const u = await twice({ distribution: { items } });
    const r2 = await decide(u.second, { outcome: 'reverse', reason: 'staff_error' }).expect(201);
    expect(r2.body).toMatchObject({ sadaqahEventIds: [] });
    expect(r2.body.reversalRequestIds).toHaveLength(2);
    expect((await h.admin<{ reversed: boolean }>(`select reversed from collection_events where id = $1`, [u.second]))[0]!.reversed).toBe(true);
  });

  describe('when the first collection is reversed', () => {
    const askReversal = async (event: string) => (await idem(inC(h.post('/api/reversals', worker, { target: 'event', targetId: event, reason: 'recorded for the wrong family' }))).expect(201)).body.id as string;
    const approve = (request: string) => idem(inC(h.post(`/api/reversals/${request}/decision`, decider, { decision: 'approve' })));
    const standing = async (collection: string) => (await events(collection)).find((e) => e.reverses_event_id === null)!.id;
    const reverseEvent = async (event: string) => { await approve(await askReversal(event)).expect(201); };
    /** What the list shows for the family, and the counter of the distribution. */
    const state = async (t: { d: Dist; rid: string }) => {
      const r = (await inC(h.get(`/api/distributions/${t.d.id}/recipients`, worker)).expect(200)).body.items.find((x: { id: string }) => x.id === t.rid);
      const [n] = await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [t.d.id]);
      return { status: r.status as string, events: (r.collection?.eventIds ?? null) as string[] | null, counted: n!.n };
    };
    const forHousehold = async (t: { d: Dist; f: Fam }) =>
      (await inC(h.get(`/api/households/${t.f.hh}/distributions`, worker)).expect(200)).body.find((x: { id: string }) => x.id === t.d.id);

    it('the family stays collected on the second one, before its decision and after it is kept, and cannot collect again', async () => {
      const t = await twice();
      const second = await standing(t.second);
      await reverseEvent(await standing(t.first));
      expect(await state(t)).toEqual({ status: 'collected', events: [second], counted: 1 });
      const res = await idem(inC(h.post(`/api/distributions/${t.d.id}/collections`, worker, body(t.rid, t.f.head)))).expect(409);
      const [at] = await h.admin<{ at: Date }>(`select received_at as at from collection_events where id = $1`, [t.second]);
      expect(res.body).toMatchObject({ error: 'already_collected', params: { at: at!.at.toISOString() } });
      await decide(t.second, { outcome: 'keep_as_recorded' }).expect(201);
      expect(await state(t)).toEqual({ status: 'collected', events: [second], counted: 1 });
      expect((await forHousehold(t)).collectionId).toBe(t.second);
      // the kept one reversed later: nothing stands any more, and the right handover can be recorded
      await reverseEvent(second);
      expect(await state(t)).toEqual({ status: 'waiting', events: null, counted: 0 });
      await inC(h.post(`/api/distributions/${t.d.id}/collections`, worker, body(t.rid, t.f.head))).expect(201);
      expect(await state(t)).toMatchObject({ status: 'collected', counted: 1 });
    });

    it('and the second one is decided as reversed, the family waits again, counted down once', async () => {
      const t = await twice();
      await reverseEvent(await standing(t.first));
      await decide(t.second, { outcome: 'reverse', reason: 'staff_error' }).expect(201);
      expect(await state(t)).toEqual({ status: 'waiting', events: null, counted: 0 });
    });

    it.each(['before', 'after'])('and the second one is moved to sadaqah (first reversed %s it), the family stays collected until that aid is reversed too', async (when) => {
      const t = await twice();
      const first = await standing(t.first);
      if (when === 'before') await reverseEvent(first);
      const res = await decide(t.second, { outcome: 'move_to_sadaqah', reason: 'staff_error' }).expect(201);
      if (when === 'after') await reverseEvent(first);
      expect(await state(t)).toMatchObject({ status: 'collected', counted: 1 });
      const other = await h.login(await h.newUser([[gz, 'country_manager']])); // the decider made the sadaqah event
      await idem(inC(h.post(`/api/reversals/${await askReversal(res.body.sadaqahEventIds[0])}/decision`, other, { decision: 'approve' }))).expect(201);
      expect(await state(t)).toEqual({ status: 'waiting', events: null, counted: 0 });
    });

    it('while someone records a new collection at the same moment, the new one is always refused', async () => {
      for (let i = 0; i < 4; i++) {
        const t = await twice();
        const request = await askReversal(await standing(t.first));
        const [rev, col] = await Promise.all([approve(request), inC(h.post(`/api/distributions/${t.d.id}/collections`, worker, body(t.rid, t.f.head)))]);
        expect([rev.status, col.status, col.body.error]).toEqual([201, 409, 'already_collected']);
        expect(await state(t)).toMatchObject({ status: 'collected', counted: 1 });
      }
    });

    it('the partner allocation at the close takes the collection that stands, once', async () => {
      const t = await twice({ distribution: { currency: 'USD', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'USD' } }] } });
      const second = await standing(t.second);
      await reverseEvent(await standing(t.first));
      await decide(t.second, { outcome: 'keep_as_recorded' }).expect(201);
      await inC(h.post(`/api/distributions/${t.d.id}/close`, maker, {})).expect(200);
      expect(await h.admin(`select event_id from distribution_allocations where distribution_id = $1`, [t.d.id])).toEqual([{ event_id: second }]);
    });
  });

  it('pages the list with a cursor', async () => {
    await twice();
    await twice();
    const first = (await inC(h.get('/api/distribution-review?kind=duplicate&limit=1', decider)).expect(200)).body;
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const next = (await inC(h.get(`/api/distribution-review?kind=duplicate&limit=1&cursor=${first.nextCursor}`, decider)).expect(200)).body;
    expect(next.items[0].id).not.toBe(first.items[0].id);
  });
});

const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
