import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { HooksService } from './hooks.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type ThreadItem = { id: string; direction: 'in' | 'out'; at: string; personId: string | null; body: string | null };

/** Family replies linked to a household (plan call 7), the "New reply" review item and the household thread (Phase 4c, Task 6). */
describe('family replies', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let hooks: HooksService;
  let worker: Session;
  let egWorker: Session;
  let n = 0;
  let sid = 0;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);

  const household = async (country = gz) => {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
    const head = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1985-01-01','female') returning id`, [country, hh]))[0]!.id;
    return { hh, head };
  };
  const member = async (country: string, hh: string, role = 'child') =>
    (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,'Member','2010-01-01','male') returning id`, [country, hh, role]))[0]!.id;
  const phone = async () => {
    const e164 = `+97057${String(++n).padStart(7, '0')}`;
    return { e164, id: (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id };
  };
  const link = (person: string, phoneId: string, country = gz) =>
    h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, person, phoneId]);
  const reply = (e164: string, body = 'Thank you') => hooks.applyInbound({ From: `whatsapp:${e164}`, Body: body, MessageSid: `SMr${++sid}` });
  const inbound = async (e164: string) => h.admin<{ household_id: string | null; person_id: string | null }>(`select household_id, person_id from inbound_messages where from_e164 = $1 order by id`, [e164]);
  const replyItems = async (hh: string) => h.admin<{ id: string; status: string; person_id: string | null }>(`select id, status, person_id from review_items where household_id = $1 and kind = 'reply' order by created_at`, [hh]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    hooks = h.app.get(HooksService);
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    egWorker = await h.login(await h.newUser([[eg, 'case_worker']]));
  });
  afterAll(() => h?.stop());

  it('the new routes are guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
    for (const p of ['api/households/:id/thread', 'api/review/:id/reply/handled']) expect(routes.find((r) => r.path.endsWith(p))).toMatchObject({ hasPermission: true });
  });

  it('a number of one person is linked to that person and opens a reply item; a second reply reuses the item', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.head, ph.id);
    await reply(ph.e164);
    await reply(ph.e164, 'Second');
    expect(await inbound(ph.e164)).toEqual([{ household_id: f.hh, person_id: f.head }, { household_id: f.hh, person_id: f.head }]);
    const items = await replyItems(f.hh);
    expect(items).toEqual([expect.objectContaining({ status: 'open', person_id: f.head })]);
    // it is a household kind of the main queue
    const list = await inGz(h.get('/api/review?kind=reply', worker)).expect(200);
    expect(list.body.items.map((i: { id: string; kind: string }) => [i.id, i.kind])).toEqual([[items[0]!.id, 'reply']]);
  });

  it('two members of one household on the number: linked, the person is the head', async () => {
    const f = await household();
    const child = await member(gz, f.hh);
    const ph = await phone();
    await link(child, ph.id);
    await link(f.head, ph.id);
    await reply(ph.e164);
    expect(await inbound(ph.e164)).toEqual([{ household_id: f.hh, person_id: f.head }]);
  });

  it('a deceased member does not count: the living one is the person', async () => {
    const f = await household();
    const spouse = await member(gz, f.hh, 'spouse');
    await h.admin(`update persons set deceased = true where id = $1`, [f.head]);
    const ph = await phone();
    await link(f.head, ph.id);
    await link(spouse, ph.id);
    await reply(ph.e164);
    expect(await inbound(ph.e164)).toEqual([{ household_id: f.hh, person_id: spouse }]);
  });

  it('a number in two households is not linked and opens no item', async () => {
    const a = await household();
    const b = await household();
    const ph = await phone();
    await link(a.head, ph.id);
    await link(b.head, ph.id);
    await reply(ph.e164);
    expect(await inbound(ph.e164)).toEqual([{ household_id: null, person_id: null }]);
    expect([...await replyItems(a.hh), ...await replyItems(b.hh)]).toEqual([]);
  });

  it('STOP is handled as before and opens no reply item', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.head, ph.id);
    expect(await reply(ph.e164, 'STOP')).toMatchObject({ kind: 'stop', persons: 1 });
    expect(await inbound(ph.e164)).toEqual([]);
    expect(await replyItems(f.hh)).toEqual([]);
  });

  it('a reply item is marked handled once; the next reply opens a new one', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.head, ph.id);
    await reply(ph.e164);
    const [item] = await replyItems(f.hh);
    const post = () => inGz(h.post(`/api/review/${item!.id}/reply/handled`, worker, {})).set('Idempotency-Key', randomUUID());
    expect((await post().expect(201)).body).toMatchObject({ id: item!.id, status: 'done' });
    expect((await post().expect(409)).body).toMatchObject({ error: 'reply_not_open' });
    await reply(ph.e164, 'Again');
    expect((await replyItems(f.hh)).map((i) => i.status)).toEqual(['done', 'open']);
  });

  it('View Only may not mark a reply handled; the item stays open; a System Admin may', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.head, ph.id);
    await reply(ph.e164);
    const [item] = await replyItems(f.hh);
    const post = (s: Session) => inGz(h.post(`/api/review/${item!.id}/reply/handled`, s, {})).set('Idempotency-Key', randomUUID());
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    expect((await post(viewer).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'records_edit' });
    // editing records is not enough without `beneficiaries`
    const blind = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'beneficiaries','revoke')`, [blind.id, gz]);
    expect((await post(await h.login(blind)).expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'beneficiaries' });
    expect((await replyItems(f.hh)).map((i) => i.status)).toEqual(['open']);
    const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    expect((await post(admin).expect(201)).body).toMatchObject({ id: item!.id, status: 'done' });
  });

  it('the thread merges sent and received messages, newest first, in order across a page boundary', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.head, ph.id);
    // 40 sent and 30 received, interleaved one minute apart
    await h.admin(
      `insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind, phone_number_id, household_id, person_id, created_at)
       select 'thr:' || $4::text || ':' || g, 'whatsapp', 'household', 'application_received', '{}'::jsonb, 'delivered', 'application_received', $1, 'ar', 'phone', $2, $3, $5,
              timestamptz '2026-01-01' + (g * 2) * interval '1 minute'
       from generate_series(1, 40) g`, [gz, ph.id, f.hh, randomUUID(), f.head]);
    await h.admin(
      `insert into inbound_messages (sid, country_id, channel, from_e164, body, household_id, person_id, received_at)
       select 'SMthr' || $4::text || g, $1, 'whatsapp', $2, 'reply ' || g, $3, $5, timestamptz '2026-01-01' + (g * 2 + 1) * interval '1 minute'
       from generate_series(1, 30) g`, [gz, ph.e164, f.hh, randomUUID(), f.head]);
    const seen: ThreadItem[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const r = await inGz(h.get(`/api/households/${f.hh}/thread${qs}`, worker)).expect(200);
      seen.push(...r.body.items);
      cursor = r.body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(2);
    expect(seen).toHaveLength(70);
    expect(new Set(seen.map((i) => i.id)).size).toBe(70);
    const times = seen.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
    expect(seen[0]).toMatchObject({ direction: 'out', body: null });
    expect(seen.find((i) => i.direction === 'in')).toMatchObject({ body: 'reply 30', personId: f.head });
    expect(seen.filter((i) => i.direction === 'out').every((i) => i.body === null)).toBe(true);
    // the profile read carries the first page, so the thread is no extra call on load
    const reach = await inGz(h.get(`/api/households/${f.hh}/reach`, worker)).expect(200);
    expect(reach.body.thread.items.map((i: ThreadItem) => i.id)).toEqual(seen.slice(0, reach.body.thread.items.length).map((i) => i.id));
    expect(reach.body.thread.nextCursor).toBeTruthy();
    await inGz(h.get(`/api/households/${f.hh}/thread?cursor=bad`, worker)).expect(422);
  });

  it('another country gets no access to the thread, and RLS hides the replies', async () => {
    const f = await household();
    const ph = await phone();
    await link(f.head, ph.id);
    await reply(ph.e164, 'Private');
    await h.get(`/api/households/${f.hh}/thread`, egWorker).set('x-country-id', eg).expect(404);
    await h.get(`/api/households/${f.hh}/thread`, egWorker).set('x-country-id', gz).expect(403);
    // the API role in an EG session reads no GZ reply, even without the service's own check
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query('begin');
      await c.query('set local role app_api');
      for (const [country, expected] of [[eg, 0], [gz, 1]] as const) {
        await c.query(`select set_config('app.country_ids', $1, true)`, [country]);
        expect((await c.query<{ n: number }>('select count(*)::int as n from inbound_messages where household_id = $1', [f.hh])).rows[0]!.n).toBe(expected);
      }
      await c.query('rollback');
    } finally {
      await c.end();
    }
  });
});
