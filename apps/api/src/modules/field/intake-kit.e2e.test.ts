import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IntakeKitSchema, resolveForm, type FormOverrides } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const KIT = '/api/field/intake/kit';

/** What a phone downloads to register families without internet. */
describe('field intake kit', () => {
  let h: H;
  let gz: string, wb: string, admin: Session;
  let lock: (country: string, on: boolean) => Promise<void>;

  const phone = async (roles: Array<[string, string]>, version = '1.0.0') => {
    const u = await h.newUser(roles);
    const device = randomUUID();
    let token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>, c = gz) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', version).set('x-country-id', c);
    const post = (p: string, b: object) => set(h.withOrigin(h.http().post(p))).send(b);
    expect((await post('/api/field/devices', { deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: version })).status).toBe(201);
    return {
      u, device, post,
      kit: (c?: string) => set(h.withOrigin(h.http().get(KIT)), c),
      get: (p: string, c?: string) => set(h.withOrigin(h.http().get(p)), c),
      signIn: async () => { token = await h.loginField(u, device); },
      expire: () => h.admin(`update sessions set created_at = created_at - interval '3 days', last_seen_at = last_seen_at - interval '3 days' where device_id = $1`, [device]),
      issued: () => h.admin<{ country_id: string; first_issued_at: Date; issued_at: Date }>(`select country_id, first_issued_at, issued_at from field_intake_kits where device_id = $1 and user_id = $2`, [device, u.id]),
    };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;
  /** The kit, read with the contract. */
  const kitOf = async (p: Phone, c?: string) => {
    const r = await p.kit(c);
    expect(r.status).toBe(200);
    const k = IntakeKitSchema.parse(r.body);
    if (k.wipe !== null) throw new Error('the country is locked');
    return k;
  };
  const answer = async (r: ReturnType<Phone['kit']>) => { const x = await r; return [x.status, x.body.error]; };
  const locked = async (country: string, run: () => Promise<void>) => {
    await lock(country, true);
    try { await run(); } finally { await lock(country, false); }
  };
  const publish = async (version: number, overrides: FormOverrides) => {
    await h.admin(`update form_versions set status = 'archived' where country_id = $1 and status = 'published'`, [gz]);
    await h.admin(`insert into form_versions (country_id, version, status, overrides, created_by) values ($1,$2,'published',$3,(select id from users where is_system limit 1))`, [gz, version, JSON.stringify(overrides)]);
  };

  beforeAll(async () => {
    h = await startHarness();
    [gz, wb] = [h.country('GZ'), h.country('WB')];
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    lock = async (c, on) => { await h.post(`/api/countries/${c}/${on ? 'lock' : 'unlock'}`, admin, on ? { reason: 'drill' } : {}).expect(201); };
  }, 120_000);
  afterAll(() => h?.stop());
  afterEach(() => { delete process.env.FIELD_APP_MIN_VERSION; });

  it('intake-only staff get the kit and its document types', async () => {
    const p = await phone([[gz, 'intake_only']]);
    const r = await p.kit(gz.toUpperCase());
    expect(r.headers['cache-control']).toBe('no-store');
    const k = await kitOf(p);
    expect(k).toMatchObject({ countryId: gz, countryCode: 'GZ', phoneCode: '+970', currency: 'ILS', holdsMedical: false });
    expect(Math.abs(Date.parse(k.issuedAt) - Date.now())).toBeLessThan(60_000);
    expect(k.documentTypes).toContainEqual({ id: expect.any(String), nameEn: 'Birth Certificate', nameAr: 'شهادة الميلاد', fields: ['birth_certificate'] });
    expect(k.privacyNotice).toMatchObject({ version: 'v1.1', textEn: expect.stringContaining('We collect information'), textAr: expect.stringMatching(/[\u0600-\u06ff]/) });
    expect(k.messaging.whatsapp.textEn).toContain('WhatsApp');
    expect(k.messaging.sms.textEn).toContain('SMS');
    // nothing else of the country opens with it
    expect((await p.get('/api/document-types')).status).toBe(403);
  });

  it('System Admin gets permission_denied, naming the permission; so does a country without a role', async () => {
    const p = await phone([[gz, 'system_admin']]);
    const r = await p.kit();
    expect([r.status, r.body.error, r.body.params.missingPermission]).toEqual([403, 'permission_denied', 'intake']);
    expect(await answer((await phone([[wb, 'intake_only']])).kit(gz))).toEqual([403, 'country_not_allowed']);
    expect(await p.issued()).toEqual([]);
  });

  it('the questions are those of the published version, resolved for staff, or of the plain form when none is published', async () => {
    const p = await phone([[gz, 'intake_only']]);
    expect((await kitOf(p)).form).toEqual({ version: null, questions: resolveForm({}, 'staff') });
    const overrides: FormOverrides = { housing: { required: false }, area: { required: false } };
    await publish(3, overrides);
    try {
      const { form } = await kitOf(p);
      expect(form).toEqual({ version: 3, questions: resolveForm(overrides, 'staff') });
      expect(form.questions.housing!.required).toBe(false);
    } finally {
      await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    }
  });

  it('holdsMedical follows the grant, in this country only', async () => {
    const p = await phone([[gz, 'case_worker'], [wb, 'case_worker']]);
    expect((await kitOf(p)).holdsMedical).toBe(false);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [p.u.id, gz]);
    expect((await kitOf(p)).holdsMedical).toBe(true);
    expect((await kitOf(p, wb)).holdsMedical).toBe(false);
    await h.admin(`delete from user_permission_overrides where user_id = $1`, [p.u.id]);
    expect((await kitOf(p)).holdsMedical).toBe(false);
  });

  it('medical and switched-off document types are absent', async () => {
    const p = await phone([[gz, 'intake_only']]);
    await h.admin(`update document_types set active = false where name_en = 'Visa Document'`);
    try {
      const expected = await h.admin<{ id: string }>(`select id from document_types where active and area = 'general'`);
      const { documentTypes } = await kitOf(p);
      expect(documentTypes.map((t) => t.id).sort()).toEqual(expected.map((t) => t.id).sort());
      expect(documentTypes.map((t) => t.nameEn)).not.toContain('Visa Document');
      expect(documentTypes.map((t) => t.nameEn)).not.toContain('Surgical Records');
    } finally {
      await h.admin(`update document_types set active = true where name_en = 'Visa Document'`);
    }
  });

  it('a second call moves issued_at and keeps first_issued_at', async () => {
    const p = await phone([[gz, 'intake_only']]);
    const first = await kitOf(p);
    const [a] = await p.issued();
    expect(a).toMatchObject({ country_id: gz, first_issued_at: new Date(first.issuedAt), issued_at: new Date(first.issuedAt) });
    const second = await kitOf(p);
    const rows = await p.issued();
    expect(rows).toEqual([{ country_id: gz, first_issued_at: a!.first_issued_at, issued_at: new Date(second.issuedAt) }]);
    expect(Date.parse(second.issuedAt)).toBeGreaterThan(Date.parse(first.issuedAt));
  });

  it('a locked country answers "delete" and records no kit, also to an outdated app', async () => {
    const p = await phone([[gz, 'intake_only'], [wb, 'intake_only']]);
    await locked(gz, async () => {
      const r = await p.kit();
      expect([r.status, r.body]).toEqual([200, { wipe: 'lockdown' }]);
      expect(IntakeKitSchema.parse(r.body)).toEqual({ wipe: 'lockdown' });
      expect(await p.issued()).toEqual([]);
      expect((await kitOf(p, wb)).countryCode).toBe('WB');
      process.env.FIELD_APP_MIN_VERSION = '1.2.0';
      expect((await p.kit()).body).toEqual({ wipe: 'lockdown' });
      expect(await answer(p.kit(wb))).toEqual([426, 'app_update_required']);
    });
  });

  it('an ended sign-in on a phone that holds only a kit still hears the lock and can send; without a kit it is simply over', async () => {
    const [p, none] = [await phone([[gz, 'intake_only']]), await phone([[gz, 'intake_only']])];
    await kitOf(p);
    for (const x of [p, none]) await x.expire();
    expect((await p.kit()).status).toBe(401); // over, and nothing is locked
    const batch = (x: Phone) => ({ batchId: randomUUID(), deviceId: x.device, items: [{ type: 'collection', distributionId: randomUUID(), collection: { id: randomUUID() } }] });
    await locked(gz, async () => {
      const r = await p.kit();
      expect([r.status, r.body]).toEqual([200, { wipe: 'lockdown' }]);
      expect((await p.post('/api/field/sync', batch(p))).status).toBe(201);
      expect((await p.get('/api/households')).status).toBe(401);
      expect((await none.kit()).status).toBe(401);
      expect((await none.post('/api/field/sync', batch(none))).status).toBe(401);
    });
    // unlocked again: the old sign-in opens nothing, a new one gets the kit
    expect((await p.kit()).status).toBe(401);
    await p.signIn();
    await kitOf(p);
  });

  it('an outdated app gets 426, a revoked phone 403, a phone ordered wiped 410', async () => {
    const p = await phone([[gz, 'intake_only']]);
    process.env.FIELD_APP_MIN_VERSION = '1.2.0';
    expect(await answer(p.kit())).toEqual([426, 'app_update_required']);
    delete process.env.FIELD_APP_MIN_VERSION;
    await h.admin(`update devices set revoked_at = now(), revoked_by = user_id, revoke_reason = 'lost' where id = $1`, [p.device]);
    expect(await answer(p.kit())).toEqual([403, 'device_revoked']);
    const wiped = await phone([[gz, 'intake_only']]);
    await h.admin(`update devices set wipe_requested_at = now(), wipe_requested_by = user_id, wipe_reason = 'lost' where id = $1`, [wiped.device]);
    expect(await answer(wiped.kit())).toEqual([410, 'device_wipe']);
    for (const x of [p, wiped]) expect(await x.issued()).toEqual([]);
  });

  // last: it changes the text in use
  it('the wakalah label is the one in use now', async () => {
    const p = await phone([[gz, 'intake_only']]);
    const first = (await kitOf(p)).wakalah;
    expect(first).toMatchObject({ label: 'v0.1', approvedAt: null });
    const draft = await h.put('/api/wakalah/wording/draft', admin, { textEn: { ...first.textEn, statement: 'A new statement.' }, textAr: first.textAr }).expect(200);
    expect((await kitOf(p)).wakalah).toEqual(first); // a draft is shown to nobody
    const approved = await h.post('/api/wakalah/wording/approve', admin, { editedAt: draft.body.editedAt, reference: 'Test fatwa' });
    expect((await kitOf(p)).wakalah).toEqual({ label: 'v1.0', textEn: { ...first.textEn, statement: 'A new statement.' }, textAr: first.textAr, approvedAt: approved.body.approvedAt });
  });
});
