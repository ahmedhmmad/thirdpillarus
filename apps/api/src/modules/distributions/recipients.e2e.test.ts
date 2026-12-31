import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('distribution recipients', () => {
  let h: H;
  let gz: string;
  let worker: Session;
  let manager: Session;
  let finance: Session;
  let managerId: string;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: '2026-12-20', locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as { id: string; stations: { id: string }[] };
  const add = (d: string, ids: string[], s: Session = worker) => idem(inC(h.post(`/api/distributions/${d}/recipients`, s, { ids })));
  const list = (d: string, q = '') => inC(h.get(`/api/distributions/${d}/recipients${q}`, worker));

  async function member(hh: string, role: string, name: string): Promise<string> {
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$4,'2015-01-01','female') returning id`, [gz, hh, role, name]);
    return p!.id;
  }
  async function household(name: string, eligible: boolean): Promise<{ hh: string; head: string; ref: string }> {
    const [hh] = await h.admin<{ id: string; ref_code: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id, ref_code`,
      [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const head = await member(hh!.id, 'head', name);
    if (eligible) await determination(head, 'eligible');
    return { hh: hh!.id, head, ref: hh!.ref_code };
  }
  async function determination(personId: string, status: string): Promise<void> {
    const [a] = await h.admin<{ id: string }>(
      `insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,$3,'{x}','intake') returning id`, [gz, personId, status]);
    await h.admin(
      `insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
       values ($1,$2,$3, ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $4)`, [gz, personId, status, a!.id]);
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const cm = await h.newUser([[gz, 'country_manager']]);
    managerId = cm.id;
    manager = await h.login(cm);
    finance = await h.login(await h.newUser([[gz, 'finance']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('under Zakat only an ineligible household is refused by id and the eligible ones are still added', async () => {
    const d = await dist({ fundRule: 'zakat_only' });
    const a = await household('Amal', true), b = await household('Basma', true), c = await household('Carmel', false);
    const res = await add(d.id, [a.hh, b.hh, c.hh]).expect(201);
    expect(res.body.added).toBe(2);
    expect(res.body.refused).toHaveLength(1);
    expect(res.body.refused[0]).toMatchObject({ id: c.hh, error: 'not_eligible_for_fund', params: { names: 'Carmel' } });
    expect(res.body.refused[0].message).toBeTruthy();
    const rows = (await list(d.id).expect(200)).body.items;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: 'waiting', via: 'listed', fund: 'zakat', size: 1 });
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body).toMatchObject({ recipientsTotal: 2, recipientsCollected: 0 });
  });

  it('lists only approved families enrolled in the program: not enrolled or not approved is refused by id', async () => {
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'شهري','Monthly',false) returning id`, [`M-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, gz]);
    const d = await dist({ programId: p!.id });
    const enrolled = await household('Enrolled', false), outside = await household('Outside', false), pending = await household('Pending', false);
    for (const x of [enrolled, pending]) {
      await h.admin(`insert into enrollments (country_id, household_id, program_id, status, started_on) values ($1,$2,$3,'active','2026-01-05')`, [gz, x.hh, p!.id]);
    }
    await h.admin(`update households set status = 'pending_review' where id = $1`, [pending.hh]);
    const res = await add(d.id, [enrolled.hh, outside.hh, pending.hh]).expect(201);
    expect(res.body.added).toBe(1);
    const why = Object.fromEntries(res.body.refused.map((r: { id: string; error: string }) => [r.id, r.error]));
    expect(why).toEqual({ [outside.hh]: 'not_enrolled_in_program', [pending.hh]: 'household_inactive' });
    expect(res.body.refused.find((r: { id: string }) => r.id === outside.hh).params).toMatchObject({ names: 'Outside', programName: 'Monthly' });
  });

  it('one family can get its own cash amount: when added, and until the distribution is scheduled', async () => {
    const d = await dist({ status: 'pending' });
    const [a, b] = [await household('Own', false), await household('Same', false)];
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [a.hh, b.hh], amounts: { [a.hh]: '150' } }))).expect(201);
    const rows = async () => Object.fromEntries(((await list(d.id).expect(200)).body.items as { id: string; householdId: string; amount: string | null }[]).map((r) => [r.householdId, r]));
    const [ra, rb] = [(await rows())[a.hh]!, (await rows())[b.hh]!];
    expect([ra.amount, rb.amount]).toEqual(['150.00', null]);
    const set = (rid: string, amount: string | null) => inC(h.put(`/api/distributions/${d.id}/recipients/${rid}/amount`, worker, { amount }));
    expect((await set(rb.id, '200.50').expect(200)).body.amount).toBe('200.50');
    // the totals count each family's own amount: 150 + 200.50
    const totals = async () => (await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body;
    expect(await totals()).toMatchObject({ listedValue: { amount: '350.50' }, givenValue: { amount: '0.00' }, ownAmounts: true });
    expect((await set(ra.id, null).expect(200)).body.amount).toBeNull();
    expect(await totals()).toMatchObject({ listedValue: { amount: '300.50' }, ownAmounts: true });
    await set(ra.id, '0').expect(422);
    // the family's own page shows what it will get
    const own = (await inC(h.get(`/api/households/${b.hh}/distributions`, worker)).expect(200)).body;
    expect((Array.isArray(own) ? own : own.items)[0].items[0].money.amount).toBe('200.50');
    await inC(h.patch(`/api/distributions/${d.id}`, worker, { status: 'scheduled' })).expect(200);
    const no = await set(rb.id, '10').expect(409);
    expect(no.body).toMatchObject({ error: 'amount_fixed', message: expect.stringContaining('add it again') });
    // taken off and added again with another amount
    await inC(h.del(`/api/distributions/${d.id}/recipients/${rb.id}`, worker)).expect(200);
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [b.hh], amounts: { [b.hh]: '75' } }))).expect(201);
    expect((await rows())[b.hh]!.amount).toBe('75.00');
    const food = await dist({ status: 'pending', items: [{ kind: 'food_parcel', money: { amount: '20.00', currency: 'ILS' } }] });
    expect((await idem(inC(h.post(`/api/distributions/${food.id}/recipients`, worker, { ids: [a.hh], amounts: { [a.hh]: '5' } }))).expect(422)).body.error).toBe('amount_needs_cash');
  });

  it('under Zakat & Sadaqah the same household is added and its row shows sadaqah', async () => {
    const d = await dist();
    const c = await household('Carmel', false);
    const res = await add(d.id, [c.hh]).expect(201);
    expect(res.body).toMatchObject({ added: 1, refused: [] });
    const [row] = (await list(d.id).expect(200)).body.items;
    expect(row).toMatchObject({ householdId: c.hh, householdRef: c.ref, name: 'Carmel', fund: 'sadaqah', stationId: d.stations[0]!.id });
  });

  it('a person distribution takes child ids and shows each child its own fund', async () => {
    const d = await dist({ unit: 'person', fundRule: 'zakat_only' });
    const g = await household('Guardian', true);
    const kid1 = await member(g.hh, 'child', 'Kid One');
    const kid2 = await member(g.hh, 'child', 'Kid Two');
    await determination(kid1, 'eligible');
    await determination(kid2, 'not_eligible_nisab');
    const res = await add(d.id, [kid1, kid2]).expect(201);
    expect(res.body.added).toBe(1);
    expect(res.body.refused).toEqual([expect.objectContaining({ id: kid2, error: 'not_eligible_for_fund', params: { names: 'Kid Two' } })]);
    const both = await dist({ unit: 'person' });
    await add(both.id, [kid1, kid2]).expect(201);
    const rows = (await list(both.id).expect(200)).body.items as { name: string; fund: string; personId: string }[];
    expect(Object.fromEntries(rows.map((r) => [r.name, r.fund]))).toEqual({ 'Kid One': 'zakat', 'Kid Two': 'sadaqah' });
    // a household id on a person distribution is refused as unknown
    await add(both.id, [g.hh]).expect(404);
  });

  it('a collected row names the handover and the photos and documents that arrived, to records holders only', async () => {
    const [{ d: date }] = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`)) as [{ d: string }];
    const d = await dist({ date });
    const f = await household('Photo', false);
    await add(d.id, [f.hh]).expect(201);
    const [waiting] = (await list(d.id).expect(200)).body.items;
    expect(waiting.collection).toBeNull();
    const id = randomUUID();
    await inC(h.post(`/api/distributions/${d.id}/collections`, worker, {
      id, recipientId: waiting.id, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true,
      files: ['signature', 'family_photo', 'document'].map((kind) => ({ kind, sha256: 'a'.repeat(64), size: 10 })),
    })).expect(201);
    expect((await list(d.id).expect(200)).body.items[0].collection).toMatchObject({ id, attachments: [] });
    await h.admin(`update collection_files set uploaded_at = now() where collection_id = $1 and kind <> 'document'`, [id]);
    const row = (await list(d.id).expect(200)).body.items[0];
    expect(row.collection).toMatchObject({ id, attachments: ['family_photo'] });
    expect(JSON.stringify(row)).not.toMatch(/memory:|collections%2F/);

    const blind = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'records','revoke')`, [blind.id, gz]);
    const hidden = (await inC(h.get(`/api/distributions/${d.id}/recipients`, await h.login(blind))).expect(200)).body.items[0];
    expect(Object.keys(hidden.collection).sort()).toEqual(['collectedByName', 'eventIds', 'late', 'receivedAt']);
  });

  it('a held-trust distribution refuses a household with no wakalah and one with too little held balance', async () => {
    const d = await dist({ fundRule: 'zakat_only', fundingSource: 'held_trust', staffIds: [managerId] });
    const none = await household('NoWakalah', true);
    const poor = await household('Poor', true);
    const rich = await household('Rich', true);
    for (const x of [poor, rich]) {
      await h.admin(
        `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, wording_version, consent_method, staff_user_id, valid_from)
         values ($1,$2,$2,false,'{orphan}','v1','signature',gen_random_uuid(),'2020-01-01')`, [gz, x.head]);
    }
    const receipt = (personId: string, amount: string) => idem(inC(h.post('/api/ledger/receipts', finance, {
      personId, money: { amount, currency: 'ILS' }, donorRef: 'D-1', receivedOn: '2026-11-01', scope: 'orphan' }))).expect(201);
    await receipt(poor.head, '40.00');
    await receipt(rich.head, '150.00');
    const res = await add(d.id, [none.hh, poor.hh, rich.hh]).expect(201);
    expect(res.body.added).toBe(1);
    const byId = Object.fromEntries(res.body.refused.map((r: { id: string; error: string }) => [r.id, r.error]));
    expect(byId).toEqual({ [none.hh]: 'no_wakalah_for_distribution', [poor.hh]: 'insufficient_balance' });
    const [row] = (await list(d.id).expect(200)).body.items;
    expect(row).toMatchObject({ householdId: rich.hh, heldBalance: '150.00', collection: null, deniedReason: null, collectors: [expect.objectContaining({ id: rich.head, role: 'head' })] });
  });

  it('adding the same household twice is 409 household_in_distribution, and removing then re-adding works', async () => {
    const d = await dist();
    const a = await household('Amal', true);
    await add(d.id, [a.hh]).expect(201);
    const res = await add(d.id, [a.hh]).expect(409);
    expect(res.body).toMatchObject({ error: 'household_in_distribution', params: { householdRef: a.ref } });
    const [row] = (await list(d.id).expect(200)).body.items;
    await inC(h.del(`/api/distributions/${d.id}/recipients/${row.id}`, worker)).expect(200);
    expect((await list(d.id).expect(200)).body.items).toHaveLength(0);
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body.recipientsTotal).toBe(0);
    await add(d.id, [a.hh]).expect(201);
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body.recipientsTotal).toBe(1);
  });

  it('adds the new families of a mixed batch and refuses the already listed one per id', async () => {
    const d = await dist();
    const a = await household('Amal', true), b = await household('Basma', true);
    await add(d.id, [a.hh]).expect(201);
    const res = await add(d.id, [a.hh, b.hh]).expect(201);
    expect(res.body.added).toBe(1);
    expect(res.body.refused).toEqual([expect.objectContaining({ id: a.hh, error: 'household_in_distribution', params: { householdRef: a.ref } })]);
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body.recipientsTotal).toBe(2);
  });

  it('refuses a deceased person on a person distribution', async () => {
    const d = await dist({ unit: 'person' });
    const g = await household('Guardian', true);
    const kid = await member(g.hh, 'child', 'Gone Child');
    await h.admin(`update persons set deceased = true where id = $1`, [kid]);
    const res = await add(d.id, [kid]).expect(201);
    expect(res.body.added).toBe(0);
    expect(res.body.refused).toEqual([expect.objectContaining({ id: kid, error: 'person_deceased', params: { names: 'Gone Child' } })]);
  });

  it('removes a waiting recipient only, and refuses changes after close', async () => {
    const d = await dist();
    const a = await household('Amal', true);
    await add(d.id, [a.hh]).expect(201);
    const [row] = (await list(d.id).expect(200)).body.items;
    await h.admin(`update distribution_recipients set status = 'collected' where id = $1`, [row.id]);
    const res = await inC(h.del(`/api/distributions/${d.id}/recipients/${row.id}`, worker)).expect(409);
    expect(res.body).toMatchObject({ error: 'recipient_not_waiting', params: { status: 'collected' } });
    await h.admin(`update distributions set status = 'closed', closed_at = now() where id = $1`, [d.id]);
    const b = await household('Basma', true);
    expect((await add(d.id, [b.hh]).expect(409)).body.error).toBe('distribution_closed');
  });

  it('assigns recipients to a station, filters the list by status, station and search, and pages by keyset', async () => {
    const d = await dist();
    const station = (await idem(inC(h.post(`/api/distributions/${d.id}/stations`, worker, { name: 'Gate 2' }))).expect(201)).body;
    const hs = [await household('Alpha', true), await household('Beta', true), await household('Gamma', true)];
    await add(d.id, hs.map((x) => x.hh)).expect(201);
    const rows = (await list(d.id).expect(200)).body.items as { id: string; householdId: string }[];
    const beta = rows.find((r) => r.householdId === hs[1]!.hh)!;
    await inC(h.post(`/api/distributions/${d.id}/recipients/station`, worker, { recipientIds: [beta.id], stationId: station.id })).expect(201);
    const at = (await list(d.id, `?stationId=${station.id}`).expect(200)).body.items;
    expect(at).toHaveLength(1);
    expect(at[0]).toMatchObject({ householdId: hs[1]!.hh, stationName: 'Gate 2' });
    expect((await list(d.id, '?q=gamm').expect(200)).body.items).toHaveLength(1);
    expect((await list(d.id, '?status=collected').expect(200)).body.items).toHaveLength(0);
    const p1 = (await list(d.id, '?limit=2').expect(200)).body;
    expect(p1.items).toHaveLength(2);
    const p2 = (await list(d.id, `?limit=2&cursor=${p1.nextCursor}`).expect(200)).body;
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    await inC(h.post(`/api/distributions/${d.id}/recipients/station`, worker, { recipientIds: [beta.id], stationId: randomUUID() })).expect(404);
  });
});
