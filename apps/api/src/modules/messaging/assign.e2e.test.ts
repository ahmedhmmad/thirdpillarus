import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { HooksService } from './hooks.service';

type H = Awaited<ReturnType<typeof startHarness>>;

/** Assigning replies from shared and unknown numbers to a household (Phase 4c, Task 9; plan call 8). */
describe('assign replies', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let hooks: HooksService;
  let manager: Session;
  let viewer: Session;
  let sysAdmin: Session;
  let worker: Session;
  let n = 0;
  let sid = 0;

  const household = async (country: string) => {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id;
    const head = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1985-01-01','female') returning id`, [country, hh]))[0]!.id;
    return { hh, head };
  };
  const phone = async () => {
    const e164 = `+97055${String(++n).padStart(7, '0')}`;
    return { e164, id: (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id };
  };
  const link = (person: string, phoneId: string, country: string) =>
    h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [country, person, phoneId]);
  const reply = async (e164: string, body = 'Hello') => {
    const s = `SMas${++sid}`;
    await hooks.applyInbound({ From: `whatsapp:${e164}`, Body: body, MessageSid: s });
    return s;
  };
  const rows = (e164: string) => h.admin<{ id: string; country_id: string | null; household_id: string | null; person_id: string | null }>(
    `select id::text, country_id, household_id, person_id from inbound_messages where from_e164 = $1 order by id`, [e164]);
  /** A number shared by two Gaza households: its replies stay unlinked. */
  const shared = async () => {
    const a = await household(gz);
    const b = await household(gz);
    const ph = await phone();
    await link(a.head, ph.id, gz);
    await link(b.head, ph.id, gz);
    return { a, b, ph };
  };
  const assign = (id: string, s: Session, body: object, country = gz) => h.put(`/api/messaging/inbound/${id}/household`, s, body).set('x-country-id', country);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    hooks = h.app.get(HooksService);
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    sysAdmin = await h.login(await h.newUser([[gz, 'system_admin']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
  });
  afterAll(() => h?.stop());

  it('the route is guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
    expect(routes.find((r) => r.path.endsWith('api/messaging/inbound/:id/household'))).toMatchObject({ hasPermission: true });
  });

  it('a shared number: only that reply is linked, the reply item opens, and it is audited', async () => {
    const { a, ph } = await shared();
    await reply(ph.e164, 'first');
    await reply(ph.e164, 'second');
    const [first, second] = await rows(ph.e164);
    expect(first!.household_id).toBeNull();
    const r = await assign(second!.id, manager, { countryId: gz, householdId: a.hh, personId: a.head }).expect(200);
    expect(r.body).toEqual({ linked: 1 });
    expect((await rows(ph.e164)).map((x) => x.household_id)).toEqual([null, a.hh]);
    expect(await h.admin(`select count(*)::int as n from review_items where household_id = $1 and kind = 'reply' and status = 'open'`, [a.hh])).toEqual([{ n: 1 }]);
    const audit = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'inbound_assigned' and context->>'inboundId' = $1`, [second!.id]);
    expect(audit).toEqual([{ context: expect.objectContaining({ inboundId: second!.id, householdId: a.hh, linked: 1 }) }]);
  });

  it('the replies list tells which rows can be assigned and names the earlier unlinked replies of the same number', async () => {
    const { ph } = await shared();
    await reply(ph.e164, 'one');
    await reply(ph.e164, 'two');
    const [one, two] = await rows(ph.e164);
    const list = await h.get('/api/messages/replies?limit=200', manager).set('x-country-id', gz).expect(200);
    const mine = list.body.items.filter((i: { id: string }) => i.id === one!.id || i.id === two!.id);
    expect(mine).toEqual([
      expect.objectContaining({ id: two!.id, assignable: true, earlierIds: [one!.id] }),
      expect.objectContaining({ id: one!.id, assignable: true, earlierIds: [] }),
    ]);
  });

  it('with alsoInboundIds: those earlier replies are linked too', async () => {
    const { b, ph } = await shared();
    await reply(ph.e164, 'one');
    await reply(ph.e164, 'two');
    await reply(ph.e164, 'three');
    const [one, two, three] = await rows(ph.e164);
    const r = await assign(three!.id, manager, { countryId: gz, householdId: b.hh, personId: b.head, alsoInboundIds: [one!.id] }).expect(200);
    expect(r.body).toEqual({ linked: 2 });
    expect((await rows(ph.e164)).map((x) => [x.id, x.household_id])).toEqual([[one!.id, b.hh], [two!.id, null], [three!.id, b.hh]]);
  });

  it('a View-only user may not assign: 403', async () => {
    const { a, ph } = await shared();
    await reply(ph.e164);
    const [r] = await rows(ph.e164);
    await assign(r!.id, viewer, { countryId: gz, householdId: a.hh, personId: a.head }).expect(403);
  });

  it('a System Admin assigns an unknown-number reply with an image to Gaza: a Gaza Case Worker sees the reply and the image', async () => {
    const ph = await phone();
    await reply(ph.e164, 'a picture');
    const [r] = await rows(ph.e164);
    expect(r!.country_id).toBeNull();
    await h.admin(`insert into inbound_media (inbound_id, n, country_id, s3_key, content_type, size_bytes) values ($1, 0, null, $2, 'image/jpeg', 10)`, [r!.id, `inbound/${r!.id}/0`]);
    const f = await household(gz);
    // a Country Manager may not touch a row with no country
    await assign(r!.id, manager, { countryId: gz, householdId: f.hh, personId: f.head }).expect(404);
    await assign(r!.id, sysAdmin, { countryId: gz, householdId: f.hh, personId: f.head }).expect(200);
    expect(await rows(ph.e164)).toEqual([{ id: r!.id, country_id: gz, household_id: f.hh, person_id: f.head }]);
    const thread = await h.get(`/api/households/${f.hh}/thread`, worker).set('x-country-id', gz).expect(200);
    const item = thread.body.items.find((i: { direction: string }) => i.direction === 'in');
    expect(item).toMatchObject({ body: 'a picture', media: [{ id: expect.any(String), contentType: 'image/jpeg' }] });
    await h.get(`/api/inbound-media/${item.media[0].id}/url`, worker).set('x-country-id', gz).expect(200);
  });

  it('a household from another country: 422 household_country_mismatch; a person of another household: 422 person_not_in_household', async () => {
    const { a, b, ph } = await shared();
    await reply(ph.e164);
    const [r] = await rows(ph.e164);
    const egypt = await household(eg);
    const bad = await assign(r!.id, manager, { countryId: gz, householdId: egypt.hh, personId: egypt.head }).expect(422);
    expect(bad.body.error).toBe('household_country_mismatch');
    const other = await assign(r!.id, manager, { countryId: gz, householdId: a.hh, personId: b.head }).expect(422);
    expect(other.body.error).toBe('person_not_in_household');
    expect((await rows(ph.e164)).map((x) => x.household_id)).toEqual([null]);
  });

  it('countryId must be the x-country-id country: 403', async () => {
    const { a, ph } = await shared();
    await reply(ph.e164);
    const [r] = await rows(ph.e164);
    await assign(r!.id, manager, { countryId: eg, householdId: a.hh, personId: a.head }).expect(403);
  });
});
