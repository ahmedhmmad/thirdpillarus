import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type User = Awaited<ReturnType<H['newUser']>>;
type Pick = { id: string; from: string | null };

/** The case worker says who follows a family up: assigned by a Country Manager or System Admin, never a limit on who sees the family, never `created_by`. */
describe('case worker of a family', () => {
  let h: H;
  let gz: string, eg: string;
  let admin: Session, mgr: Session, mgr2: Session, cw: Session, viewer: Session;
  let mgrU: User, mgr2U: User, cwU: User, cw2U: User, viewerU: User, egU: User;
  let program: string;
  let seq = 0;

  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const assign = (s: Session, body: object) => inGz(h.post('/api/households/case-worker', s, body));
  const give = (s: Session, to: string | null, families: Pick[]) => assign(s, { caseWorkerId: to, families });
  const nameOf = async (id: string) => (await h.admin<{ name_en: string }>(`select name_en from users where id = $1`, [id]))[0]!.name_en;

  async function family(o: { country?: string; worker?: string | null; createdBy?: string; name?: string; createdAt?: string } = {}) {
    const country = o.country ?? gz;
    const [x] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, case_worker_id, created_by, created_at)
       values ($1,'pending_review','two_parents','staff','ar',$2,$3,coalesce($4::timestamptz, now())) returning id`,
      [country, o.worker ?? null, o.createdBy ?? null, o.createdAt ?? null]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1980-01-01','male')`,
      [country, x!.id, o.name ?? `Family ${String(++seq).padStart(3, '0')}`]);
    return x!.id;
  }
  const application = async (household: string) => (await h.admin<{ id: string }>(
    `insert into review_items (country_id, kind, household_id) values ($1,'application',$2) returning id`, [gz, household]))[0]!.id;
  const row = async (id: string) => (await h.admin<{ case_worker_id: string | null; created_by: string | null }>(`select case_worker_id, created_by from households where id = $1`, [id]))[0]!;
  const workers = async (ids: string[]) => Promise.all(ids.map(async (id) => (await row(id)).case_worker_id));
  const decide = (s: Session, item: string, body: object) => inGz(h.post(`/api/review/${item}/decision`, s, body)).set('Idempotency-Key', randomUUID());

  /** `change` stays uncommitted until `request` waits for its row lock; then it commits and the request goes on. */
  async function during<T>(change: Array<[string, unknown[]]>, request: () => PromiseLike<T>): Promise<T> {
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query('begin');
      for (const [text, params] of change) await c.query(text, params);
      const sent = Promise.resolve(request());
      const waiting = async () => (await h.admin<{ n: number }>(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`))[0]!.n;
      await expect.poll(waiting, { timeout: 10_000 }).toBeGreaterThan(0);
      await c.query('commit');
      return await sent;
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    h = await startHarness();
    [gz, eg] = [h.country('GZ'), h.country('EG')];
    const everywhere = (await h.admin<{ id: string }>(`select id from countries`)).map((c): [string, string] => [c.id, 'system_admin']);
    admin = await h.login(await h.newUser(everywhere));
    await h.newUser(everywhere); // the floor of two
    mgrU = await h.newUser([[gz, 'country_manager']]);
    mgr2U = await h.newUser([[gz, 'country_manager']]);
    cwU = await h.newUser([[gz, 'case_worker']]);
    cw2U = await h.newUser([[gz, 'case_worker']]);
    viewerU = await h.newUser([[gz, 'view_only']]);
    egU = await h.newUser([[eg, 'case_worker']]);
    [mgr, mgr2, cw, viewer] = [await h.login(mgrU), await h.login(mgr2U), await h.login(cwU), await h.login(viewerU)];
    program = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('CW-1','ب','P') returning id`))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [program, gz]);
  });
  afterAll(() => h?.stop());

  it('separation of duties: reassigning a family never lets the person who registered it decide it', async () => {
    const id = await family({ worker: mgrU.id, createdBy: mgrU.id });
    const item = await application(id);
    expect((await give(mgr, mgr2U.id, [{ id, from: mgrU.id }]).expect(200)).body).toEqual({ changed: 1 });
    expect(await row(id)).toEqual({ case_worker_id: mgr2U.id, created_by: mgrU.id });
    const approve = { decision: 'approve', programIds: [program], meeting: { date: '2026-12-11', method: 'in_person' } };
    expect((await decide(mgr, item, approve).expect(403)).body.error).toBe('own_intake');
    // nor when nobody follows it up
    await give(mgr, null, [{ id, from: mgr2U.id }]).expect(200);
    expect((await decide(mgr, item, approve).expect(403)).body.error).toBe('own_intake');
    await give(mgr, mgr2U.id, [{ id, from: null }]).expect(200);
    await decide(mgr2, item, approve).expect(201);
    expect((await row(id)).created_by).toBe(mgrU.id);
  });

  it('a Country Manager and a System Admin assign; Case Worker and View only are refused, naming who can', async () => {
    const id = await family();
    await give(mgr, cwU.id, [{ id, from: null }]).expect(200);
    await give(admin, cw2U.id, [{ id, from: cwU.id }]).expect(200);
    for (const s of [cw, viewer]) {
      expect((await give(s, cwU.id, [{ id, from: cw2U.id }]).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'approve_applications' });
    }
    expect((await row(id)).case_worker_id).toBe(cw2U.id);
  });

  it('refuses a person who cannot follow up families here, by name in the language asked; nobody is accepted', async () => {
    const id = await family({ worker: cwU.id });
    const closed = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`update users set deactivated_at = now(), name_ar = 'سالم' where id = $1`, [closed.id]);
    const unticked = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'records_edit','revoke')`, [unticked.id, gz]);
    for (const u of [closed, unticked, viewerU, egU]) {
      expect((await give(mgr, u.id, [{ id, from: cwU.id }]).expect(422)).body).toMatchObject({ error: 'case_worker_not_eligible', params: { name: await nameOf(u.id) } });
    }
    expect((await give(mgr, closed.id, [{ id, from: cwU.id }]).set('Accept-Language', 'ar').expect(422)).body.params).toEqual({ name: 'سالم' });
    expect((await give(mgr, randomUUID(), [{ id, from: cwU.id }]).expect(404)).body.error).toBe('user_not_found');
    expect((await row(id)).case_worker_id).toBe(cwU.id);
    await give(mgr, null, [{ id, from: cwU.id }]).expect(200);
    expect((await row(id)).case_worker_id).toBeNull();
  });

  it('the same choice sent again after its answer was lost is not refused as if someone else had made it', async () => {
    const [a, b] = [await family({ worker: cwU.id }), await family({ worker: cwU.id })];
    const list = [{ id: a, from: cwU.id }, { id: b, from: cwU.id }];
    expect((await give(mgr, cw2U.id, list).expect(200)).body).toEqual({ changed: 2 });
    expect((await give(mgr, cw2U.id, list).expect(200)).body).toEqual({ changed: 0 });
    expect(await workers([a, b])).toEqual([cw2U.id, cw2U.id]);
  });

  it('a stale from or a wrong expected count changes nothing (409)', async () => {
    const leaver = await h.newUser([[gz, 'case_worker']]);
    const [a, b] = [await family({ worker: leaver.id }), await family({ worker: cw2U.id })];
    expect((await give(mgr, cwU.id, [{ id: a, from: leaver.id }, { id: b, from: leaver.id }]).expect(409)).body).toMatchObject({ error: 'case_worker_changed', params: { count: 1 } });
    expect((await assign(mgr, { caseWorkerId: cwU.id, allOf: leaver.id, expected: 3 }).expect(409)).body).toMatchObject({ error: 'case_worker_changed', params: { count: 2 } });
    expect(await workers([a, b])).toEqual([leaver.id, cw2U.id]);
    expect((await assign(mgr, { caseWorkerId: cwU.id, allOf: leaver.id, expected: 1 }).expect(200)).body).toEqual({ changed: 1 });
    expect(await workers([a, b])).toEqual([cwU.id, cw2U.id]);
  });

  it('two people assigning the same family at once: one wins, the other is told', async () => {
    const id = await family();
    const r = await Promise.all([give(mgr, cwU.id, [{ id, from: null }]), give(mgr2, cw2U.id, [{ id, from: null }])]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
  });

  it('all of one person\'s families, sent by two managers at once: one wins, the other is told', async () => {
    const leaver = await h.newUser([[gz, 'case_worker']]);
    for (let i = 0; i < 3; i++) await family({ worker: leaver.id });
    const all = (s: Session, to: string) => assign(s, { caseWorkerId: to, allOf: leaver.id, expected: 3 });
    const r = await Promise.all([all(mgr, cwU.id), all(mgr2, cw2U.id)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
  });

  it('a person deactivated at the same moment is refused as case worker, and a family given at the same moment is counted before deactivating', async () => {
    const [closing, leaver] = [await h.newUser([[gz, 'case_worker']]), await h.newUser([[gz, 'case_worker']])];
    const [a, b] = [await family(), await family()];
    const refused = await during([[`update users set deactivated_at = now() where id = $1`, [closing.id]]], () => give(mgr, closing.id, [{ id: a, from: null }]));
    expect([refused.status, refused.body.error]).toEqual([422, 'case_worker_not_eligible']);
    expect((await row(a)).case_worker_id).toBeNull();
    const held = await during([[`select 1 from users where id = $1 for share`, [leaver.id]], [`update households set case_worker_id = $1 where id = $2`, [leaver.id, b]]],
      () => h.post(`/api/users/${leaver.id}/deactivate`, admin, {}));
    expect([held.status, held.body.error, held.body.params?.count]).toEqual([409, 'holds_families', 1]);
  });

  it('a same-home visit asked for while the family is reassigned goes to the new person', async () => {
    const [older, newer] = [await family({ worker: cwU.id, createdAt: '2026-02-02' }), await family({ worker: cwU.id, createdAt: '2026-10-25' })];
    await h.admin(`select app.home_match_record($1, $2, 'high', '["same_area"]'::jsonb)`, [older, newer]);
    const [pair] = await h.admin<{ id: string }>(`select id from home_match_reviews where $1 in (household_a, household_b)`, [older]);
    const r = await during([[`update households set case_worker_id = $1 where id = $2`, [cw2U.id, newer]]], () => inGz(h.post(`/api/home-matches/${pair!.id}/visit`, cw, {})));
    expect(r.status).toBe(201);
    expect((await h.admin<{ assigned_to: string }>(`select assigned_to from home_match_reviews where id = $1`, [pair!.id]))[0]!.assigned_to).toBe(cw2U.id);
  });

  it('refuses a body with no family, the same family twice, or both forms at once', async () => {
    const id = await family();
    for (const body of [{ caseWorkerId: null, families: [] }, { caseWorkerId: null, families: [{ id, from: null }, { id, from: null }] }, { caseWorkerId: null, families: [{ id, from: null }], allOf: null, expected: 1 }, { families: [{ id, from: null }] }]) {
      await assign(mgr, body).expect(422);
    }
  });

  it("another country's family changes nothing (404); all of one person's stays in the country", async () => {
    const both = await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']]);
    const [mine, theirs] = [await family({ worker: both.id }), await family({ country: eg, worker: both.id })];
    expect((await give(mgr, cwU.id, [{ id: mine, from: both.id }, { id: theirs, from: both.id }]).expect(404)).body.error).toBe('families_not_found');
    expect(await workers([mine, theirs])).toEqual([both.id, both.id]);
    await assign(mgr, { caseWorkerId: cwU.id, allOf: both.id, expected: 1 }).expect(200);
    expect(await workers([mine, theirs])).toEqual([cwU.id, both.id]);
  });

  it('audits each family changed and the request once; a request that changes nothing is not audited', async () => {
    const ids = [await family(), await family(), await family({ worker: cwU.id })];
    const business = () => h.admin<{ context: { countryId: string; to: string; changed: number; householdIds: string[] }; user_id: string }>(
      `select context, user_id from audit_log where action = 'case_worker_changed' and context->'householdIds' ?| $1 order by id`, [ids]);
    await give(mgr, cwU.id, ids.map((id, i) => ({ id, from: i === 2 ? cwU.id : null }))).expect(200).expect((r) => expect(r.body).toEqual({ changed: 2 }));
    const b = await business();
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ user_id: mgrU.id, context: { countryId: gz, to: cwU.id, changed: 2 } });
    expect([...b[0]!.context.householdIds].sort()).toEqual(ids.slice(0, 2).sort());
    const rows = await h.admin<{ row_id: string; before: Record<string, unknown>; after: Record<string, unknown>; changed_fields: string[] }>(
      `select row_id, before, after, changed_fields from audit_log where table_name = 'households' and action = 'UPDATE' and row_id = any($1::text[]) and user_id = $2`, [ids, mgrU.id]);
    expect(rows.map((r) => r.row_id).sort()).toEqual(ids.slice(0, 2).sort());
    for (const r of rows) expect(r.changed_fields).toEqual(['case_worker_id']);
    expect(rows[0]!.before.case_worker_id).toBeNull();
    expect(rows[0]!.after.case_worker_id).toBe(cwU.id);
    expect((await give(mgr, cwU.id, ids.map((id) => ({ id, from: cwU.id }))).expect(200)).body).toEqual({ changed: 0 });
    expect(await business()).toHaveLength(1);
  });

  it('filters by me, nobody and one person alike in the list, its pages, the summary and the CSV', async () => {
    const wb = h.country('WB');
    const meU = await h.newUser([[wb, 'country_manager']]);
    const me = await h.login(meU);
    const other = await h.newUser([[wb, 'case_worker']]);
    await h.admin(`update users set name_ar = 'هدى' where id = $1`, [other.id]);
    for (const [name, worker] of [['Mine 1', meU.id], ['Mine 2', meU.id], ['Mine 3', meU.id], ['Other 1', other.id], ['Nobody 1', null], ['Nobody 2', null]] as const) await family({ country: wb, name, worker });
    const get = (path: string) => h.get(path, me).set('x-country-id', wb);
    const all = async (worker: string) => {
      const names: string[] = [];
      let cursor: string | null = null;
      do {
        const r: { body: { items: Array<{ head: { nameEn: string } }>; nextCursor: string | null } } = await get(`/api/households?limit=1&worker=${worker}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`).expect(200);
        names.push(...r.body.items.map((i) => i.head.nameEn));
        cursor = r.body.nextCursor;
      } while (cursor);
      return names;
    };
    for (const [worker, expected] of [['me', ['Mine 1', 'Mine 2', 'Mine 3']], [meU.id, ['Mine 1', 'Mine 2', 'Mine 3']], [other.id, ['Other 1']], ['nobody', ['Nobody 1', 'Nobody 2']]] as const) {
      expect(await all(worker), worker).toEqual(expected);
      expect((await get(`/api/households/summary?worker=${worker}`).expect(200)).body.total, worker).toBe(expected.length);
      const lines = (await get(`/api/households.csv?worker=${worker}`).expect(200)).text.trim().split('\r\n');
      expect(lines.slice(1).map((l) => l.split(',')[1]), worker).toEqual(expected);
    }
    await get('/api/households?worker=someone').expect(422);
    const items = (await get('/api/households').expect(200)).body.items as Array<{ head: { nameEn: string }; caseWorker: unknown }>;
    expect(items.find((i) => i.head.nameEn === 'Other 1')!.caseWorker).toEqual({ id: other.id, nameEn: await nameOf(other.id), nameAr: 'هدى' });
    expect(items.find((i) => i.head.nameEn === 'Nobody 1')!.caseWorker).toBeNull();
    const csv = async (lang: string) => (await get(`/api/households.csv?worker=${other.id}`).set('Accept-Language', lang).expect(200)).text.trim().split('\r\n').map((l) => l.split(',').at(-1));
    expect(await csv('en')).toEqual(['Case worker', await nameOf(other.id)]);
    expect(await csv('ar')).toEqual(['مسؤول الحالة', 'هدى']);
  });

  it('lists who can follow up and everyone still holding families; the record names the case worker', async () => {
    const leaver = await h.newUser([[gz, 'case_worker']]);
    const fresh = await h.newUser([[gz, 'case_worker']]);
    const id = await family({ worker: leaver.id });
    await h.admin(`update users set deactivated_at = now() where id = $1`, [leaver.id]);
    const list = (await inGz(h.get('/api/households/case-workers', cw)).expect(200)).body as Array<{ id: string; families: number; eligible: boolean }>;
    const at = (u: User) => list.find((x) => x.id === u.id);
    expect(at(leaver)).toEqual({ id: leaver.id, nameEn: await nameOf(leaver.id), nameAr: null, families: 1, eligible: false });
    expect(at(fresh)).toMatchObject({ families: 0, eligible: true });
    expect(at(mgrU)).toMatchObject({ eligible: true });
    for (const u of [viewerU, egU]) expect(at(u)).toBeUndefined();
    const two = (await inGz(h.get(`/api/households/case-workers?countryIds=${gz},${eg}`, admin)).expect(200)).body as Array<{ id: string; eligible: boolean }>;
    expect(two.find((x) => x.id === egU.id)).toMatchObject({ eligible: true });
    expect((await inGz(h.get(`/api/households/case-workers?countryIds=${eg}`, cw)).expect(403)).body.error).toBe('country_not_allowed');
    expect((await inGz(h.get(`/api/households/${id}`, cw)).expect(200)).body).toMatchObject({ caseWorkerId: leaver.id, caseWorker: { id: leaver.id, nameEn: await nameOf(leaver.id), nameAr: null, active: false } });
    expect((await inGz(h.get(`/api/households/${await family()}`, cw)).expect(200)).body.caseWorker).toBeNull();
  });

  it('"mine" in the review queue and a waiting same-home visit follow the new person; everyone still sees the family', async () => {
    const [older, newer] = [await family({ worker: cwU.id, createdAt: '2026-02-01' }), await family({ worker: cwU.id, createdAt: '2026-10-24' })];
    await application(newer);
    await h.admin(`select app.home_match_record($1, $2, 'high', '["same_area"]'::jsonb)`, [older, newer]);
    const [pair] = await h.admin<{ id: string }>(`select id from home_match_reviews where $1 in (household_a, household_b)`, [older]);
    await inGz(h.post(`/api/home-matches/${pair!.id}/visit`, cw, {})).expect(201);
    const visitor = async () => (await h.admin<{ assigned_to: string | null }>(`select assigned_to from home_match_reviews where id = $1`, [pair!.id]))[0]!.assigned_to;
    const mine = async (s: Session) => ((await inGz(h.get('/api/review?mine=true&limit=200', s)).expect(200)).body.items as Array<{ household: { id: string } }>).some((i) => i.household.id === newer);
    expect([await visitor(), await mine(cw)]).toEqual([cwU.id, true]);
    await give(mgr, cw2U.id, [{ id: older, from: cwU.id }]).expect(200);
    expect(await visitor()).toBe(cwU.id); // it belongs to the newer family's case worker
    await give(mgr, cw2U.id, [{ id: newer, from: cwU.id }]).expect(200);
    expect(await visitor()).toBe(cw2U.id);
    expect([await mine(cw), await mine(await h.login(cw2U))]).toEqual([false, true]);
    for (const s of [cw, viewer, mgr2, admin]) await inGz(h.get(`/api/households/${newer}`, s)).expect(200);
  });

  it('deactivating a case worker says how many families they hold and where, and goes through once confirmed', async () => {
    const leaver = await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']]);
    await family({ worker: leaver.id });
    await family({ worker: leaver.id });
    const id = await family({ country: eg, worker: leaver.id });
    const active = async (u: User) => (await h.admin<{ d: Date | null }>(`select deactivated_at as d from users where id = $1`, [u.id]))[0]!.d === null;
    const r = await h.post(`/api/users/${leaver.id}/deactivate`, admin, { reason: 'left' }).expect(409);
    expect(r.body).toMatchObject({ error: 'holds_families', params: { count: 3 } });
    expect((r.body.params.countries as Array<{ countryId: string }>).sort((a, b) => a.countryId.localeCompare(b.countryId)))
      .toEqual([{ countryId: gz, families: 2 }, { countryId: eg, families: 1 }].sort((a, b) => a.countryId.localeCompare(b.countryId)));
    expect(await active(leaver)).toBe(true);
    await h.post(`/api/users/${leaver.id}/deactivate`, admin, { reason: 'left', confirmFamilies: true }).expect(201);
    expect(await active(leaver)).toBe(false);
    expect((await row(id)).case_worker_id).toBe(leaver.id); // left for the manager to reassign
    const idle = await h.newUser([[gz, 'case_worker']]);
    await h.post(`/api/users/${idle.id}/deactivate`, admin, { reason: 'left' }).expect(201);
  });

  it('moves several thousand families at once', async () => {
    const leaver = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into households (country_id, status, family_type, intake_source, preferred_language, case_worker_id)
      select $1, 'active', 'two_parents', 'staff', 'ar', $2 from generate_series(1, 3000)`, [gz, leaver.id]);
    expect((await assign(mgr, { caseWorkerId: cw2U.id, allOf: leaver.id, expected: 3000 }).expect(200)).body).toEqual({ changed: 3000 });
  });
});
