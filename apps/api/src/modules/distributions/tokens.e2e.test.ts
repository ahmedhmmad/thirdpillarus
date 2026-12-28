import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

describe('digital ids', () => {
  let h: H;
  let gz: string;
  let worker: Session;
  let manager: Session;
  let viewer: Session;
  let intake: Session;
  let programId: string;
  let locationId: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const family = (hh: string, s: Session = worker) => inC(h.post(`/api/households/${hh}/family-token`, s, {}));
  const issue = (d: string, body: object = {}, s: Session = worker) => idem(inC(h.post(`/api/distributions/${d}/tokens`, s, body)));
  const dist = async (status = 'scheduled') => (await idem(inC(h.post('/api/distributions', worker, {
    programId, title: 'Cash', status, date: '2026-12-20', locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
    currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }], disclaimerEn: 'a', disclaimerAr: 'ب',
  }))).expect(201)).body as { id: string; refCode: string };
  async function household(status = 'active'): Promise<string> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,$2,'single_mother','staff','ar',$3) returning id`,
      [gz, status, `HH-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Head')`, [gz, hh!.id]);
    return hh!.id;
  }
  const live = (hh: string, kind: string) => h.admin<{ id: string }>(`select id from digital_ids where household_id = $1 and kind = $2 and revoked_at is null`, [hh, kind]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    intake = await h.login(await h.newUser([[gz, 'intake_only']]));
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    programId = p!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  it('a family token is tp1. plus 43 base64url characters; only its hash is stored, nowhere the plaintext', async () => {
    const hh = await household();
    const res = await family(hh).expect(201);
    expect(res.body.token).toMatch(/^tp1\.[A-Za-z0-9_-]{43}$/);
    expect(res.body.ref).toMatch(/^HH-/);
    const [row] = await h.admin<{ token_hash: string }>(`select encode(token_hash, 'hex') as token_hash from digital_ids where id = $1`, [res.body.tokenId]);
    expect(row!.token_hash).toBe(sha(res.body.token));
    const raw = res.body.token.slice(4);
    for (const t of ['digital_ids', 'audit_log', 'idempotency_keys']) {
      const hits = await h.admin(`select 1 from ${t} x where x::text like $1`, [`%${raw}%`]);
      expect(hits, `${t} holds no plaintext`).toHaveLength(0);
    }
    const audit = await h.admin(`select 1 from audit_log where table_name = 'digital_ids' and row_id = $1`, [res.body.tokenId]);
    expect(audit.length).toBeGreaterThan(0);
  });

  it('reissuing revokes only the older family token; a distribution token of the household stays valid', async () => {
    const hh = await household();
    const d = await dist();
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [hh] }))).expect(201);
    const bulk = await issue(d.id).expect(201);
    expect(bulk.body.items).toHaveLength(1);
    const first = (await family(hh).expect(201)).body;
    const second = (await family(hh).expect(201)).body;
    expect(second.token).not.toBe(first.token);
    const old = await h.admin(`select revoked_at, revoke_reason from digital_ids where id = $1`, [first.tokenId]);
    expect(old[0]).toMatchObject({ revoke_reason: 'reissued' });
    expect(old[0]!.revoked_at).not.toBeNull();
    expect(await live(hh, 'family')).toHaveLength(1);
    expect(await live(hh, 'distribution')).toHaveLength(1);
  });

  it('revoking a family token ("lost ID") closes it, with a reason', async () => {
    const hh = await household();
    await family(hh).expect(201);
    await inC(h.post(`/api/households/${hh}/family-token/revoke`, worker, { reason: 'Lost ID' })).expect(200);
    const again = await inC(h.post(`/api/households/${hh}/family-token/revoke`, worker, { reason: 'Lost ID' })).expect(404);
    expect(again.body).toMatchObject({ error: 'family_token_not_found' });
    expect(await live(hh, 'family')).toHaveLength(0);
    const [row] = await h.admin(`select revoke_reason from digital_ids where household_id = $1`, [hh]);
    expect(row!.revoke_reason).toBe('Lost ID');
  });

  it('bulk issue gives distinct tokens, and a second bulk issue revokes the first three', async () => {
    const d = await dist();
    const hs = [await household(), await household(), await household()];
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: hs }))).expect(201);
    const a = (await issue(d.id).expect(201)).body;
    expect(a.warnOfflinePhones).toBe(false);
    expect(a.items).toHaveLength(3);
    expect(new Set(a.items.map((i: { token: string }) => i.token)).size).toBe(3);
    const b = (await issue(d.id).expect(201)).body;
    expect(b.items).toHaveLength(3);
    const old = new Set(a.items.map((i: { token: string }) => sha(i.token)));
    for (const i of b.items) expect(old.has(sha(i.token))).toBe(false);
    const rows = await h.admin<{ n: string }>(`select count(*)::text as n from digital_ids where distribution_id = $1 and revoked_at is not null`, [d.id]);
    expect(rows[0]!.n).toBe('3');
    for (const x of hs) expect(await live(x, 'distribution')).toHaveLength(1);
  });

  it('issuing for chosen recipients touches only them; an unknown recipient is 404', async () => {
    const d = await dist();
    const hs = [await household(), await household()];
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: hs }))).expect(201);
    const rec = (await inC(h.get(`/api/distributions/${d.id}/recipients`, worker)).expect(200)).body.items as { id: string; householdId: string }[];
    const res = (await issue(d.id, { recipientIds: [rec[0]!.id] }).expect(201)).body;
    expect(res.items).toHaveLength(1);
    expect(await live(rec[1]!.householdId, 'distribution')).toHaveLength(0);
    await issue(d.id, { recipientIds: [randomUUID()] }).expect(404);
  });

  it('a replay of the issue request does not keep or return the plaintext', async () => {
    const d = await dist();
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: [await household()] }))).expect(201);
    const key = randomUUID();
    const send = () => inC(h.post(`/api/distributions/${d.id}/tokens`, worker, {})).set('Idempotency-Key', key);
    const first = (await send().expect(201)).body;
    const raw = first.items[0].token.slice(4);
    expect(await h.admin(`select 1 from idempotency_keys x where x::text like $1`, [`%${raw}%`])).toHaveLength(0);
    const replay = (await send().expect(201)).body;
    expect(replay.items).toEqual([]);
  });

  it('a second live family row for one household and holder fails in the database', async () => {
    const hh = await household();
    await family(hh).expect(201);
    await expect(h.admin(
      `insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role)
       select $1, $2, 'family', decode($3,'hex'), (select id from users limit 1), id, 'head' from persons where household_id = $2 and role_in_household = 'head'`,
      [gz, hh, sha('x')])).rejects.toMatchObject({ code: '23505' });
  });

  it('a draft household gets 422 household_inactive, naming the household', async () => {
    const hh = await household('draft');
    const res = await family(hh).expect(422);
    expect(res.body).toMatchObject({ error: 'household_inactive' });
    expect(res.body.params.householdRef).toMatch(/^HH-/);
    expect(res.body.message).toBeTruthy();
    // before approval there is no reference: the family is named by its head, not by an internal id
    await h.admin(`update households set ref_code = null where id = $1`, [hh]);
    const [head] = await h.admin<{ name: string }>(`select coalesce(name_ar, name_en) as name from persons where household_id = $1 and role_in_household = 'head'`, [hh]);
    expect((await family(hh).expect(422)).body.params.householdRef).toBe(head!.name);
  });

  it('issuing for a closed distribution is 409 token_reissue_closed with the reference', async () => {
    const d = await dist();
    await h.admin(`update distributions set status = 'closed' where id = $1`, [d.id]);
    const res = await issue(d.id).expect(409);
    expect(res.body).toMatchObject({ error: 'token_reissue_closed', params: { distributionRef: d.refCode } });
  });

  it('a View Only user gets 403 with missingPermission on bulk issue; a role with neither permission is refused on the family routes', async () => {
    const hh = await household();
    const d = await dist();
    const c = await issue(d.id, {}, viewer).expect(403);
    expect(c.body).toMatchObject({ error: 'permission_denied', missingPermission: 'distributions' });
    const v = await family(hh, viewer).expect(403);
    expect(v.body).toMatchObject({ error: 'permission_denied' });
    expect(v.body.missingPermission).toBeTruthy();
    await inC(h.post(`/api/households/${hh}/family-token/revoke`, viewer, { reason: 'x' })).expect(403);
    const a = await family(hh, intake).expect(403);
    expect(a.body).toMatchObject({ error: 'permission_denied' });
    expect(a.body.missingPermission).toBeTruthy();
    await inC(h.post(`/api/households/${hh}/family-token/revoke`, intake, { reason: 'x' })).expect(403);
  });
});
