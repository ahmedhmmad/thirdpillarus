import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIELD_CLIENT, startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** Signature and photo uploads: declare, presign, PUT, complete (Phase 3c, Task 7). */
describe('field files', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string, issuer: string;
  let n = 0;
  const deviceId = () => `00000000-0000-4000-8000-${(++n + 0x7000).toString(16).padStart(12, '0')}`;

  const phone = async (roles: Array<[string, string]>) => {
    const u = await h.newUser(roles);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, token, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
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
  async function handover(p: Phone, d: Dist, i: number, files?: Array<{ kind: string; bytes: Buffer }>) {
    const item = await handoverItem(p, d, i, files);
    const r = await p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [item] });
    expect(r.status).toBe(201);
    expect(['accepted', 'duplicate']).toContain(r.body.items[0].status);
    return item.collection.id;
  }
  async function handoverItem(p: Phone, d: Dist, i: number, files: Array<{ kind: string; bytes: Buffer }> = [{ kind: 'signature', bytes: PNG }]) {
    const hash = (await h.admin<{ h: string }>(`select encode(sha256(('family-' || $1::text)::bytea), 'hex') as h`, [d.recs[i]!.household_id]))[0]!.h;
    return {
      type: 'collection', distributionId: d.id,
      collection: {
        id: randomUUID(), recipientId: d.recs[i]!.id, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: d.recs[i]!.head,
        identityChecked: true, receipt: 'signature', tokenHash: hash, deviceId: p.device,
        files: files.map((f) => ({ kind: f.kind, sha256: sha(f.bytes), size: f.bytes.length })),
      },
    };
  }
  /** Uploads a declared file: the bytes land in the store, then the phone completes it. */
  async function upload(p: Phone, d: Dist, c: string, kind: string, bytes: Buffer) {
    h.files.put(`collections/${gz}/${d.id}/${c}/${kind}`, bytes, TYPE[kind]);
    expect((await p.post('/api/field/files/complete', { collectionId: c, kind })).status).toBe(200);
  }
  const TYPE: Record<string, string> = { signature: 'image/png', signature_strokes: 'application/json', thumbprint: 'image/jpeg', family_photo:'image/jpeg', document:'image/jpeg' };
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

  it.each(['thumbprint','family_photo','document'])('%s upload cut off and sent again from the start completes', async (kind) => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const bytes = Buffer.alloc(4096, 7);
    const c = await handover(p, d, 0, [{ kind: kind, bytes }]);
    const key = `collections/${gz}/${d.id}/${c}/${kind}`;
    expect((await p.post('/api/field/files/presign', declare(c, kind, bytes))).status).toBe(201);
    expect((await p.post('/api/field/files/presign', declare(c, kind, bytes))).status).toBe(201); // a repeat before completion still works
    h.files.put(key, bytes.subarray(0, 1000), 'image/jpeg'); // the connection dropped part way
    const cut = await p.post('/api/field/files/complete', { collectionId: c, kind: kind });
    expect(cut.body.error).toBe('file_mismatch');
    expect((await fileRow(c, kind)).uploaded_at).toBeNull();
    // again from the start
    expect((await p.post('/api/field/files/presign', declare(c, kind, bytes))).status).toBe(201);
    h.files.put(key, bytes, 'image/jpeg');
    expect((await p.post('/api/field/files/complete', { collectionId: c, kind: kind })).status).toBe(200);
    expect((await fileRow(c, kind)).uploaded_at).not.toBeNull();
  });

  it('only the recording staff member may send receipt files', async () => {
    const owner = await phone([[gz, 'case_worker']]);
    const other = await phone([[gz, 'case_worker']]);
    const lead = await phone([[gz, 'country_manager']]);
    const d = await setup();
    const c = await handover(owner, d, 0);
    const refused = await other.post('/api/field/files/presign', declare(c, 'signature', PNG));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: 'queue_owner_only', params: { needsRole: 'Country Manager' } });
    expect((await lead.post('/api/field/files/presign', declare(c, 'signature', PNG))).status).toBe(403);
    const nobody = await phone([[gz, 'view_only']]);
    expect((await nobody.post('/api/field/files/presign', declare(c, 'signature', PNG))).body.error).toBe('permission_denied');
  });

  it('a person who lost the permission since may still send the files of their own recorded handover, and nothing else', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const colleague = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    const theirs = await handover(colleague, d, 1);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'distributions','revoke')`, [p.u.id, gz]);
    expect((await p.post('/api/field/files/presign', declare(c, 'signature', PNG))).status).toBe(201);
    await upload(p, d, c, 'signature', PNG);
    expect((await p.post('/api/field/files/presign', declare(theirs, 'signature', PNG))).body.error).toBe('permission_denied');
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

  it('accepts only the kinds, sizes and types a receipt may have', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const photo = Buffer.from('family');
    const c = await handover(p, d, 0, [{ kind: 'family_photo', bytes: photo }]);
    const ask = (over: object) => p.post('/api/field/files/presign', { ...declare(c, 'family_photo', photo), ...over });
    expect((await ask({ contentType: 'image/png' })).body.error).toBe('file_mismatch');
    for (const over of [{ contentType: 'application/pdf' }, { kind: 'passport' }, { size: 2_097_153 }, { size: 0 }]) expect((await ask(over)).status).toBe(422);
    // the stored object must have the declared type too
    h.files.put(`collections/${gz}/${d.id}/${c}/family_photo`, photo, 'text/html');
    expect((await p.post('/api/field/files/complete', { collectionId: c, kind: 'family_photo' })).body.error).toBe('file_mismatch');
    // and a handover cannot declare a larger file than that
    const big = await handoverItem(p, d, 1);
    big.collection.files[0]!.size = 2_097_153;
    const r = await p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [big] });
    expect(r.body.items[0]).toMatchObject({ status: 'rejected', error: 'sync_item_invalid' });
  });

  it('a relayed handover: the hub phone that sent it and the phone that recorded it may upload its files, nobody else', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const colleague = await phone([[gz, 'case_worker']]);
    const hub = await phone([[gz, 'country_manager']]);
    const otherLead = await phone([[gz, 'country_manager']]);
    const d = await setup();
    await h.admin('insert into distribution_staff (distribution_id, user_id) select $1, u from unnest($2::uuid[]) u', [d.id, [worker, colleague, hub, otherLead].map((p) => p.u.id)]);
    const path = `/api/field/distributions/${d.id}/package`;
    const pack = await worker.post(path);
    expect(pack.status).toBe(201);
    expect((await hub.post(path, { hubFingerprint: 'd'.repeat(64) })).status).toBe(201);
    const photo = Buffer.from('family');
    const item = await handoverItem(worker, d, 0, [{ kind: 'signature', bytes: PNG }, { kind: 'family_photo', bytes: photo }]);
    const c = item.collection.id;
    const sent = await hub.post('/api/field/sync', {
      batchId: randomUUID(), deviceId: hub.device,
      items: [{ ...item, type: 'hub_collection', relay: { staffId: worker.u.id, packageId: pack.body.packageId, token: pack.body.hubToken } }],
    });
    expect(sent.body.items[0].status).toBe('accepted');

    for (const p of [colleague, otherLead]) {
      const no = await p.post('/api/field/files/presign', declare(c, 'signature', PNG));
      expect(no.status).toBe(403);
      expect(no.body.error).toBe('queue_owner_only');
      expect((await p.post('/api/field/files/complete', { collectionId: c, kind: 'signature' })).status).toBe(403);
    }
    // the hub's owner on another phone of theirs is not the hub
    const spare = deviceId();
    const spareToken = await h.loginField(hub.u, spare);
    await h.admin(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','Pixel','14',$3)`, [spare, hub.u.id, VERSION]);
    const fromSpare = await h.withOrigin(h.http().post('/api/field/files/presign')).set('Authorization', `Bearer ${spareToken}`).set('X-Device-Id', spare).set('X-App-Version', VERSION)
      .send(declare(c, 'signature', PNG));
    expect(fromSpare.body.error).toBe('queue_owner_only');
    // a queue-only sign-in sends its own records only, also on the hub phone
    const only = await h.withOrigin(h.http().post('/api/auth/queue-exchange')).send({ idToken: await h.sign({ sub: hub.u.sub }, FIELD_CLIENT), deviceId: hub.device, itemIds: [c] });
    expect(only.status).toBe(201);
    const relayedOnly = await h.withOrigin(h.http().post('/api/field/files/presign')).set('Authorization', `Bearer ${only.body.token}`).set('X-Device-Id', hub.device).set('X-App-Version', VERSION)
      .send(declare(c, 'signature', PNG));
    expect(relayedOnly.status).toBe(403);
    expect(relayedOnly.body.error).toBe('queue_signin_denied');

    expect((await hub.post('/api/field/files/presign', declare(c, 'signature', PNG))).status).toBe(201);
    await upload(hub, d, c, 'signature', PNG);
    expect((await worker.post('/api/field/files/presign', declare(c, 'family_photo', photo))).status).toBe(201);
    await upload(worker, d, c, 'family_photo', photo);
    expect((await fileRow(c)).uploaded_at).not.toBeNull();
    // a handover the hub did not send stays with the phone that recorded it
    const own = await handover(worker, d, 1);
    expect((await hub.post('/api/field/files/presign', declare(own, 'signature', PNG))).body.error).toBe('queue_owner_only');
  });

  it('a queue-only sign-in of a deactivated person sends the files of a listed handover', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c = await handover(p, d, 0);
    const other = await handover(p, d, 1);
    await h.admin('update users set deactivated_at = now() where id = $1', [p.u.id]);
    const only = await h.withOrigin(h.http().post('/api/auth/queue-exchange')).send({ idToken: await h.sign({ sub: p.u.sub }, FIELD_CLIENT), deviceId: p.device, itemIds: [c] });
    expect(only.status).toBe(201);
    const post = (path: string, b: object) => h.withOrigin(h.http().post(path)).set('Authorization', `Bearer ${only.body.token}`).set('X-Device-Id', p.device).set('X-App-Version', VERSION).send(b);
    expect((await post('/api/field/files/presign', declare(c, 'signature', PNG))).status).toBe(201);
    h.files.put(`collections/${gz}/${d.id}/${c}/signature`, PNG, 'image/png');
    expect((await post('/api/field/files/complete', { collectionId: c, kind: 'signature' })).status).toBe(200);
    const no = await post('/api/field/files/presign', declare(other, 'signature', PNG));
    expect(no.status).toBe(403);
    expect(no.body.error).toBe('queue_signin_denied');
  });

  it('opens a family photo or document for a records holder only, for five minutes, and audits each opening', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const photo = Buffer.from('family');
    const doc = Buffer.from('id paper');
    const c = await handover(p, d, 0, [{ kind: 'signature', bytes: PNG }, { kind: 'family_photo', bytes: photo }, { kind: 'document', bytes: doc }]);
    await upload(p, d, c, 'signature', PNG);
    await upload(p, d, c, 'family_photo', photo);
    const viewer = await h.newUser([[gz, 'case_worker']]);
    const s = await h.login(viewer);
    const url = (kind: string, collection = c, dist = d.id) => `/api/distributions/${dist}/collections/${collection}/files/${kind}`;
    const open = (kind: string, collection = c, dist = d.id, country = gz, as: Session = s) => h.get(url(kind, collection, dist), as).set('x-country-id', country);
    const views = () => h.admin<{ user_id: string; context: object }>(`select user_id, context from audit_log where action = 'document_view' and context->>'collectionId' = $1`, [c]);

    const ok = await open('family_photo');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ url: expect.stringContaining(`collections%2F${gz}%2F${d.id}%2F${c}%2Ffamily_photo`) });
    expect(await views()).toEqual([{
      user_id: viewer.id, context: { collectionId: c, distributionId: d.id, householdId: d.recs[0]!.household_id, countryId: gz, kind: 'family_photo', area: 'distribution' },
    }]);

    // the lists name it, without a link, and only once it reached the server
    const history = (await h.get(`/api/households/${d.recs[0]!.household_id}/distributions`, s).set('x-country-id', gz)).body.find((x: { id: string }) => x.id === d.id);
    expect(history).toMatchObject({ collectionId: c, files: { attachments: ['family_photo'] } });
    expect(Object.keys(history.files).sort()).toEqual(['attachments', 'signature']);

    // not verified yet, never declared, unknown handover, another distribution, another country
    const elsewhere = await setup();
    const wb = h.country('WB');
    const both = await h.login(await h.newUser([[gz, 'case_worker'], [wb, 'case_worker']]));
    const plain = await handover(p, d, 1);
    for (const r of [await open('document'), await open('document', plain), await open('family_photo', randomUUID()), await open('family_photo', c, elsewhere.id), await open('family_photo', c, d.id, wb, both)]) {
      expect(r.status).toBe(404);
      expect(r.body.error).toBe('collection_file_not_found');
      expect(r.body.message).toMatch(/phone/);
    }
    // the signature and strokes are not opened this way
    for (const kind of ['signature', 'signature_strokes', 'thumbprint']) expect((await open(kind)).status).toBe(422);

    const blindUser = await h.newUser([[gz, 'country_manager']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'records','revoke')`, [blindUser.id, gz]);
    const blind = await h.login(blindUser);
    const no = await open('family_photo', c, d.id, gz, blind);
    expect(no.status).toBe(403);
    expect(no.body).toMatchObject({ error: 'permission_denied', params: { missingPermission: 'records' } });
    const hidden = (await h.get(`/api/households/${d.recs[0]!.household_id}/distributions`, blind).set('x-country-id', gz)).body.find((x: { id: string }) => x.id === d.id);
    expect(hidden).toMatchObject({ collectionId: null, files: {} });
    expect(await views()).toHaveLength(1);
  });

  it('gives no link to a family photo or document in the review queue, the duplicate pair or a scan', async () => {
    const a = await phone([[gz, 'case_worker']]);
    const b = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const photo = Buffer.from('family');
    const c1 = await handover(a, d, 0, [{ kind: 'family_photo', bytes: photo }]);
    const c2 = await handover(b, d, 0, [{ kind: 'document', bytes: photo }]);
    await upload(a, d, c1, 'family_photo', photo);
    await upload(b, d, c2, 'document', photo);
    const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const pair = await h.get(`/api/distribution-review/duplicates/${c2}`, manager).set('x-country-id', gz);
    expect(pair.body.first.files).toEqual({ attachments: ['family_photo'] });
    expect(pair.body.second.files).toEqual({ attachments: ['document'] });
    const token = (await h.admin<{ h: string }>(`select encode(sha256(('family-' || $1::text)::bytea), 'hex') as h`, [d.recs[0]!.household_id]))[0]!.h;
    const scan = await a.post(`/api/distributions/${d.id}/scan`, { tokenHash: token });
    expect(scan.body.result).toBe('already_collected');
    const queue = await h.get('/api/distribution-review', manager).set('x-country-id', gz);
    for (const r of [pair, scan, queue]) expect(JSON.stringify(r.body)).not.toMatch(/memory:|collections%2F/);
  });

  it('a family whose data was deleted: its late handover is still recorded with its signature; its photo is not wanted, and the phone may drop it', async () => {
    const [p, other] = [await phone([[gz, 'case_worker']]), await phone([[gz, 'case_worker']])];
    const d = await setup();
    const photo = Buffer.from('family photo');
    const files = [{ kind: 'signature', bytes: PNG }, { kind: 'family_photo', bytes: photo }];
    const early = await handover(p, d, 0, files);
    const signedBefore = [await handoverItem(p, d, 1, files), await handoverItem(other, d, 0, files)]; // still on the phones
    // the phones were offline for weeks: the distribution is moved into the past for the deletion only
    const past = (sql: string) => h.admin(`alter table distributions disable trigger user; update distributions set ${sql} where id = '${d.id}'; alter table distributions enable trigger user`);
    await past(`status = 'closed', closed_at = now(), closed_by = '${issuer}', date = date - 30`);
    for (const r of d.recs) {
      await h.admin(`update assistance_events set flag_needs_review = false, flag_duplicate = false where household_id = $1`, [r.household_id]);
      const e = (await h.admin<{ id: string }>(`insert into erasures (country_id, household_id, reason, requested_by, run_after) values ($1,$2,'request',$3, now() - interval '1 minute') returning id`, [gz, r.household_id, issuer]))[0]!.id;
      expect((await h.admin<{ r: object }>(`select app.erase_family($1) as r`, [e]))[0]!.r).toMatchObject({ result: 'erased' });
    }
    await past(`status = 'scheduled', closed_at = null, closed_by = null, date = date + 30`);

    const [late, duplicate] = [await p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [signedBefore[0]!] }), await other.post('/api/field/sync', { batchId: randomUUID(), deviceId: other.device, items: [signedBefore[1]!] })];
    expect(late.body.items[0].status).toBe('accepted');
    expect(duplicate.body.items[0].status).toBe('duplicate');
    const c = signedBefore[0]!.collection.id;
    await upload(p, d, c, 'signature', PNG);
    expect((await fileRow(c)).uploaded_at).not.toBeNull();
    for (const id of [early, c]) {
      const r = await p.post('/api/field/files/presign', declare(id, 'family_photo', photo));
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('file_already_uploaded'); // the answer on which the phone deletes its copy
      // bytes that were on their way when the deletion ran: taken as settled, and put on the list of files to delete
      await upload(p, d, id, 'family_photo', photo);
      expect((await fileRow(id, 'family_photo')).uploaded_at).toBeNull();
      expect(await h.admin(`select 1 from erasure_items where ref = $1 and done_at is null`, [`collections/${gz}/${d.id}/${id}/family_photo`])).toHaveLength(1);
    }
    expect(await h.admin(`select distinct name_en from persons where household_id = any ($1)`, [d.recs.map((r) => r.household_id)])).toEqual([{ name_en: 'Removed' }]);
  });
});
