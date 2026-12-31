import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('form settings (versioned per location)', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  let ip = 0;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
  });
  afterAll(() => h?.stop());
  const admin = async (country = gz) => h.login(await h.newUser([[country, 'system_admin']]));
  const reset = (country: string) => h.admin(`delete from form_versions where country_id = $1`, [country]);
  const base = (c: string) => `/api/form-settings/${c}`;
  const state = (c: string) => h.admin<{ version: number; status: string }>(`select version, status from form_versions where country_id = $1 order by version`, [c]);
  const labels = { area: { labelEn: 'District' } };

  it('save draft then publish makes v1 published', async () => {
    await reset(eg);
    const a = await admin(eg);
    const d = await h.put(`${base(eg)}/draft`, a, { overrides: labels }).expect(200);
    expect(d.body).toMatchObject({ version: 1, status: 'draft', overrides: labels });
    const p = await h.post(`${base(eg)}/publish`, a, { note: 'first' }).expect(200);
    expect(p.body).toMatchObject({ version: 1, status: 'published', note: 'first' });
    const g = await h.get(base(eg), a).expect(200);
    expect(g.body.published.version).toBe(1);
    expect(g.body.draft).toBeNull();
    const pub = await h.withOrigin(h.http().get('/api/public/form/EG')).set('x-bms-client-ip', `192.0.2.${++ip}`).expect(200);
    expect(pub.body).toEqual({ version: 1, overrides: labels });
  });

  it('the public read has no version before anything is published, and never shows a draft', async () => {
    await reset(eg);
    const a = await admin(eg);
    const get = (u: string) => h.withOrigin(h.http().get(u)).set('x-bms-client-ip', `192.0.2.${++ip}`);
    expect((await get('/api/public/form/EG').expect(200)).body).toEqual({ version: null, overrides: {} });
    await h.put(`${base(eg)}/draft`, a, { overrides: labels }).expect(200);
    expect((await get('/api/public/form/EG').expect(200)).body).toEqual({ version: null, overrides: {} });
    await get('/api/public/form/EG?version=1').expect(404);
    await get('/api/public/form/ZZ').expect(404);
    await h.post(`${base(eg)}/publish`, a, {}).expect(200);
    await h.put(`${base(eg)}/draft`, a, { overrides: { area: { labelEn: 'Zone' } } }).expect(200);
    await h.post(`${base(eg)}/publish`, a, {}).expect(200);
    expect((await get('/api/public/form/EG?version=1').expect(200)).body).toEqual({ version: 1, overrides: labels }); // archived: still served
    expect((await get('/api/public/form/EG').expect(200)).body.version).toBe(2);
  });

  it('second publish archives the first', async () => {
    await reset(gz);
    const a = await admin();
    await h.put(`${base(gz)}/draft`, a, { overrides: labels }).expect(200);
    await h.post(`${base(gz)}/publish`, a, {}).expect(200);
    const d2 = await h.put(`${base(gz)}/draft`, a, { overrides: { area: { labelEn: 'Zone' } } }).expect(200);
    expect(d2.body.version).toBe(2);
    await h.post(`${base(gz)}/publish`, a, {}).expect(200);
    expect(await state(gz)).toEqual([{ version: 1, status: 'archived' }, { version: 2, status: 'published' }]);
    const g = await h.get(base(gz), a).expect(200);
    expect(g.body.history.map((v: { version: number }) => v.version)).toEqual([2, 1]);
  });

  it('restore copies overrides into draft', async () => {
    await reset(gz);
    const a = await admin();
    await h.put(`${base(gz)}/draft`, a, { overrides: labels }).expect(200);
    await h.post(`${base(gz)}/publish`, a, {}).expect(200);
    await h.put(`${base(gz)}/draft`, a, { overrides: { area: { labelEn: 'Zone' } } }).expect(200);
    await h.post(`${base(gz)}/publish`, a, {}).expect(200);
    const r = await h.post(`${base(gz)}/restore/1`, a).expect(200);
    expect(r.body).toMatchObject({ version: 3, status: 'draft', overrides: labels });
    expect((await state(gz)).map((s) => s.status)).toEqual(['archived', 'published', 'draft']); // not published
    const again = await h.post(`${base(gz)}/restore/2`, a).expect(200); // an existing draft is overwritten
    expect(again.body).toMatchObject({ version: 3, overrides: { area: { labelEn: 'Zone' } } });
    await h.post(`${base(gz)}/restore/99`, a).expect(404);
  });

  it('publish with no draft → 400 form_no_draft', async () => {
    await reset(gz);
    const r = await h.post(`${base(gz)}/publish`, await admin(), {}).expect(400);
    expect(r.body.error).toBe('form_no_draft');
  });

  it('PUT with required:false on national_id → 400 form_question_locked', async () => {
    await reset(gz);
    const a = await admin();
    const r = await h.put(`${base(gz)}/draft`, a, { overrides: { 'member.name': { required: false } } }).expect(400);
    expect(r.body.error).toBe('form_question_locked');
    expect(r.body.params.question).toContain('Full name');
    // the ID number is required on every form (owner's field list, 2026-12-30): refused
    await h.put(`${base(gz)}/draft`, a, { overrides: { 'member.idNumber': { required: false } } }).expect(400);
    // locked and required on the public form only (phone): refused
    await h.put(`${base(gz)}/draft`, a, { overrides: { phone: { required: false } } }).expect(400);
    // a question that is not locked may be made optional
    await h.put(`${base(gz)}/draft`, a, { overrides: { area: { required: false } } }).expect(200);
  });

  it('user without form_editor → 403', async () => {
    const v = await h.login(await h.newUser([[gz, 'view_only']]));
    await h.get(base(gz), v).expect(403);
    await h.put(`${base(gz)}/draft`, v, { overrides: {} }).expect(403);
    const other = await h.login(await h.newUser([[eg, 'country_manager']])); // form_editor in another country only
    await h.get(base(gz), other).expect(403);
  });

  it('concurrent publish leaves exactly one published row', async () => {
    await reset(gz);
    const a = await admin();
    const a2 = await admin();
    await h.put(`${base(gz)}/draft`, a, { overrides: labels }).expect(200);
    // Hold the draft row so both publishes pass the "is there a draft" check and wait on it, as two admins clicking together would.
    const holder = new pg.Client({ connectionString: h.db.url });
    await holder.connect();
    await holder.query('begin');
    await holder.query(`select 1 from form_versions where country_id = $1 and status = 'draft' for update`, [gz]);
    const pending = [h.post(`${base(gz)}/publish`, a, {}), h.post(`${base(gz)}/publish`, a2, {})].map((r) => r.then((x) => x));
    await new Promise((r) => setTimeout(r, 1500));
    await holder.query('commit');
    await holder.end();
    const rs = await Promise.all(pending);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(rs.find((r) => r.status === 409)!.body.error).toBe('form_publish_conflict');
    expect((await state(gz)).filter((s) => s.status === 'published')).toHaveLength(1);
  });

  it('stale updatedAt → 409 form_draft_changed', async () => {
    await reset(gz);
    const a = await admin();
    const d1 = await h.put(`${base(gz)}/draft`, a, { overrides: labels }).expect(200);
    const d2 = await h.put(`${base(gz)}/draft`, a, { overrides: { area: { labelEn: 'B' } }, updatedAt: d1.body.updatedAt }).expect(200);
    expect(d2.body.updatedAt).not.toBe(d1.body.updatedAt);
    const r = await h.put(`${base(gz)}/draft`, a, { overrides: { area: { labelEn: 'C' } }, updatedAt: d1.body.updatedAt }).expect(409);
    expect(r.body.error).toBe('form_draft_changed');
    const gone = await h.put(`${base(gz)}/draft`, a, { overrides: {}, updatedAt: '2020-01-01T00:00:00.000000Z' }).expect(409);
    expect(gone.body.error).toBe('form_draft_changed');
  });

  it('DELETE draft removes it', async () => {
    await reset(gz);
    const a = await admin();
    await h.put(`${base(gz)}/draft`, a, { overrides: labels }).expect(200);
    await h.del(`${base(gz)}/draft`, a).expect(200);
    expect(await state(gz)).toEqual([]);
    expect((await h.get(base(gz), a).expect(200)).body.draft).toBeNull();
    expect((await h.admin<{ n: number }>(`select count(*)::int n from audit_log where kind = 'business' and action = 'form_draft_discarded'`))[0]!.n).toBeGreaterThan(0);
  });

  it('every write is audited', async () => {
    await reset(gz);
    const a = await admin();
    await h.put(`${base(gz)}/draft`, a, { overrides: labels }).expect(200);
    await h.post(`${base(gz)}/publish`, a, {}).expect(200);
    const rows = await h.admin<{ action: string }>(`select distinct action from audit_log where kind = 'business' and action like 'form_%'`);
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['form_draft_saved', 'form_published']));
    expect((await h.admin<{ n: number }>(`select count(*)::int n from audit_log where kind = 'row' and table_name = 'form_versions'`))[0]!.n).toBeGreaterThan(0);
  });
});
