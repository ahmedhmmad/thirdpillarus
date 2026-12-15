import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

/** Review Focus 1: parallel collections of one recipient. */
describe('collections under concurrency', () => {
  let h: H;
  let gz: string;
  let today: string;
  let a: Session;
  let b: Session;
  let m2: Session;
  let d: { id: string };
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);

  async function family(name: string): Promise<{ hh: string; head: string; recipient: string }> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1990-01-01','female') returning id`, [gz, hh!.id, name]);
    await inC(h.post(`/api/distributions/${d.id}/recipients`, a, { ids: [hh!.id] }).set('Idempotency-Key', randomUUID())).expect(201);
    const rows = (await inC(h.get(`/api/distributions/${d.id}/recipients`, a)).expect(200)).body.items as { id: string; householdId: string }[];
    return { hh: hh!.id, head: p!.id, recipient: rows.find((r) => r.householdId === hh!.id)!.id };
  }
  const collect = (s: Session, recipient: string, head: string, id = randomUUID()) =>
    inC(h.post(`/api/distributions/${d.id}/collections`, s, {
      id, recipientId: recipient, method: 'scan', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: head, identityChecked: true,
    }));

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    a = await h.login(await h.newUser([[gz, 'case_worker']]));
    b = await h.login(await h.newUser([[gz, 'case_worker']]));
    const m = await h.login(await h.newUser([[gz, 'country_manager']]));
    m2 = await h.login(await h.newUser([[gz, 'country_manager']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, gz]);
    const loc = (await inC(h.post('/api/locations', m, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
    d = (await inC(h.post('/api/distributions', a, {
      programId: p!.id, title: 'Cash', status: 'scheduled', date: today, locationId: loc, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household', currency: 'ILS',
      items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }, { kind: 'food_parcel', money: { amount: '30.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب',
    }).set('Idempotency-Key', randomUUID())).expect(201)).body;
  });
  afterAll(() => h?.stop());

  it('two parallel collections with different ids for one recipient give exactly one 201 and one 409 carrying the first collection', async () => {
    const f = await family('Amal');
    const res = await Promise.all([collect(a, f.recipient, f.head), collect(b, f.recipient, f.head)]);
    const codes = res.map((r) => r.status).sort();
    expect(codes).toEqual([201, 409]);
    const won = res.find((r) => r.status === 201)!;
    const lost = res.find((r) => r.status === 409)!;
    expect(lost.body.error).toBe('already_collected');
    expect(lost.body.params).toMatchObject({ at: won.body.collection.receivedAt, stationName: 'Main station' });
    expect(lost.body.params.staffName).toMatch(/^User \d+$/);
    // one set of events (two items), one counted recipient
    const events = await h.admin(`select 1 from assistance_events where household_id = $1 and source = 'distribution'`, [f.hh]);
    expect(events).toHaveLength(2);
    expect(await h.admin(`select 1 from collection_events where recipient_id = $1`, [f.recipient])).toHaveLength(1);
  });

  it('many parallel collections of one recipient still give exactly one winner', async () => {
    const f = await family('Basma');
    const res = await Promise.all(Array.from({ length: 6 }, (_, i) => collect(i % 2 ? a : b, f.recipient, f.head)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409).every((r) => r.body.error === 'already_collected')).toBe(true);
    expect(await h.admin(`select 1 from assistance_events where household_id = $1 and source = 'distribution'`, [f.hh])).toHaveLength(2);
  });

  it('parallel requests with the same collection id create one collection; the rest replay it', async () => {
    const f = await family('Carmel');
    const id = randomUUID();
    const res = await Promise.all([collect(a, f.recipient, f.head, id), collect(b, f.recipient, f.head, id), collect(a, f.recipient, f.head, id)]);
    expect(res.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(res.filter((r) => r.body.replay === false)).toHaveLength(1);
    expect(await h.admin(`select 1 from collection_events where id = $1`, [id])).toHaveLength(1);
    expect(await h.admin(`select 1 from assistance_events where collection_id = $1`, [id])).toHaveLength(2);
  });

  it('parallel collections of different recipients all succeed and the counter adds up', async () => {
    const fs = await Promise.all(['D1', 'D2', 'D3', 'D4'].map(family));
    const before = (await h.admin<{ n: number }>(`select recipients_collected n from distributions where id = $1`, [d.id]))[0]!.n;
    const res = await Promise.all(fs.map((f, i) => collect(i % 2 ? a : b, f.recipient, f.head)));
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect((await h.admin<{ n: number }>(`select recipients_collected n from distributions where id = $1`, [d.id]))[0]!.n).toBe(before + 4);
  });

  it('a collection and the approval of a reversal on the same recipient never deadlock (no 500)', async () => {
    for (let i = 0; i < 12; i++) {
      const f = await family(`Rev${i}`);
      const first = await collect(a, f.recipient, f.head).expect(201);
      const req = await inC(h.post('/api/reversals', a, { target: 'event', targetId: first.body.events[0].id, reason: 'recorded for the wrong family' }).set('Idempotency-Key', randomUUID())).expect(201);
      const [decision, again] = await Promise.all([
        inC(h.post(`/api/reversals/${req.body.id}/decision`, m2, { decision: 'approve' }).set('Idempotency-Key', randomUUID())),
        collect(b, f.recipient, f.head),
      ]);
      expect(decision.status, JSON.stringify(decision.body)).toBe(201);
      // the collection either lost to the first one (409) or won after the reversal (201); never a database deadlock
      expect([201, 409], JSON.stringify(again.body)).toContain(again.status);
      if (again.status === 409) expect(again.body.error).toBe('already_collected');
    }
  });
});
