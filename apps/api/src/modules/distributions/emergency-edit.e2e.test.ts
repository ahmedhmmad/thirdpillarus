import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const REASON = 'The hall was closed this morning';

describe('a running distribution: locked, with an emergency edit', () => {
  let h: H;
  let gz: string;
  let worker: Session;
  let manager: Session;
  let admin: Session;
  let programId: string;
  let hall: string;
  let school: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T, c = gz) => r.set('x-country-id', c);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  /** The country's own today, plus `n` days. */
  const day = async (n = 0) => (await h.admin<{ d: string }>(`select to_char((now() at time zone c.time_zone)::date + $2::int, 'YYYY-MM-DD') as d from countries c where c.id = $1`, [gz, n]))[0]!.d;
  const dist = async (o: object = {}) => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status: 'scheduled', date: await day(), locationId: hall, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'USD', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'USD' } }], disclaimerEn: 'a', disclaimerAr: 'ب', ...o,
  }))).expect(201)).body as { id: string; date: string };
  const patch = (id: string, b: object, s = worker) => inC(h.patch(`/api/distributions/${id}`, s, b));
  const emergency = (id: string, b: object, s = manager, c = gz) => inC(h.post(`/api/distributions/${id}/emergency-edit`, s, { reason: REASON, ...b }), c);
  const audits = (id: string) => h.admin<{ reason: string; actor: string; context: Record<string, Record<string, unknown>> }>(
    `select reason, user_id as actor, context from audit_log where action = 'distribution_emergency_edit' and context->>'distributionId' = $1 order by id`, [id]);

  async function collectOne(id: string) {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `EM-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1980-01-01','female') returning id`, [gz, hh!.id]);
    await idem(inC(h.post(`/api/distributions/${id}/recipients`, worker, { ids: [hh!.id] }))).expect(201);
    const [r] = await h.admin<{ id: string }>(`select id from distribution_recipients where distribution_id = $1`, [id]);
    await inC(h.post(`/api/distributions/${id}/collections`, worker, {
      id: randomUUID(), recipientId: r!.id, method: 'manual', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: p!.id, identityChecked: true,
    })).expect(201);
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    const place = async (name: string) => (await inC(h.post('/api/locations', manager, { name, address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id as string;
    hall = await place('Hall');
    school = await place('School');
  });
  afterAll(() => h?.stop());

  it('refuses every ordinary change but the staff list while it runs, for the Country Manager too, and says who can help', async () => {
    const d = await dist();
    for (const [b, s] of [
      [{ title: 'x' }, worker], [{ date: await day(1) }, worker], [{ startTime: '10:00' }, worker], [{ lateUntil: await day(3) }, worker], [{ locationId: school }, worker],
      [{ status: 'cancelled' }, worker], [{ status: 'pending' }, worker], [{ title: 'x', staffIds: [] }, worker], [{ title: 'x' }, manager],
    ] as const) {
      const r = await patch(d.id, b, s).expect(409);
      expect(r.body).toMatchObject({ error: 'distribution_live', params: { needsPermission: 'approve_overrides' } });
      expect(r.body.message).toMatch(/Country Manager or a System Admin/);
    }
    await patch(d.id, { staffIds: [] }).expect(200);
    expect((await inC(h.get(`/api/distributions/${d.id}`, worker)).expect(200)).body).toMatchObject({ title: 'Cash', status: 'scheduled', live: true, date: d.date });
  });

  it('is locked through the late-collection days as well, and open before the day', async () => {
    const late = await dist({ date: await day(-1), lateUntil: await day(1) });
    expect((await patch(late.id, { title: 'x' }).expect(409)).body.error).toBe('distribution_live');
    const ahead = await dist({ date: await day(1) });
    await patch(ahead.id, { title: 'Tomorrow' }).expect(200);
    const r = await emergency(ahead.id, { title: 'x' }).expect(409);
    expect(r.body.error).toBe('emergency_not_live');
  });

  it('lets a Country Manager change the place, the times and the last day with a reason, and records who, why, before and after', async () => {
    const d = await dist();
    const until = await day(2);
    const r = await emergency(d.id, { locationId: school, startTime: '11:00', endTime: '16:00', lateUntil: until }).expect(200);
    expect(r.body).toMatchObject({ status: 'scheduled', live: true, date: d.date, lateUntil: until, startTime: '11:00', endTime: '16:00', locationName: 'School' });
    const log = await audits(d.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      reason: REASON,
      context: { countryId: gz, before: { locationName: 'Hall', lateUntil: null, startTime: null }, after: { locationName: 'School', lateUntil: until, startTime: '11:00' } },
    });
    expect(log[0]!.actor).toBeTruthy();
    // null takes the late date away; what is not named stays
    const back = await emergency(d.id, { lateUntil: null, endTime: null }).expect(200);
    expect(back.body).toMatchObject({ lateUntil: null, startTime: '11:00', endTime: null, locationName: 'School' });
  });

  it('lets a System Admin make it, but nobody without the approval permission, and not in another country', async () => {
    const d = await dist();
    await emergency(d.id, { title: 'By the admin' }, admin).expect(200);
    await emergency(d.id, { title: 'x' }, worker).expect(403);
    const wb = h.country('WB');
    const wbManager = await h.login(await h.newUser([[wb, 'country_manager']]));
    await emergency(d.id, { title: 'x' }, wbManager, wb).expect(404);
    await emergency(d.id, { title: 'x' }, wbManager).expect(403);
    expect(await audits(d.id)).toHaveLength(1);
  });

  it('needs a reason and a change; cancelling stands alone', async () => {
    const d = await dist();
    for (const b of [{}, { title: 'x', reason: 'short' }, { cancel: true, title: 'x' }, { items: [] }, { status: 'closed' }]) await emergency(d.id, b).expect(422);
    expect(await audits(d.id)).toHaveLength(0);
  });

  it('moves the date or cancels while nothing was handed over, and never ends before today', async () => {
    const d = await dist();
    const past = await emergency(d.id, { date: await day(-1) }).expect(422);
    expect(past.body).toMatchObject({ error: 'emergency_date_past', params: { minDate: d.date } });
    await emergency(d.id, { date: await day(3), lateUntil: await day(2) }).expect(422);
    expect((await emergency(d.id, { date: await day(3) }).expect(200)).body).toMatchObject({ date: await day(3), live: false, status: 'scheduled' });
    const c = await dist();
    expect((await emergency(c.id, { cancel: true }).expect(200)).body).toMatchObject({ status: 'cancelled', live: false });
    expect((await audits(c.id))[0]!.context).toMatchObject({ before: { status: 'scheduled' }, after: { status: 'cancelled' } });
    expect((await emergency(c.id, { title: 'x' }).expect(409)).body.error).toBe('distribution_cancelled');
  });

  it('after a handover keeps the date and cannot be cancelled, but can get more days and another place', async () => {
    const d = await dist();
    await collectOne(d.id);
    expect((await emergency(d.id, { date: await day(1) }).expect(409)).body).toMatchObject({ error: 'date_fixed_collected', params: { date: d.date } });
    expect((await emergency(d.id, { cancel: true }).expect(409)).body.error).toBe('cancel_collected');
    await emergency(d.id, { date: d.date, lateUntil: await day(1), locationId: school }).expect(200);
    // the same once its days are over, when the ordinary edit is open again
    await h.admin(`update distributions set date = date - 5, late_until = null where id = $1`, [d.id]);
    expect((await patch(d.id, { date: await day(1) }).expect(409)).body.error).toBe('date_fixed_collected');
    for (const status of ['cancelled', 'pending']) expect((await patch(d.id, { status }).expect(409)).body.error).toBe('cancel_collected');
    await patch(d.id, { status: 'scheduled', date: await day(-5), title: 'Renamed' }).expect(200);
  });

  it('a pending distribution that already has a handover (from a phone) can still be scheduled', async () => {
    const d = await dist({ date: await day(1) });
    await h.admin(`update distributions set date = date - 1 where id = $1`, [d.id]);
    await collectOne(d.id);
    await h.admin(`update distributions set status = 'pending' where id = $1`, [d.id]);
    expect((await patch(d.id, { status: 'cancelled' }).expect(409)).body.error).toBe('cancel_collected');
    expect((await patch(d.id, { status: 'scheduled' }).expect(200)).body).toMatchObject({ status: 'scheduled', live: true });
  });

  it('refuses an inactive place', async () => {
    const d = await dist();
    const [l] = await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url, active) values ($1,'Old','x','https://maps.google.com/?q=1,2',false) returning id`, [gz]);
    expect((await emergency(d.id, { locationId: l!.id }).expect(422)).body.error).toBe('location_inactive');
  });
});
