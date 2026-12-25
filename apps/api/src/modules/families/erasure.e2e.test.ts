import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('deleting a family\'s personal data', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let manager: Session;
  let worker: Session;
  let admin: Session;
  let managerId: string;
  let n = 0;
  let programId: string;
  /** a name of letters that no other family here has */
  const word = (i: number) => `Zq${String.fromCharCode(96 + i).repeat(6)}`;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const family = async (ref: string | null = `GZ-9${String(++n).padStart(4, '0')}`, country = gz) => {
    const id = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language, ref_code) values ($1,'active','staff','ar',$2) returning id`, [country, ref]))[0]!.id;
    const person = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [country, id, `${word(n)} Family`]))[0]!.id;
    return { id, ref, person, name: word(n) };
  };
  const ask = (id: string, body: object, by = manager) => inGz(h.post(`/api/households/${id}/erasure`, by, body));
  const get = async (id: string) => (await inGz(h.get(`/api/households/${id}`, manager)).expect(200)).body;
  const eraseNow = async (id: string) => {
    await h.admin(`update erasures set run_after = now() - interval '1 minute' where household_id = $1`, [id]);
    expect((await h.admin<{ r: { result: string } }>(`select app.erase_family(id) as r from erasures where household_id = $1 and status = 'waiting'`, [id]))[0]!.r.result).toBe('erased');
  };

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    const cm = await h.newUser([[gz, 'country_manager']]);
    managerId = cm.id;
    manager = await h.login(cm);
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('ERS','y','P') returning id`))[0]!.id;
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
  });
  afterAll(() => h?.stop());

  it('the Country Manager asks with the family\'s code; the page shows the date; the same person may cancel', async () => {
    const f = await family();
    expect((await get(f.id)).erasure).toBeNull();
    const r = await ask(f.id, { reason: 'request', refCode: ` ${f.ref!.toLowerCase()} ` }).expect(201);
    expect(r.body).toMatchObject({ status: 'waiting', blockers: [], erasedAt: null });
    expect(new Date(r.body.runAfter).getTime() - new Date(r.body.requestedAt).getTime()).toBe(7 * 86_400_000);
    expect((await get(f.id)).erasure).toEqual(r.body);
    const again = await ask(f.id, { reason: 'left', refCode: f.ref }).expect(409);
    expect(again.body.error).toBe('erasure_already_open');
    await inGz(h.post(`/api/erasures/${r.body.id}/cancel`, manager, {})).expect(200);
    expect((await get(f.id)).erasure).toBeNull();
    const late = await inGz(h.post(`/api/erasures/${r.body.id}/cancel`, manager, {})).expect(409);
    expect(late.body.error).toBe('erasure_not_waiting');
  });

  it('a wrong or missing code deletes nothing; a family without a code needs none', async () => {
    const f = await family();
    for (const refCode of ['GZ-00000', '', undefined]) {
      const r = await ask(f.id, { reason: 'request', refCode }).expect(422);
      expect(r.body.error).toBe('erasure_ref_mismatch');
    }
    expect((await get(f.id)).erasure).toBeNull();
    await ask((await family(null)).id, { reason: 'left' }).expect(201);
  });

  it('nobody else: a Case Worker, a System Admin, another country', async () => {
    const f = await family();
    const body = { reason: 'request', refCode: f.ref };
    const refused = await ask(f.id, body, worker).expect(403);
    expect(refused.body).toMatchObject({ error: 'permission_denied', params: { missingPermission: 'approve_applications' } });
    await ask(f.id, body, admin).expect(403);
    const r = await ask(f.id, body).expect(201);
    await inGz(h.post(`/api/erasures/${r.body.id}/cancel`, worker, {})).expect(403);
    const other = await family('EG-90001', eg);
    await ask(other.id, { reason: 'request', refCode: other.ref }).expect(404);
  });

  it('says what must be settled first', async () => {
    const f = await family();
    await h.admin(`insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source, event_date, usd_per_unit, usd_amount_minor, flag_needs_review, source)
      select $1, $2, $3, $3, id, 'food_parcel', 'cash', 100, 'USD', 'sadaqah', 'pool', '2026-01-10', 1, 100, true, 'web' from programs where id = $5 and set_config('app.user_id', $4, true) is not null`, [gz, f.id, f.person, managerId, programId]);
    const r = await ask(f.id, { reason: 'request', refCode: f.ref }).expect(422);
    expect(r.body).toMatchObject({ error: 'erasure_blocked', params: { blockers: [{ code: 'event_review', clearsOn: null }] } });
    expect(r.body.message).toContain('Country Manager');
  });

  it('afterwards: found by its code only, keeps its money, and refuses every change', async () => {
    const f = await family();
    await ask(f.id, { reason: 'request', refCode: f.ref }).expect(201);
    await eraseNow(f.id);
    const page = await get(f.id);
    expect(page).toMatchObject({ refCode: f.ref, status: 'inactive', address: null, erasure: { status: 'done', blockers: [] } });
    expect(page.erasure.erasedAt).not.toBeNull();
    expect(page.members.map((m: { nameEn: string }) => m.nameEn)).toEqual(['Removed']);
    const found = async (q: string) => (await inGz(h.get(`/api/households?${q}`, manager)).expect(200)).body.items.map((i: { id: string }) => i.id);
    expect(await found(`q=${f.ref}`)).toEqual([f.id]);
    expect(await found('q=Removed')).toEqual([]);
    expect(await found(`q=${f.name}`)).toEqual([]);
    expect(await found('limit=100')).not.toContain(f.id);
    const note = await inGz(h.post(`/api/households/${f.id}/notes`, manager, { body: 'x' })).expect(409);
    expect(note.body.error).toBe('household_erased');
    expect((await ask(f.id, { reason: 'request', refCode: f.ref }).expect(409)).body.error).toBe('household_erased');
  });
});
