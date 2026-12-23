import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Dist = { id: string; stations: { id: string }[]; items: { id: string; kind: string }[] };
type Fam = { hh: string; head: string; ref: string };

const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

describe('collections', () => {
  let h: H;
  let gz: string;
  let today: string;
  let worker: Session;
  let assigned: Session;
  let assignedId: string;
  let manager: Session;
  let managerId: string;
  let manager2: Session;
  let finance: Session;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());

  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: today, locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as Dist;
  const add = (d: string, ids: string[]) => idem(inC(h.post(`/api/distributions/${d}/recipients`, worker, { ids }))).expect(201);
  const rows = async (d: string, s: Session = worker) => (await inC(h.get(`/api/distributions/${d}/recipients`, s)).expect(200)).body.items as { id: string; householdId: string; personId: string | null; status: string; via: string }[];
  const recipientOf = async (d: string, hh: string) => (await rows(d)).find((r) => r.householdId === hh)!;
  const body = (rid: string, by: string, o: object = {}) => ({
    id: randomUUID(), recipientId: rid, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: by, identityChecked: true, ...o,
  });
  const collect = (d: string, b: object, s: Session = worker) => inC(h.post(`/api/distributions/${d}/collections`, s, b));
  const events = (collectionId: string) => h.admin<{ id: string; fund: string; amount_minor: string; method: string; item: string | null; quantity: number | null; person_id: string; collected_by_person_id: string; eligibility_id: string | null; flag_duplicate: boolean; source: string }>(
    `select * from assistance_events where collection_id = $1 order by amount_minor desc`, [collectionId]);

  async function member(hh: string, role: string, name: string): Promise<string> {
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$4,'2015-01-01','female') returning id`, [gz, hh, role, name]);
    return p!.id;
  }
  async function determination(personId: string, status: string): Promise<void> {
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,$3,'{x}','intake') returning id`, [gz, personId, status]);
    await h.admin(
      `insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
       values ($1,$2,$3, ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $4)`, [gz, personId, status, a!.id]);
  }
  async function household(name: string, eligible: boolean): Promise<Fam> {
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id, ref_code`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const head = await member(hh!.id, 'head', name);
    if (eligible) await determination(head, 'eligible');
    return { hh: hh!.id, head, ref: hh!.ref_code };
  }
  /** Eligible, with an orphan wakalah and `amount` ILS received in trust. */
  async function held(name: string, amount: string): Promise<Fam> {
    const f = await household(name, true);
    await h.admin(
      `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, wording_version, consent_method, staff_user_id, valid_from)
       values ($1,$2,$2,false,'{orphan}','v1','signature',gen_random_uuid(),'2020-01-01')`, [gz, f.head]);
    await idem(inC(h.post('/api/ledger/receipts', finance, { personId: f.head, money: { amount, currency: 'ILS' }, donorRef: 'D-1', receivedOn: '2026-11-01', scope: 'orphan' }))).expect(201);
    return f;
  }
  const counters = async (d: string) => (await h.admin<{ recipients_collected: number }>(`select recipients_collected from distributions where id = $1`, [d]))[0]!.recipients_collected;
  const scanLog = (d: string) => h.admin<{ result: string; household_id: string }>(`select result, household_id from scan_log where distribution_id = $1 order by created_at`, [d]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const a = await h.newUser([[gz, 'case_worker']]);
    assignedId = a.id;
    assigned = await h.login(a);
    const mgr = await h.newUser([[gz, 'country_manager']]);
    managerId = mgr.id;
    manager = await h.login(mgr);
    manager2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('records one event per item with the amounts, kinds and quantities of the distribution, and counts the recipient', async () => {
    const d = await dist({ items: [
      { kind: 'cash', money: { amount: '100.00', currency: 'ILS' } },
      { kind: 'blankets', money: { amount: '45.00', currency: 'ILS' }, quantity: 2 },
    ] });
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const r = await recipientOf(d.id, f.hh);
    const b = body(r.id, f.head);
    const res = await collect(d.id, b).expect(201);
    expect(res.body).toMatchObject({ replay: false, collection: { id: b.id, late: false, duplicate: false, method: 'manual', mode: 'online', recipientId: r.id } });
    expect(res.body.events.map((e: { amount: string; currency: string; method: string }) => `${e.amount} ${e.currency} ${e.method}`).sort()).toEqual(['100.00 ILS cash', '45.00 ILS in_kind']);
    const ev = await events(b.id);
    expect(ev).toHaveLength(2);
    expect(ev.every((e) => e.source === 'distribution' && e.fund === 'zakat' && e.eligibility_id !== null)).toBe(true);
    expect(ev.find((e) => e.method === 'in_kind')).toMatchObject({ item: 'blankets', quantity: 2 });
    expect((await rows(d.id))[0]!.status).toBe('collected');
    // the recipient row names the collected events (one per item), so the page can request their reversal
    const row = (await rows(d.id))[0] as unknown as { collection: { eventIds: string[]; late: boolean } };
    expect([...row.collection.eventIds].sort()).toEqual(ev.map((e) => (e as unknown as { id: string }).id).sort());
    const view = (await inC(h.get(`/api/distributions/${d.id}`, manager)).expect(200)).body;
    expect(view).toMatchObject({ duplicateCount: 0, pendingRateCount: 2 }); // no ILS rate in this fixture: both events wait for one
    expect(await counters(d.id)).toBe(1);
    expect((await inC(h.get(`/api/households/${f.hh}`, manager)).expect(200)).body.collectedTwice ?? false).toBe(false);
  });

  it('records an item of the kind "other aid" with the text that names it', async () => {
    const d = await dist({ items: [{ kind: 'other_aid', money: { amount: '30.00', currency: 'ILS' }, item: 'Winter coats', quantity: 2 }] });
    const f = await household('Amal', false);
    await add(d.id, [f.hh]);
    const b = body((await recipientOf(d.id, f.hh)).id, f.head);
    await collect(d.id, b).expect(201);
    expect(await events(b.id)).toMatchObject([{ type: 'other', type_other: 'Winter coats', item: 'Winter coats', quantity: 2, method: 'in_kind' }]);
  });

  it('gives an eligible household a zakat event with its eligibility and an ineligible one a sadaqah event without', async () => {
    const d = await dist();
    const yes = await household('Yes', true), no = await household('No', false);
    await add(d.id, [yes.hh, no.hh]);
    const a = body((await recipientOf(d.id, yes.hh)).id, yes.head);
    const b = body((await recipientOf(d.id, no.hh)).id, no.head);
    await collect(d.id, a).expect(201);
    await collect(d.id, b).expect(201);
    expect((await events(a.id))[0]).toMatchObject({ fund: 'zakat' });
    expect((await events(a.id))[0]!.eligibility_id).not.toBeNull();
    expect((await events(b.id))[0]).toMatchObject({ fund: 'sadaqah', eligibility_id: null });
  });

  it('blocks under Zakat only a household that stopped being eligible on the distribution date, and logs it', async () => {
    const d = await dist({ fundRule: 'zakat_only' });
    const f = await household('Fading', true);
    await add(d.id, [f.hh]);
    // the determination in force on the date changes after the list was built
    await h.admin(`update zakat_eligibility_determinations set valid_to = ('2020-06-01'::date)::timestamp at time zone 'Asia/Gaza' where person_id = $1`, [f.head]);
    const [a] = await h.admin<{ id: string }>(`select id from zakat_assessments where person_id = $1`, [f.head]);
    await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
      values ($1,$2,'not_eligible_nisab', ('2020-06-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, f.head, a!.id]);
    const r = await recipientOf(d.id, f.hh);
    const b = body(r.id, f.head);
    const res = await collect(d.id, b).expect(422);
    expect(res.body).toMatchObject({ error: 'not_eligible_for_fund', params: { names: 'Fading' } });
    expect(res.body.message).toBeTruthy();
    expect(await events(b.id)).toHaveLength(0);
    expect(await scanLog(d.id)).toEqual([{ result: 'not_eligible_for_fund', household_id: f.hh }]);
    expect((await rows(d.id))[0]!.status).toBe('waiting');
  });

  it('a person distribution writes the event for the child and names the guardian as the collector', async () => {
    const d = await dist({ unit: 'person' });
    const g = await household('Guardian', true);
    const kid = await member(g.hh, 'child', 'Kid');
    await determination(kid, 'eligible');
    await add(d.id, [kid]);
    const r = (await rows(d.id))[0]!;
    expect(r.personId).toBe(kid);
    const b = body(r.id, g.head);
    await collect(d.id, b).expect(201);
    expect((await events(b.id))[0]).toMatchObject({ person_id: kid, collected_by_person_id: g.head, fund: 'zakat' });
  });

  it('refuses a collector who is not in the household', async () => {
    const d = await dist();
    const f = await household('Amal', true), other = await household('Other', true);
    await add(d.id, [f.hh]);
    const res = await collect(d.id, body((await recipientOf(d.id, f.hh)).id, other.head)).expect(422);
    expect(res.body.error).toBe('collector_not_in_household');
  });

  it('the same collection id again returns the first result and writes nothing; for another recipient it is refused', async () => {
    const d = await dist();
    const f = await household('Amal', true), g = await household('Basma', true);
    await add(d.id, [f.hh, g.hh]);
    const rf = await recipientOf(d.id, f.hh), rg = await recipientOf(d.id, g.hh);
    const b = body(rf.id, f.head);
    const first = await collect(d.id, b).expect(201);
    const again = await collect(d.id, b).expect(201);
    expect(again.body.replay).toBe(true);
    expect(again.body.collection.receivedAt).toBe(first.body.collection.receivedAt);
    expect(again.body.events.map((e: { id: string }) => e.id)).toEqual(first.body.events.map((e: { id: string }) => e.id));
    expect(await events(b.id)).toHaveLength(1);
    expect(await counters(d.id)).toBe(1);
    const reuse = await collect(d.id, { ...body(rg.id, g.head), id: b.id }).expect(409);
    expect(reuse.body.error).toBe('collection_id_reused');
    expect((await rows(d.id)).find((x) => x.id === rg.id)!.status).toBe('waiting');
  });

  it('a second collection by the same family is 409 already_collected with the first time, station and staff name', async () => {
    const d = await dist();
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const r = await recipientOf(d.id, f.hh);
    const first = await collect(d.id, body(r.id, f.head), assigned).expect(201);
    const res = await collect(d.id, body(r.id, f.head)).expect(409);
    expect(res.body.error).toBe('already_collected');
    expect(res.body.params).toMatchObject({ at: first.body.collection.receivedAt, stationName: 'Main station' });
    expect(res.body.params.staffName).toMatch(/^User \d+$/);
    expect(await scanLog(d.id)).toEqual([{ result: 'already_collected', household_id: f.hh }]);
    expect(await counters(d.id)).toBe(1);
  });

  it('checks the date window: not started, late within late_until, closed after', async () => {
    const future = await dist({ date: shift(today, 5) });
    const f = await household('Amal', true);
    await add(future.id, [f.hh]);
    const res = await collect(future.id, body((await recipientOf(future.id, f.hh)).id, f.head)).expect(409);
    expect(res.body).toMatchObject({ error: 'not_started', params: { date: shift(today, 5) } });

    const lateD = await dist({ date: shift(today, -2), lateUntil: shift(today, 1) });
    const g = await household('Basma', true), g2 = await household('Basma2', true);
    await add(lateD.id, [g.hh, g2.hh]);
    const lb = body((await recipientOf(lateD.id, g.hh)).id, g.head);
    expect((await collect(lateD.id, lb).expect(201)).body.collection.late).toBe(true);
    expect((await events(lb.id))[0]!.fund).toBe('zakat');

    await h.admin(`update distributions set late_until = $2 where id = $1`, [lateD.id, shift(today, -1)]);
    const closed = await collect(lateD.id, body((await recipientOf(lateD.id, g2.hh)).id, g2.head)).expect(409);
    expect(closed.body).toMatchObject({ error: 'collection_window_closed', params: { until: shift(today, -1) } });

    const pending = await dist({ status: 'pending' });
    const p = await household('Pend', true);
    await add(pending.id, [p.hh]);
    expect((await collect(pending.id, body((await recipientOf(pending.id, p.hh)).id, p.head)).expect(409)).body.error).toBe('not_scheduled');
  });

  it('refuses mode offline on the online route and saves nothing', async () => {
    const d = await dist();
    const f = await household('Offline', true);
    await add(d.id, [f.hh]);
    const r = await recipientOf(d.id, f.hh);
    const res = await collect(d.id, body(r.id, f.head, { mode: 'offline', deviceId: randomUUID() })).expect(422);
    expect(res.body).toMatchObject({ error: 'offline_mode_not_here', params: {} });
    expect(res.body.message).not.toMatch(/_/);
    expect((await rows(d.id)).find((x) => x.id === r.id)!.status).toBe('waiting');
  });

  it('needs the identity check and a reason for another station', async () => {
    const d = await dist();
    const st = (await idem(inC(h.post(`/api/distributions/${d.id}/stations`, worker, { name: 'Gate 2' }))).expect(201)).body;
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const r = await recipientOf(d.id, f.hh);
    const noId = await collect(d.id, { ...body(r.id, f.head), identityChecked: undefined }).expect(422);
    expect(noId.body.error).toBe('identity_not_checked');
    const falseId = await collect(d.id, { ...body(r.id, f.head), identityChecked: false }).expect(422);
    expect(falseId.body.error).toBe('identity_not_checked');
    const noReason = await collect(d.id, { ...body(r.id, f.head), stationId: st.id }).expect(422);
    expect(noReason.body).toMatchObject({ error: 'station_reason_required', params: { stationName: 'Gate 2' } });
    const ok = await collect(d.id, { ...body(r.id, f.head), stationId: st.id, otherStationReason: 'queue at the main gate' }).expect(201);
    expect(ok.body.collection).toMatchObject({ stationId: st.id, otherStationReason: 'queue at the main gate' });
  });

  it('mark: denied needs a reason and logs it; not present does not; undo returns to waiting', async () => {
    const d = await dist();
    const f = await household('Amal', true), g = await household('Basma', true);
    await add(d.id, [f.hh, g.hh]);
    const rf = await recipientOf(d.id, f.hh), rg = await recipientOf(d.id, g.hh);
    const post = (b: object) => inC(h.post(`/api/distributions/${d.id}/marks`, worker, b));
    const noWhy = await post({ recipientId: rf.id, status: 'denied' }).expect(422);
    expect(noWhy.body.error).toBe('deny_reason_required');
    const denied = await post({ recipientId: rf.id, status: 'denied', reason: 'photo_mismatch' }).expect(201);
    expect(denied.body).toMatchObject({ id: rf.id, status: 'denied' });
    await post({ recipientId: rg.id, status: 'absent' }).expect(201);
    expect((await scanLog(d.id)).map((l) => l.result).sort()).toEqual(['absent', 'denied']);
    // a denied person cannot be collected until the mark is undone
    expect((await collect(d.id, body(rf.id, f.head)).expect(409)).body).toMatchObject({ error: 'recipient_not_waiting', params: { status: 'denied' } });
    const undone = await inC(h.del(`/api/distributions/${d.id}/marks/${rf.id}`, worker)).expect(200);
    expect(undone.body).toMatchObject({ id: rf.id, status: 'waiting' });
    await collect(d.id, body(rf.id, f.head)).expect(201);
    // a received recipient cannot be unmarked (a reversal is the way back)
    expect((await inC(h.del(`/api/distributions/${d.id}/marks/${rf.id}`, worker)).expect(409)).body).toMatchObject({ error: 'not_marked', params: { status: 'collected' } });
  });

  it('a second collection needs a Country Manager; theirs is saved as a flagged duplicate that marks the household', async () => {
    const d = await dist();
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const r = await recipientOf(d.id, f.hh);
    await collect(d.id, body(r.id, f.head)).expect(201);
    const dupBody = { ...body(r.id, f.head), reason: 'the first handover was not signed' };
    const denied = await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, worker, dupBody)).expect(403);
    expect(denied.body).toMatchObject({ error: 'override_needs_lead', params: { needsPermission: 'approve_overrides' } });
    const ok = await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, manager, dupBody)).expect(201);
    expect(ok.body).toMatchObject({ duplicate: true, overrideReason: 'the first handover was not signed' });
    const ev = await events(dupBody.id);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.flag_duplicate).toBe(true);
    expect((await h.admin<{ collected_twice: boolean }>(`select collected_twice from households where id = $1`, [f.hh]))[0]!.collected_twice).toBe(true);
    // the first collection still stands: one counted recipient, status collected
    expect(await counters(d.id)).toBe(1);
    expect((await rows(d.id))[0]!.status).toBe('collected');
    expect((await inC(h.get(`/api/distributions/${d.id}`, manager)).expect(200)).body.duplicateCount).toBe(1);
    // the household read carries it
    expect((await inC(h.get(`/api/households/${f.hh}`, manager)).expect(200)).body.collectedTwice).toBe(true);
    // a duplicate for someone who has not collected is not a duplicate
    const g = await household('Basma', true);
    await add(d.id, [g.hh]);
    const notYet = await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, manager, { ...body((await recipientOf(d.id, g.hh)).id, g.head), reason: 'x'.repeat(10) })).expect(409);
    expect(notYet.body.error).toBe('not_a_duplicate');
  });

  it('adds a family at the table (an override recipient), and can mark it received in the same request', async () => {
    const d = await dist();
    const f = await household('Late', true), g = await household('Later', true);
    const res = await inC(h.post(`/api/distributions/${d.id}/overrides/add`, worker, { householdId: f.hh, reason: 'newly_displaced', markReceived: false })).expect(201);
    expect(res.body.recipient).toMatchObject({ householdId: f.hh, via: 'override', status: 'waiting' });
    expect(res.body.collection).toBeUndefined();
    expect((await h.admin<{ override_reason: string }>(`select override_reason from distribution_recipients where id = $1`, [res.body.recipient.id]))[0]!.override_reason).toBe('newly_displaced');
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body.recipientsTotal).toBe(1);
    const noDetails = await inC(h.post(`/api/distributions/${d.id}/overrides/add`, worker, { householdId: g.hh, reason: 'other', markReceived: true })).expect(422);
    expect(noDetails.body.error).toBe('validation_failed');
    const now = await inC(h.post(`/api/distributions/${d.id}/overrides/add`, worker, {
      householdId: g.hh, reason: 'emergency_need', markReceived: true,
      collection: { id: randomUUID(), deviceTime: new Date().toISOString(), collectedByPersonId: g.head, identityChecked: true },
    })).expect(201);
    expect(now.body.recipient).toMatchObject({ householdId: g.hh, via: 'override', status: 'collected' });
    expect(now.body.collection).toMatchObject({ duplicate: false, method: 'manual' });
    const again = await inC(h.post(`/api/distributions/${d.id}/overrides/add`, worker, { householdId: g.hh, reason: 'other', markReceived: false })).expect(409);
    expect(again.body.error).toBe('household_in_distribution');
  });

  it('a reversal of a collected event, approved by another manager, makes the family collectable again', async () => {
    const d = await dist();
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const r = await recipientOf(d.id, f.hh);
    const b = body(r.id, f.head);
    const first = await collect(d.id, b).expect(201);
    const eventId = first.body.events[0].id as string;
    const req = await idem(inC(h.post('/api/reversals', worker, { target: 'event', targetId: eventId, reason: 'recorded for the wrong family' }))).expect(201);
    await idem(inC(h.post(`/api/reversals/${req.body.id}/decision`, manager2, { decision: 'approve' }))).expect(201);
    const [rev] = await h.admin<{ collection_id: string; reversal_event_ids: string[]; reason: string }>(`select * from collection_reversals where collection_id = $1`, [b.id]);
    expect(rev).toMatchObject({ reason: 'recorded for the wrong family' });
    expect(rev!.reversal_event_ids).toHaveLength(1);
    expect((await h.admin<{ reversed: boolean }>(`select reversed from collection_events where id = $1`, [b.id]))[0]!.reversed).toBe(true);
    expect((await rows(d.id))[0]!.status).toBe('waiting');
    expect(await counters(d.id)).toBe(0);
    const corrected = await collect(d.id, body(r.id, f.head)).expect(201);
    expect(corrected.body.replay).toBe(false);
    expect((await rows(d.id))[0]!.status).toBe('collected');
    expect(await counters(d.id)).toBe(1);
  });

  it('an override add notifies the Country Managers of the country (ids only), not the actor', async () => {
    const d = await dist();
    const f = await household('Notice', true);
    const res = await inC(h.post(`/api/distributions/${d.id}/overrides/add`, manager, { householdId: f.hh, reason: 'emergency_need', markReceived: false })).expect(201);
    const rows = await h.admin<{ user_id: string; kind: string; payload: Record<string, string> }>(
      `select user_id, kind, payload from staff_notifications where kind = 'override_added' and payload ->> 'recipientId' = $1`, [res.body.recipient.id]);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((n) => Object.keys(n.payload).sort().join() === 'distributionId,recipientId' && n.payload.distributionId === d.id)).toBe(true);
    expect(rows.map((n) => n.user_id)).not.toContain(managerId);
    // a manager sees their own notice in the bell; the actor of this request is not told about their own action
    const seen = (await inC(h.get('/api/notifications', manager2)).expect(200)).body.items as { kind: string }[];
    expect(seen.some((n) => n.kind === 'override_added')).toBe(true);
    const own = (await inC(h.get('/api/notifications', manager)).expect(200)).body.items as { kind: string; payload: { recipientId?: string } }[];
    expect(own.some((n) => n.payload.recipientId === res.body.recipient.id)).toBe(false);
  });

  it('refuses a household with no living head instead of deciding the fund on someone else', async () => {
    const d = await dist();
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id, ref_code`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const kid = await member(hh!.id, 'child', 'Kid');
    await add(d.id, [hh!.id]);
    const res = await collect(d.id, body((await recipientOf(d.id, hh!.id)).id, kid)).expect(422);
    expect(res.body).toMatchObject({ error: 'no_head_of_household', params: { householdRef: hh!.ref_code } });
    expect((await rows(d.id))[0]!.status).toBe('waiting');
  });

  it('a replay of a past collection still returns the first result after the distribution is closed', async () => {
    const d = await dist();
    const f = await household('Amal', true);
    await add(d.id, [f.hh]);
    const b = body((await recipientOf(d.id, f.hh)).id, f.head);
    await collect(d.id, b).expect(201);
    await h.admin(`update distributions set status = 'closed', closed_at = now() where id = $1`, [d.id]);
    expect((await collect(d.id, b).expect(201)).body.replay).toBe(true);
  });

  describe('held trust', () => {
    it('only assigned staff or a Country Manager record collections; the spend is posted with the collection', async () => {
      const d = await dist({ fundRule: 'zakat_only', fundingSource: 'held_trust', staffIds: [assignedId] });
      const f = await held('Amal', '150.00');
      await add(d.id, [f.hh]);
      const r = await recipientOf(d.id, f.hh);
      const refused = await collect(d.id, body(r.id, f.head), worker).expect(403);
      expect(refused.body.error).toBe('staff_not_assigned');
      expect(refused.body.params.distributionRef).toMatch(/^DST-/);
      const b = body(r.id, f.head);
      const ok = await collect(d.id, b, assigned).expect(201);
      expect(ok.body.events[0]).toMatchObject({ fundingSource: 'held_trust', fund: 'zakat' });
      expect(ok.body.events[0].journalId).toBeTruthy();
      const [bal] = await h.admin<{ b: string }>(`select balance_minor::text b from ledger_accounts where person_id = $1 and kind = 'held'`, [f.head]);
      expect(bal!.b).toBe('5000');
    });

    it('a family whose balance was spent since it was added gets 409 insufficient_balance and nothing is written', async () => {
      const a = await dist({ fundRule: 'zakat_only', fundingSource: 'held_trust', staffIds: [assignedId] });
      const b = await dist({ fundRule: 'zakat_only', fundingSource: 'held_trust', staffIds: [assignedId] });
      const f = await held('Amal', '100.00');
      await add(a.id, [f.hh]);
      await add(b.id, [f.hh]);
      await collect(a.id, body((await recipientOf(a.id, f.hh)).id, f.head), assigned).expect(201);
      const rb = await recipientOf(b.id, f.hh);
      const bb = body(rb.id, f.head);
      const res = await collect(b.id, bb, assigned).expect(409);
      expect(res.body).toMatchObject({ error: 'insufficient_balance', params: { names: 'Amal' } });
      expect(await events(bb.id)).toHaveLength(0);
      expect((await h.admin(`select 1 from collection_events where id = $1`, [bb.id]))).toHaveLength(0);
      expect((await rows(b.id))[0]!.status).toBe('waiting');
      expect((await scanLog(b.id)).map((l) => l.result)).toEqual(['insufficient_balance']);
    });

    it('refuses a second collection with held_duplicate_blocked', async () => {
      const d = await dist({ fundRule: 'zakat_only', fundingSource: 'held_trust', staffIds: [assignedId] });
      const f = await held('Amal', '500.00');
      await add(d.id, [f.hh]);
      const r = await recipientOf(d.id, f.hh);
      await collect(d.id, body(r.id, f.head), assigned).expect(201);
      const res = await inC(h.post(`/api/distributions/${d.id}/overrides/duplicate`, manager, { ...body(r.id, f.head), reason: 'handed out twice' })).expect(409);
      expect(res.body.error).toBe('held_duplicate_blocked');
      expect((await h.admin<{ b: string }>(`select balance_minor::text b from ledger_accounts where person_id = $1 and kind = 'held'`, [f.head]))[0]!.b).toBe('40000');
    });
  });
});
