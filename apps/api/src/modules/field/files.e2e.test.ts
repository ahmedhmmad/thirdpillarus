import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** Signature and photo uploads: declare, presign, PUT, complete (Phase 3c, Task 7). */
describe('field files', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string, issuer: string;
  let n = 0;
  const deviceId = () => `00000000-0000-4000-8000-${String(++n + 0x7000).toString(16).padStart(12, '0')}`;

  const phone = async (roles: Array<[string, string]>) => {
    const u = await h.newUser(roles);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;

  async function setup(count = 2) {
    const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,'zakat_and_sadaqah','pool','household','ILS') returning id`, [gz, `FL-${randomUUID().slice(0, 8)}`, programId, today, locationId]))[0]!.id;
    await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000)`, [d]);
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
      select $1,'active','single_mother','staff','ar', 'HH-' || $2 || '-' || g from generate_series(1, $3::int) g returning id`, [gz, randomUUID().slice(0, 6), count])).map((r) => r.id);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) select $1, h, 'head', 'Head' from unnest($2::uuid[]) h`, [gz, hh]);
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) select $1, $2, h from unnest($3::uuid[]) h`, [gz, d, hh]);
    await h.admin(`update distributions set recipients_total = $2 where id = $1`, [d, count]);
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) select $1, h, 'family', sha256(('family-' || h)::text::bytea), $3 from unnest($2::uuid[]) h`, [gz, hh, issuer]);
    await h.admin(`update distributions set status = 'scheduled' where id = $1`, [d]);
    const recs = await h.admin<{ id: string; household_id: string; head: string }>(
      `select r.id, r.household_id, (select p.id from persons p where p.household_id = r.household_id) as head from distribution_recipients r where r.distribution_id = $1 order by r.household_id`, [d]);
    return { id: d, recs };
  }
  type Dist = Awaited<ReturnType<typeof setup>>;

  /** A handover that declares a signature (the PNG bytes given) and optionally a thumbprint, sent through the sync. */
  async function handover(p: Phone, d: Dist, i: number, files: Array<{ kind: string; bytes: Buffer }> = [{ kind: 'signature', bytes: PNG }]) {
    const hash = (await h.admin<{ h: string }>(`select encode(sha256(('family-' || $1::text)::bytea), 'hex') as h`, [d.recs[i]!.household_id]))[0]!.h;
    const id = randomUUID();
    const r = await p.post('/api/field/sync', {
      batchId: randomUUID(), deviceId: p.device,
      items: [{
        type: 'collection', distributionId: d.id,
        collection: {
          id, recipientId: d.recs[i]!.id, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: d.recs[i]!.head,
          identityChecked: true, receipt: 'signature', tokenHash: hash, deviceId: p.device,
          files: files.map((f) => ({ kind: f.kind, sha256: sha(f.bytes), size: f.bytes.length })),
        },
      }],
    });
    expect(r.status).toBe(201);
    expect(['accepted', 'duplicate']).toContain(r.body.items[0].status);
    return id;
  }
  const TYPE: Record<string, string> = { signature: 'image/png', signature_strokes: 'application/json', thumbprint: 'image/jpeg' };
  const declare = (collectionId: string, kind: string, bytes: Buffer) => ({ collectionId, kind, sha256: sha(bytes), size: bytes.length, contentType: TYPE[kind] });
  const fileRow = async (collectionId: string, kind = 'signature') => (await h.admin<{ uploaded_at: Date | null; s3_key: string }>(`select uploaded_at, s3_key from collection_files where collection_id = $1 and kind = $2`, [collectionId, kind]))[0]!;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    issuer = (await h.newUser([[gz, 'country_manager']])).id;
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it('a handover creates one row per declared file, with an S3 key under collections/', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0, [{ kind: 'signature', bytes: PNG }, { kind: 'signature_strokes', bytes: Buffer.from('{"s":[]}') }]);
    const rows = await h.admin<{ kind: string; s3_key: string; uploaded_at: Date | null; content_type: string }>(`select kind, s3_key, uploaded_at, content_type from collection_files where collection_id = $1 order by kind`, [c]);
    expect(rows.map((r) => r.kind)).toEqual(['signature', 'signature_strokes']);
    expect(rows[0]).toMatchObject({ s3_key: `collections/${gz}/${d.id}/${c}/signature`, uploaded_at: null, content_type: 'image/png' });
    // the same handover sent again adds nothing
    await p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [{ type: 'collection', distributionId: d.id, collection: { id: c, recipientId: d.recs[0]!.id, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: d.recs[0]!.head, identityChecked: true, receipt: 'signature', deviceId: p.device } }] });
    expect(await h.admin(`select 1 from collection_files where collection_id = $1`, [c])).toHaveLength(2);
  });

  it('presigns a declared file for five minutes, and completes it once the bytes are stored', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    const r = await p.post('/api/field/files/presign', declare(c, 'signature', PNG));
    expect(r.status).toBe(201);
    expect(r.body.url).toContain('memory://put/');
    expect(h.files.puts.at(-1)).toMatchObject({ key: `collections/${gz}/${d.id}/${c}/signature`, contentType: 'image/png', size: PNG.length });
    const ms = new Date(r.body.expiresAt).getTime() - Date.now();
    expect(ms).toBeGreaterThan(4 * 60_000);
    expect(ms).toBeLessThanOrEqual(5 * 60_000);
    h.files.put(`collections/${gz}/${d.id}/${c}/signature`, PNG, 'image/png');
    const done = await p.post('/api/field/files/complete', { collectionId: c, kind: 'signature' });
    expect(done.status).toBe(200);
    expect((await fileRow(c)).uploaded_at).not.toBeNull();
    // sent again: still fine, also after the stored object was swapped behind our back (it is not read again)
    h.files.put(`collections/${gz}/${d.id}/${c}/signature`, Buffer.from('swapped'), 'image/png');
    expect((await p.post('/api/field/files/complete', { collectionId: c, kind: 'signature' })).status).toBe(200);
    // and no new PUT is handed out for a file that already reached the server
    const again = await p.post('/api/field/files/presign', declare(c, 'signature', PNG));
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: 'file_already_uploaded', params: { kind: 'signature' } });
    expect(h.files.puts.filter((x) => x.key.endsWith(`${c}/signature`))).toHaveLength(1);
  });

  it('refuses a file the handover did not declare (file_not_expected), also for an unknown handover', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    const r = await p.post('/api/field/files/presign', declare(c, 'thumbprint', Buffer.from('jpg')));
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('file_not_expected');
    expect((await p.post('/api/field/files/complete', { collectionId: c, kind: 'thumbprint' })).body.error).toBe('file_not_expected');
    expect((await p.post('/api/field/files/presign', declare(randomUUID(), 'signature', PNG))).body.error).toBe('file_not_expected');
  });

  it('refuses a hash, size or type that differs from the declaration when presigning (file_mismatch)', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    for (const over of [{ sha256: sha(Buffer.from('x')) }, { size: PNG.length + 1 }, { contentType: 'image/jpeg' }]) {
      const r = await p.post('/api/field/files/presign', { ...declare(c, 'signature', PNG), ...over });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ error: 'file_mismatch', params: { kind: 'signature' } });
    }
  });

  it('a body whose hash differs completes as file_mismatch and uploaded_at stays null', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    h.files.put(`collections/${gz}/${d.id}/${c}/signature`, Buffer.from('not the signature at all'), 'image/png');
    const r = await p.post('/api/field/files/complete', { collectionId: c, kind: 'signature' });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'file_mismatch', params: { kind: 'signature' } });
    expect((await fileRow(c)).uploaded_at).toBeNull();
    // nothing stored at all is the same refusal
    const d2 = await setup();
    const c2 = await handover(p, d2, 0);
    expect((await p.post('/api/field/files/complete', { collectionId: c2, kind: 'signature' })).body.error).toBe('file_mismatch');
  });

  it('an upload cut off and sent again from the start completes', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const bytes = Buffer.alloc(4096, 7);
    const c = await handover(p, d, 0, [{ kind: 'thumbprint', bytes }]);
    const key = `collections/${gz}/${d.id}/${c}/thumbprint`;
    expect((await p.post('/api/field/files/presign', declare(c, 'thumbprint', bytes))).status).toBe(201);
    expect((await p.post('/api/field/files/presign', declare(c, 'thumbprint', bytes))).status).toBe(201); // a repeat before completion still works
    h.files.put(key, bytes.subarray(0, 1000), 'image/jpeg'); // the connection dropped part way
    const cut = await p.post('/api/field/files/complete', { collectionId: c, kind: 'thumbprint' });
    expect(cut.body.error).toBe('file_mismatch');
    expect((await fileRow(c, 'thumbprint')).uploaded_at).toBeNull();
    // again from the start
    expect((await p.post('/api/field/files/presign', declare(c, 'thumbprint', bytes))).status).toBe(201);
    h.files.put(key, bytes, 'image/jpeg');
    expect((await p.post('/api/field/files/complete', { collectionId: c, kind: 'thumbprint' })).status).toBe(200);
    expect((await fileRow(c, 'thumbprint')).uploaded_at).not.toBeNull();
  });

  it('only the staff member who made the handover, or a Country Manager of the country, may send its files', async () => {
    const owner = await phone([[gz, 'case_worker']]);
    const other = await phone([[gz, 'case_worker']]);
    const lead = await phone([[gz, 'country_manager']]);
    const d = await setup();
    const c = await handover(owner, d, 0);
    const refused = await other.post('/api/field/files/presign', declare(c, 'signature', PNG));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: 'queue_owner_only', params: { needsRole: 'Country Manager' } });
    expect((await lead.post('/api/field/files/presign', declare(c, 'signature', PNG))).status).toBe(201);
    const nobody = await phone([[gz, 'view_only']]);
    expect((await nobody.post('/api/field/files/presign', declare(c, 'signature', PNG))).body.error).toBe('permission_denied');
  });

  it('stays open below the minimum app version, like the sync', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    const old = process.env.FIELD_APP_MIN_VERSION;
    process.env.FIELD_APP_MIN_VERSION = '9.0.0';
    try {
      expect((await p.post('/api/field/files/presign', declare(c, 'signature', PNG))).status).toBe(201);
      expect((await p.get('/api/field/config')).status).toBe(426);
    } finally {
      if (old === undefined) delete process.env.FIELD_APP_MIN_VERSION; else process.env.FIELD_APP_MIN_VERSION = old;
    }
  });

  it('shows the duplicate pair file links only to a records holder, and only once uploaded', async () => {
    const a = await phone([[gz, 'case_worker']]);
    const b = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c1 = await handover(a, d, 0);
    const c2 = await handover(b, d, 0, [{ kind: 'signature', bytes: Buffer.from('second png') }, { kind: 'thumbprint', bytes: Buffer.from('thumb') }]);
    h.files.put(`collections/${gz}/${d.id}/${c1}/signature`, PNG, 'image/png');
    expect((await a.post('/api/field/files/complete', { collectionId: c1, kind: 'signature' })).status).toBe(200);
    h.files.put(`collections/${gz}/${d.id}/${c2}/signature`, Buffer.from('second png'), 'image/png');
    expect((await b.post('/api/field/files/complete', { collectionId: c2, kind: 'signature' })).status).toBe(200);
    // the thumbprint of the second handover never arrived: no link for it

    const withRecords: Session = await h.login(await h.newUser([[gz, 'country_manager']]));
    const blindUser = await h.newUser([[gz, 'country_manager']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'records','revoke')`, [blindUser.id, gz]);
    const noRecords: Session = await h.login(blindUser);
    const see = await h.get(`/api/distribution-review/duplicates/${c2}`, withRecords).set('x-country-id', gz);
    expect(see.status).toBe(200);
    expect(see.body.first.files.signature).toContain(`collections%2F${gz}%2F${d.id}%2F${c1}%2Fsignature`);
    expect(see.body.second.files.signature).toContain(`${c2}%2Fsignature`);
    expect(see.body.second.files.thumbprint).toBeUndefined();
    const hidden = await h.get(`/api/distribution-review/duplicates/${c2}`, noRecords).set('x-country-id', gz);
    expect(hidden.status).toBe(200);
    expect(hidden.body.first.files).toEqual({});
    expect(hidden.body.second.files).toEqual({});
  });

  it('shows the links on the household history for a records holder only', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    h.files.put(`collections/${gz}/${d.id}/${c}/signature`, PNG, 'image/png');
    await p.post('/api/field/files/complete', { collectionId: c, kind: 'signature' });
    const hh = d.recs[0]!.household_id;
    const worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const seen = (await h.get(`/api/households/${hh}/distributions`, worker).set('x-country-id', gz)).body.find((x: { id: string }) => x.id === d.id);
    expect(seen.files.signature).toContain('memory://get/');
    const blindUser = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'records','revoke')`, [blindUser.id, gz]);
    const blind = await h.login(blindUser);
    const none = (await h.get(`/api/households/${hh}/distributions`, blind).set('x-country-id', gz)).body.find((x: { id: string }) => x.id === d.id);
    expect(none.files).toEqual({});
  });
});
