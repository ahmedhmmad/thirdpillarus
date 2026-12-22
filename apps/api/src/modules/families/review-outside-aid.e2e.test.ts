import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

/** The yearly outside aid review: what the queue shows, and "Reviewed · no changes". */
describe('outside aid review', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let workerId: string;
  let sysAdmin: Session;
  let viewer: Session;
  let egMgr: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const list = async (s: Session, qs = '?kind=outside_aid') => (await inGz(h.get(`/api/review${qs}`, s)).expect(200)).body.items as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const reviewed = (s: Session, id: string) => inGz(h.post(`/api/review/${id}/outside-aid`, s, {})).set('Idempotency-Key', randomUUID());
  const gazaDay = async (plus = 0) => (await h.admin<{ d: string }>(`select to_char((now() at time zone time_zone)::date + $1::int, 'YYYY-MM-DD') as d from countries where code = 'GZ'`, [plus]))[0]!.d;
  const seed = async (reviewedOn: string | null) => {
    const [x] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, intake_source, preferred_language, approved_at, outside_aid_reviewed_on) values ($1,'active','staff','ar', now() - interval '2 years', $2) returning id`, [gz, reviewedOn]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Mariam')`, [gz, x!.id]);
    const [i] = await h.admin<{ id: string }>(`insert into review_items (country_id, kind, household_id) values ($1,'outside_aid',$2) returning id`, [gz, x!.id]);
    return { householdId: x!.id, itemId: i!.id };
  };
  const reviewedOnOf = async (id: string) => (await h.admin<{ d: string | null }>(`select to_char(outside_aid_reviewed_on, 'YYYY-MM-DD') as d from households where id = $1`, [id]))[0]!.d;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const w = await h.newUser([[gz, 'case_worker']]);
    workerId = w.id;
    worker = await h.login(w);
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    egMgr = await h.login(await h.newUser([[eg, 'country_manager']]));
  });
  afterAll(() => h?.stop());

  it('shows the last review, the due date and what the family receives now', async () => {
    const last = await gazaDay(-355);
    const s = await seed(last);
    const today = await gazaDay();
    await h.admin(`insert into outside_aid_entries (country_id, household_id, organisation, aid_type, from_date, to_date) values
      ($1,$2,'Zakat committee','Food parcels','2025-01-01',null), ($1,$2,'Old charity','Cash','2024-01-01','2024-06-01')`, [gz, s.householdId]);
    const item = (await list(worker)).find((i) => i.id === s.itemId)!;
    const [due] = await h.admin<{ d: string; n: number }>(`select to_char(($1::date + interval '12 months')::date, 'YYYY-MM-DD') as d, ($1::date + interval '12 months')::date - $2::date as n`, [last, today]);
    expect(item.outsideAid).toEqual({ reviewedOn: last, dueOn: due!.d, days: due!.n, current: [{ organisation: 'Zakat committee', aidType: 'Food parcels' }] });
    const counts = (await inGz(h.get('/api/review/counts', worker)).expect(200)).body;
    expect(counts.kinds.outside_aid).toBeGreaterThan(0);
  });

  it('saving a change in outside aid leaves the item open', async () => {
    const s = await seed(null);
    await inGz(h.post(`/api/households/${s.householdId}/outside-aid`, worker, { organisation: 'Charity', aidType: 'Cash', fromDate: '2026-01-01' })).expect(201);
    expect((await list(worker)).some((i) => i.id === s.itemId)).toBe(true);
    expect(await reviewedOnOf(s.householdId)).toBeNull();
  });

  it('"Reviewed" closes the item and sets today, on the country calendar; it shows in Completed reviews', async () => {
    const s = await seed(null);
    await reviewed(worker, s.itemId).expect(201);
    expect(await reviewedOnOf(s.householdId)).toBe(await gazaDay());
    const done = (await list(worker, '?view=done&kind=outside_aid')).find((i) => i.id === s.itemId)!;
    expect(done).toMatchObject({ status: 'done', decidedBy: workerId, decision: { reviewed: true } });
    expect((await reviewed(worker, s.itemId).expect(409)).body.error).toBe('already_decided');
  });

  it('is refused to a reader of the records, to a System Admin and to another country', async () => {
    const s = await seed(null);
    for (const x of [viewer, sysAdmin]) expect((await reviewed(x, s.itemId).expect(403)).body).toMatchObject({ error: 'permission_denied' });
    await h.post(`/api/review/${s.itemId}/outside-aid`, egMgr, {}).set('x-country-id', eg).set('Idempotency-Key', randomUUID()).expect(404);
    expect(await reviewedOnOf(s.householdId)).toBeNull();
  });
});
