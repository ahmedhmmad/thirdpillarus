import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Item = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** "Call needed": the family's next distribution, and the record of each call. */
describe('call log', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let viewer: Session;
  let sysAdmin: Session;
  let egMgr: Session;
  let programId: string;
  let locationId: string;
  const NOTE = 'Her son answered and will tell her tonight';
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const find = async (s: Session, id: string, view = 'open') => ((await inGz(h.get(`/api/review?view=${view}&kind=message_problem`, s)).expect(200)).body.items as Item[]).find((i) => i.id === id);
  const call = (s: Session, id: string, body: object) => inGz(h.post(`/api/review/${id}/calls`, s, body)).set('Idempotency-Key', randomUUID());
  const day = async (plus: number) => (await h.admin<{ d: string }>(`select to_char((now() at time zone time_zone)::date + $1::int, 'YYYY-MM-DD') as d from countries where code = 'GZ'`, [plus]))[0]!.d;
  const seed = async () => {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, approved_at) values ($1,'active','staff','ar', now()) returning id`, [gz]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Dalia')`, [gz, x!.id]);
    const [i] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'message_problem',$2) returning id`, [gz, x!.id]);
    return { householdId: x!.id, itemId: i!.id };
  };
  const distribution = async (householdId: string, o: { title: string; on: string; status?: string; late?: string; recipient?: string }) => {
    const [d] = await h.admin<{ id: string }>(
      `insert into distributions (country_id, ref_code, program_id, title, status, date, start_time, end_time, late_until, location_id, fund_rule, currency)
       values ($1,$2,$3,$4,$5,$6,'09:00','15:00',$7,$8,'zakat_and_sadaqah','USD') returning id`,
      [gz, `T-${randomUUID()}`, programId, o.title, o.status ?? 'scheduled', o.on, o.late ?? null, locationId]);
    const [s] = await h.admin<{ id: string }>(`select id from distribution_stations where distribution_id = $1 order by position limit 1`, [d!.id]);
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id, station_id, status) values ($1,$2,$3,$4,$5)`, [gz, d!.id, householdId, s!.id, o.recipient ?? 'waiting']);
  };

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    egMgr = await h.login(await h.newUser([[eg, 'country_manager']]));
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('calls','طرود','Parcels') returning id`))[0]!.id;
    locationId = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Community centre','Block 4, Deir al-Balah','https://maps.google.com/?q=1,1') returning id`, [gz]))[0]!.id;
  });
  afterAll(() => h?.stop());

  it('shows the next distribution the family still has to collect from', async () => {
    const s = await seed();
    await distribution(s.householdId, { title: 'Later', on: await day(20) });
    await distribution(s.householdId, { title: 'Winter food parcels', on: await day(-1), late: await day(6) }); // its late collection is still open
    await distribution(s.householdId, { title: 'Over', on: await day(-9), late: await day(-2) });
    await distribution(s.householdId, { title: 'Not approved', on: await day(1), status: 'pending' });
    await distribution(s.householdId, { title: 'Collected', on: await day(0), recipient: 'collected' });
    expect((await find(worker, s.itemId))!.nextDistribution).toEqual({
      title: 'Winter food parcels', date: await day(-1), startTime: '09:00', endTime: '15:00', lateUntil: await day(6), place: 'Community centre', address: 'Block 4, Deir al-Balah',
    });
    expect((await find(worker, (await seed()).itemId))!.nextDistribution).toBeNull();
  });

  it('not reached keeps the item open and lists the attempt; reached closes it', async () => {
    const s = await seed();
    expect((await call(worker, s.itemId, { reached: false, note: NOTE }).expect(201)).body).toEqual({ id: s.itemId, status: 'open' });
    await call(worker, s.itemId, { reached: false }).expect(201);
    const item = (await find(worker, s.itemId))!;
    expect(item.calls.map((c: Item) => [c.reached, c.note])).toEqual([[false, null], [false, NOTE]]); // newest first
    expect(item.calls[0].by).toBeTruthy();
    expect((await call(worker, s.itemId, { reached: true, note: NOTE }).expect(201)).body).toEqual({ id: s.itemId, status: 'done' });
    expect(await find(worker, s.itemId)).toBeUndefined();
    expect(await find(worker, s.itemId, 'done')).toMatchObject({ status: 'done', decision: { call: 'reached' } });
    expect((await call(worker, s.itemId, { reached: true }).expect(409)).body.error).toBe('message_problem_not_open');
  });

  it('the note reaches no audit row, message or review decision', async () => {
    const s = await seed();
    await call(worker, s.itemId, { reached: true, note: NOTE }).expect(201);
    const logged = await h.admin<{ t: string }>(`select audit_log::text as t from audit_log where context::text like '%call_logs%' or audit_log::text like '%call_logs%'`);
    expect(logged.length).toBeGreaterThan(0);
    for (const t of ['audit_log', 'outbox_messages', 'review_items']) {
      expect((await h.admin<{ n: number }>(`select count(*)::int as n from ${t} x where x::text like $1`, [`%${NOTE}%`]))[0]!.n, t).toBe(0);
    }
  });

  it('a wrong kind and an empty body are refused', async () => {
    const s = await seed();
    const [aid] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'outside_aid',$2) returning id`, [gz, s.householdId]);
    expect((await call(worker, aid!.id, { reached: true }).expect(422)).body.error).toBe('wrong_kind');
    await call(worker, s.itemId, {}).expect(422);
    await call(worker, s.itemId, { reached: true, note: 'x'.repeat(501) }).expect(422);
  });

  it('needs records_edit in the family\'s country', async () => {
    const s = await seed();
    for (const x of [viewer, sysAdmin]) expect((await call(x, s.itemId, { reached: true }).expect(403)).body).toMatchObject({ error: 'permission_denied' });
    await h.post(`/api/review/${s.itemId}/calls`, egMgr, { reached: true }).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(404);
    expect((await h.admin(`select 1 from call_logs where review_item_id = $1`, [s.itemId])).length).toBe(0);
  });
});
