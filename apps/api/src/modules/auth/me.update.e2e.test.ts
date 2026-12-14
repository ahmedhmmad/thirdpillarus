import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('PATCH /api/me (update your own profile)', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());

  it('needs a session', async () => {
    await h.withOrigin(h.http().patch('/api/me')).send({ locale: 'en' }).expect(401);
  });

  it('updates your own name and language and GET reflects it', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    const s = await h.login(u);
    const res = await h.patch('/api/me', s, { nameEn: '  New Name ', nameAr: 'اسم جديد', locale: 'en' }).expect(200);
    expect(res.body).toMatchObject({ id: u.id, email: u.email, name_en: 'New Name', name_ar: 'اسم جديد', locale: 'en' });
    expect(res.body.countries).toHaveLength(1);
    const got = (await h.get('/api/me', s).expect(200)).body;
    expect(got).toMatchObject({ name_en: 'New Name', name_ar: 'اسم جديد', locale: 'en' });
    await h.patch('/api/me', s, { nameAr: null }).expect(200);
    expect((await h.get('/api/me', s).expect(200)).body).toMatchObject({ name_en: 'New Name', name_ar: null, locale: 'en' });
  });

  it('is recorded by the row audit trigger for the caller', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    const s = await h.login(u);
    await h.patch('/api/me', s, { nameEn: 'Audited Name' }).expect(200);
    const rows = await h.admin<{ changed_fields: string[]; user_id: string }>(
      `select changed_fields, user_id from audit_log where table_name = 'users' and row_id = $1 and action = 'UPDATE' and after->>'name_en' = 'Audited Name'`, [u.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.changed_fields).toContain('name_en');
    expect(rows[0]!.user_id).toBe(u.id);
  });

  it('refuses an empty body and fields it may not change (422)', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    const s = await h.login(u);
    await h.patch('/api/me', s, {}).expect(422);
    await h.patch('/api/me', s, { email: 'x@example.org' }).expect(422);
    await h.patch('/api/me', s, { locale: 'en', id: '00000000-0000-4000-8000-000000000000' }).expect(422);
    await h.patch('/api/me', s, { nameEn: '   ' }).expect(422);
    await h.patch('/api/me', s, { locale: 'fr' }).expect(422);
    expect((await h.get('/api/me', s).expect(200)).body.email).toBe(u.email);
  });

  it("never changes another user's row", async () => {
    const a = await h.newUser([[gz, 'view_only']]);
    const b = await h.newUser([[gz, 'view_only']]);
    const before = await h.admin<{ name_en: string; locale: string }>(`select name_en, locale from users where id = $1`, [b.id]);
    await h.patch('/api/me', await h.login(a), { nameEn: 'Only Mine', locale: 'en' }).expect(200);
    expect(await h.admin(`select name_en, locale from users where id = $1`, [b.id])).toEqual(before);
  });
});
