import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIELD_CLIENT, startHarness } from '../../../test/harness';

describe('countries and programs', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string, wb: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    wb = h.country('WB');
  });
  afterAll(() => h?.stop());

  it('GET /countries works for any signed-in user, scoped to their countries', async () => {
    const u = await h.login(await h.newUser([[gz, 'view_only']]));
    const res = await h.get('/api/countries', u).expect(200);
    expect(res.body.items.map((c: { code: string }) => c.code)).toEqual(['GZ']);
    await h.withOrigin(h.http().get('/api/countries')).expect(401);
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    expect((await h.get('/api/countries', a).expect(200)).body.items).toHaveLength(3);
  });

  it('settings PATCH needs country_settings; merges settings', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    await h.patch(`/api/countries/${gz}/settings`, cm, { settings: { a: 1 } }).expect(403);
    await h.patch(`/api/countries/${gz}/settings`, a, { settings: { a: 1 }, reason: 'init' }).expect(200);
    const res = await h.patch(`/api/countries/${gz}/settings`, a, { settings: { b: 2 }, reason: 'more' }).expect(200);
    expect(res.body.settings).toEqual({ a: 1, b: 2 });
    await h.patch(`/api/countries/${gz}/settings`, a, { settings: { c: 3 } }).expect(200); // no reason needed for routine settings
    await h.patch(`/api/countries/${gz}/settings`, a, { settings: 'nope', reason: 'x' }).expect(422);
  });

  it('programs: create, list, attach to a country', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    await h.post('/api/programs', cm, { code: 'food', nameAr: 'غذاء', nameEn: 'Food' }).expect(403);
    const p = await h.post('/api/programs', a, { code: 'food', nameAr: 'غذاء', nameEn: 'Food' }).expect(201);
    const dup = await h.post('/api/programs', a, { code: 'food', nameAr: 'غذاء', nameEn: 'Food' }).expect(409);
    expect(dup.body).toMatchObject({ error: 'program_code_exists', code: 'food', message: expect.stringContaining('different code') });
    await h.post(`/api/programs/${p.body.id}/countries`, a, { countryId: eg }).expect(201);
    await h.post(`/api/programs/${p.body.id}/countries`, a, { countryId: eg }).expect(201); // idempotent
    expect(await h.admin(`select 1 from program_countries where program_id=$1`, [p.body.id])).toHaveLength(1);
    const list = await h.get('/api/programs?limit=1', a).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].countryIds).toEqual([eg]);
  });

  it('programs: in the order they were made, also from page to page', async () => {
    // as the migration that added the Egypt programs does: one insert, a millisecond apart
    await h.admin(`insert into programs (code, name_ar, name_en, created_at) select 'order_' || n, 'x', 'Order ' || n, now() + n * interval '1 millisecond' from generate_series(1, 9) n`);
    const made = (await h.admin<{ id: string }>('select id from programs order by created_at, id')).map((r) => r.id);
    const ids = (r: { body: { items: Array<{ id: string }> } }) => r.body.items.map((x) => x.id);
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const full = await h.get('/api/programs?limit=200', a).expect(200);
    expect(full.body.items.slice(-9).map((x: { code: string }) => x.code)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `order_${n}`));
    expect(ids(full)).toEqual(made);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const r = await h.get(`/api/programs?limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, a).expect(200);
      paged.push(...ids(r));
      cursor = r.body.nextCursor;
    } while (cursor);
    expect(paged).toEqual(made);
  });

  it('programs: approvers read only the active programs of their countries; others get 403; writes still need programs', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const cmGz = await h.login(await h.newUser([[gz, 'country_manager']]));
    const cw = await h.login(await h.newUser([[gz, 'case_worker']]));
    const mk = async (code: string, body: Record<string, unknown> = {}) => (await h.post('/api/programs', a, { code, nameAr: code, nameEn: code, ...body }).expect(201)).body.id as string;
    const inGz = await mk('gz_only');
    const inEg = await mk('eg_only');
    const off = await mk('gz_off', { active: false });
    await h.post(`/api/programs/${inGz}/countries`, a, { countryId: gz }).expect(201);
    await h.post(`/api/programs/${inEg}/countries`, a, { countryId: eg }).expect(201);
    await h.post(`/api/programs/${off}/countries`, a, { countryId: gz }).expect(201);
    const res = await h.get('/api/programs', cmGz).expect(200);
    expect(res.body.items.map((p: { id: string }) => p.id)).toEqual([inGz]);
    expect(res.body.items[0].countryIds).toEqual([gz]);
    expect((await h.get('/api/programs', a).expect(200)).body.items.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining([inGz, inEg, off]));
    // Case Workers (assistance_log) and Finance (ledger_record_spend) read the same way, for Log assistance.
    expect((await h.get('/api/programs', cw).expect(200)).body.items.map((p: { id: string }) => p.id)).toEqual([inGz]);
    const fin = await h.login(await h.newUser([[gz, 'finance']]));
    expect((await h.get('/api/programs', fin).expect(200)).body.items.map((p: { id: string }) => p.id)).toEqual([inGz]);
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await h.get('/api/programs', viewer).expect(200); // read-only (By program); no write below
    const reviewer = await h.login(await h.newUser([[gz, 'sharia_reviewer']]));
    await h.get('/api/programs', reviewer).expect(403);
    await h.post('/api/programs', cmGz, { code: 'x', nameAr: 'x', nameEn: 'x' }).expect(403);
    await h.post('/api/programs', cw, { code: 'x', nameAr: 'x', nameEn: 'x' }).expect(403);
    await h.post(`/api/programs/${inGz}/countries`, cmGz, { countryId: eg }).expect(403);
  });

  it('programs: one-off is set on create (default monthly) and flipped by PATCH with programs only; audited', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const cw = await h.login(await h.newUser([[gz, 'case_worker']]));
    const monthly = await h.post('/api/programs', a, { code: 'pt_monthly', nameAr: 'ش', nameEn: 'Monthly' }).expect(201);
    expect(monthly.body.oneOff).toBe(false);
    const once = await h.post('/api/programs', a, { code: 'pt_once', nameAr: 'م', nameEn: 'Once', oneOff: true }).expect(201);
    expect(once.body.oneOff).toBe(true);
    await h.post(`/api/programs/${once.body.id}/countries`, a, { countryId: gz }).expect(201);
    const cwRow = (await h.get('/api/programs', cw).expect(200)).body.items.find((p: { id: string }) => p.id === once.body.id);
    expect(cwRow.oneOff).toBe(true);

    await h.patch(`/api/programs/${monthly.body.id}`, cw, { oneOff: true }).expect(403);
    const flipped = await h.patch(`/api/programs/${monthly.body.id}`, a, { oneOff: true }).expect(200);
    expect(flipped.body).toMatchObject({ id: monthly.body.id, oneOff: true });
    expect((await h.admin<{ one_off: boolean }>(`select one_off from programs where id=$1`, [monthly.body.id]))[0]!.one_off).toBe(true);
    const audit = await h.admin<{ n: number }>(
      `select count(*)::int as n from audit_log where table_name='programs' and row_id=$1 and action='UPDATE' and changed_fields = '{one_off}'`, [monthly.body.id]);
    expect(audit[0]!.n).toBe(1);

    // program fit settings: default off, set by PATCH with programs only, each change audited
    expect(monthly.body).toMatchObject({ chooseChildren: false, extraCashDetails: false });
    await h.patch(`/api/programs/${monthly.body.id}`, cw, { chooseChildren: true }).expect(403);
    const kids = await h.patch(`/api/programs/${monthly.body.id}`, a, { chooseChildren: true }).expect(200);
    expect(kids.body).toMatchObject({ oneOff: true, chooseChildren: true, extraCashDetails: false });
    const cash = await h.patch(`/api/programs/${monthly.body.id}`, a, { extraCashDetails: true, chooseChildren: false }).expect(200);
    expect(cash.body).toMatchObject({ oneOff: true, chooseChildren: false, extraCashDetails: true });
    const fitAudit = await h.admin<{ f: string[] }>(
      `select changed_fields as f from audit_log where table_name='programs' and row_id=$1 and action='UPDATE' order by id`, [monthly.body.id]);
    expect(fitAudit.map((r) => r.f)).toEqual([['one_off'], ['choose_children'], ['choose_children', 'extra_cash_details']]);

    await h.patch(`/api/programs/${monthly.body.id}`, a, {}).expect(422);
    await h.patch(`/api/programs/${monthly.body.id}`, a, { oneOff: 'yes' }).expect(422);
    const none = '00000000-0000-4000-8000-000000000000';
    const missing = await h.patch(`/api/programs/${none}`, a, { oneOff: true }).expect(404);
    expect(missing.body).toMatchObject({ error: 'program_not_found', programId: none });
    expect(missing.body.message).toMatch(/program/i);
  });

  it("lock ends that country's sessions (non-admins whose countries are all locked)", async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const only = await h.login(await h.newUser([[wb, 'case_worker']]));
    const both = await h.login(await h.newUser([[wb, 'case_worker'], [eg, 'case_worker']]));
    const wbAdmin = await h.login(await h.newUser([[wb, 'system_admin']]));
    await h.get('/api/countries', only).expect(200);
    await h.post(`/api/countries/${wb}/lock`, a, {}).expect(422);
    await h.post(`/api/countries/${wb}/lock`, a, { reason: 'incident' }).expect(201);
    await h.get('/api/countries', only).expect(401); // immediate, not after the 60 s recheck
    const b = await h.get('/api/countries', both).expect(200);
    expect(b.body.items.map((c: { code: string }) => c.code)).toEqual(['EG']);
    await h.get('/api/countries', wbAdmin).expect(200); // admins exempt
    await h.post(`/api/countries/${wb}/lock`, a, { reason: 'again' }).expect(409);
  });

  it('one System Admin alone unlocks a country, even the one who locked it; the audit log says who', async () => {
    const adminUser = await h.newUser([[gz, 'system_admin']]);
    const other = await h.login(await h.newUser([[gz, 'system_admin']]));
    const admin = await h.login(adminUser);
    const cm = await h.login(await h.newUser([[eg, 'country_manager'], [gz, 'country_manager']]));
    const lockedAt = async () => (await h.admin<{ locked_at: Date | null }>(`select locked_at from countries where id=$1`, [eg]))[0]!.locked_at;

    await h.post(`/api/countries/${eg}/lock`, admin, { reason: 'drill' }).expect(201);
    await h.post(`/api/countries/${eg}/unlock`, cm, {}).expect(423); // a Country Manager cannot
    expect(await lockedAt()).not.toBeNull();

    const r = await h.post(`/api/countries/${eg}/unlock`, admin, {}).expect(201);
    expect(r.body).toEqual({ unlocked: true });
    expect(await lockedAt()).toBeNull();
    const audit = await h.admin<{ user_id: string }>(`select user_id from audit_log where action='country_unlock' and context->>'countryId'=$1`, [eg]);
    expect(audit.map((a) => a.user_id)).toEqual([adminUser.id]);
    await h.post(`/api/countries/${eg}/unlock`, admin, {}).expect(409); // not locked

    // another System Admin may open what this one locked
    await h.post(`/api/countries/${eg}/lock`, admin, { reason: 'drill 2' }).expect(201);
    await h.post(`/api/countries/${eg}/unlock`, other, {}).expect(201);
    expect(await lockedAt()).toBeNull();
  });

  it('a Country Manager given country_lock locks and unlocks their own country, and nothing else in it opens meanwhile', async () => {
    const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    const mgr = await h.newUser([[eg, 'country_manager']]);
    const plain = await h.login(await h.newUser([[eg, 'country_manager']]));
    const worker = await h.login(await h.newUser([[eg, 'case_worker']]));
    const twoCountries = await h.login(await h.newUser([[eg, 'case_worker'], [gz, 'case_worker']]));
    const give = (userId: string, effect: 'grant' | 'revoke') =>
      h.post(`/api/users/${userId}/overrides`, admin, { countryId: eg, permission: 'country_lock', effect, reason: 'trusted' });

    // not by default, and never to someone who is not a Country Manager
    await h.post(`/api/countries/${eg}/lock`, plain, { reason: 'x' }).expect(403);
    const cw = await h.newUser([[eg, 'case_worker']]);
    expect((await give(cw.id, 'grant')).status).toBeGreaterThanOrEqual(400);

    await give(mgr.id, 'grant').expect(201);
    const m = await h.login(mgr);
    await h.post(`/api/countries/${gz}/lock`, m, { reason: 'x' }).expect(403); // not their country
    await h.post(`/api/countries/${eg}/lock`, m, { reason: 'stolen phone' }).expect(201);

    // everyone else is out; someone with another country keeps working there; the manager stays, with the country closed
    await h.get('/api/me', worker).expect(401);
    await h.get('/api/me', plain).expect(401);
    expect((await h.get('/api/me', twoCountries).expect(200)).body.countries.map((c: { code: string }) => c.code)).toEqual(['GZ']);
    const me = (await h.get('/api/me', m).expect(200)).body;
    expect(me).toMatchObject({ countries: [], lockedCountries: [eg] });
    expect((await h.get('/api/countries', m).expect(200)).body.items.map((c: { code: string }) => c.code)).toEqual(['EG']);
    await h.get('/api/households', m).set('x-country-id', eg).expect(423);
    await h.patch(`/api/countries/${eg}/settings`, m, { settings: { x: 1 } }).expect(423);

    // also after signing in again; the phone app does not let them in
    const again = await h.login(mgr);
    const phone = await h.withOrigin(h.http().post('/api/auth/exchange'))
      .send({ idToken: await h.sign({ sub: mgr.sub, email: mgr.email, email_verified: true }, FIELD_CLIENT), client: 'field', deviceId: '00000000-0000-4000-8000-00000000000a' });
    expect(phone.status).toBe(403);
    await h.post(`/api/countries/${eg}/unlock`, again, {}).expect(201);
    const back = (await h.get('/api/me', again).expect(200)).body; // at once, not after the 60 s recheck
    expect(back).toMatchObject({ countries: [{ code: 'EG' }], lockedCountries: [] });

    // taken away: they can neither unlock nor stay
    await h.post(`/api/countries/${eg}/lock`, admin, { reason: 'incident' }).expect(201);
    await give(mgr.id, 'revoke').expect(201);
    expect([401, 423]).toContain((await h.post(`/api/countries/${eg}/unlock`, again, {})).status);
    await h.post(`/api/countries/${eg}/unlock`, admin, {}).expect(201);
  });
});
