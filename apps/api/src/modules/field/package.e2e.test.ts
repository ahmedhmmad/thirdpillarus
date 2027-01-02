import 'reflect-metadata';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PackageChunkSchema, PackageManifestSchema, type PackageManifest } from '@bms/shared';
import { startHarness } from '../../../test/harness';
import { publicKeyIdFromSeed, TEST_FIELD_SIGNING_KEY } from '../../config';
import { thumbnailKey, THUMBNAIL_MAX_BYTES } from './thumbnails';
import { publicKeyFromSeed, verifyManifest } from './signing';
import { verifyHubToken } from './hub-token';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** The offline package: chunks, signature, contents, size, scope and what it does to token issuing. */
describe('field offline package', () => {
  let h: H;
  let gz: string, eg: string, today: string, programId: string, locationId: string;
  let n = 0;
  let issuer: string;
  const deviceId = () => `00000000-0000-4000-8000-${(++n + 0x2000).toString(16).padStart(12, '0')}`;

  /** A signed-in phone: a user, a registered device, and bearer helpers that send the device headers and the country. */
  const phone = async (roles: Array<[string, string]>, country = gz) => {
    const u = await h.newUser(roles);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>, c = country) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', c);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return {
      u, device,
      get: (p: string, c?: string) => set(h.withOrigin(h.http().get(p)), c),
      post: (p: string, b: object = {}, c?: string) => set(h.withOrigin(h.http().post(p)), c).send(b),
    };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;

  /** A busy synthetic portrait: 400 translucent ellipses under film grain (a 96 px q50 thumbnail of it is about 2 KB, like a face photo). */
  async function portrait(seed: number): Promise<Buffer> {
    let x = seed * 9301 + 49297;
    const r = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480"><rect width="480" height="480" fill="rgb(120,110,100)"/>';
    for (let i = 0; i < 400; i++) {
      svg += `<ellipse cx="${r() * 480}" cy="${r() * 480}" rx="${5 + r() * 60}" ry="${5 + r() * 60}" fill="rgb(${(r() * 255) | 0},${(r() * 255) | 0},${(r() * 255) | 0})" opacity="${0.3 + r() * 0.6}"/>`;
    }
    const grain = await sharp({ create: { width: 480, height: 480, channels: 3, background: 'gray', noise: { type: 'gaussian', mean: 128, sigma: 12 } } }).png().toBuffer();
    return sharp(Buffer.from(`${svg}</svg>`)).composite([{ input: grain, blend: 'overlay' }]).jpeg({ quality: 85 }).toBuffer();
  }
  /** Photos of random pixels at thumbnail size: they compress about as badly as an image can (a thumbnail of one is over 10 KB at quality 50). */
  const noisePhoto = (): Promise<Buffer> =>
    sharp(randomBytes(96 * 96 * 3), { raw: { width: 96, height: 96, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();

  /** `k` different photos, stored as uploaded files. */
  async function makePhotos(k: number, make: (seed: number) => Promise<Buffer> = portrait): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < k; i++) {
      const id = randomUUID();
      h.files.put(`docs/photo-${id}.jpg`, await make(i + 1), 'image/jpeg');
      ids.push(id);
    }
    return ids;
  }

  /**
   * A distribution with `count` households (a head and a spouse who both may collect, and a child who may not), all listed, with a
   * family card each. `photoIds` are dealt to the heads and spouses (the documents are created for the first holder of each).
   */
  async function setup(count: number, o: { status?: string; fundingSource?: string; fundRule?: string; date?: string; photoIds?: string[]; country?: string } = {}) {
    const country = o.country ?? gz;
    const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,$6,$7,'household','ILS') returning id`,
    [country, `PK-${randomUUID().slice(0, 8)}`, programId, o.date ?? today, locationId, o.fundRule ?? 'zakat_and_sadaqah', o.fundingSource ?? 'pool']))[0]!.id;
    // the items and the recipients go in while the distribution is pending (they are locked once it is scheduled)
    await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000)`, [d]);
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
      select $1,'active','single_mother','staff','ar', 'HH-' || $2 || '-' || g from generate_series(1, $3::int) g returning id`, [country, randomUUID().slice(0, 6), count])).map((r) => r.id);
    const photoIds = o.photoIds ?? [];
    const photo = (i: number, off: number) => (photoIds.length ? photoIds[(i + off) % photoIds.length]! : null);
    const heads = (await h.admin<{ id: string; household_id: string }>(`insert into persons (country_id, household_id, role_in_household, name_ar, name_en, id_last4, details, photo_document_id)
      select $1, t.h, 'head', 'رب الأسرة ' || t.i, 'Head ' || t.i, '12#34', '{"medical":"secret-diagnosis"}'::jsonb, t.p::uuid
      from unnest($2::uuid[], $3::int[], $4::text[]) as t(h, i, p) returning id, household_id`,
    [country, hh, hh.map((_, i) => i + 1), hh.map((_, i) => photo(i, 0))]));
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, photo_document_id)
      select $1, t.h, 'spouse', 'Spouse ' || t.i, t.p::uuid from unnest($2::uuid[], $3::int[], $4::text[]) as t(h, i, p)`,
    [country, hh, hh.map((_, i) => i + 1), hh.map((_, i) => photo(i, 1))]);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en, photo_document_id)
      select $1, t.h, 'child', 'Child ' || t.i, $4::uuid from unnest($2::uuid[], $3::int[]) as t(h, i)`, [country, hh, hh.map((_, i) => i + 1), photoIds[0] ?? null]);
    // the photo documents belong to the head of the first household (the package reads them by id)
    for (const id of photoIds) {
      await h.admin(`insert into documents (id, country_id, household_id, person_id, document_type_id, area, s3_key, sha256, size_bytes, content_type, status, uploaded_at)
        select $1, $2, $3, $4, (select id from document_types where name_en = 'Photo for ID Card'), 'general', $5, $6, 1000, 'image/jpeg', 'uploaded', now()
        on conflict do nothing`, [id, country, hh[0], heads[0]!.id, `docs/photo-${id}.jpg`, sha(id)]);
    }
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) select $1, $2, h from unnest($3::uuid[]) h`, [country, d, hh]);
    await h.admin(`update distributions set recipients_total = $2 where id = $1`, [d, count]);
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) select $1, h, 'family', sha256(('family-' || h)::text::bytea), $3 from unnest($2::uuid[]) h`, [country, hh, issuer]);
    await h.admin(`update distributions set status = $2 where id = $1`, [d, o.status ?? 'scheduled']);
    return { id: d, hh, heads };
  }

  const download = async (p: Phone, dist: string, c?: string) => p.post(`/api/field/distributions/${dist}/package`, {}, c);
  const chunk = (p: Phone, pkg: string, i: number) => p.get(`/api/field/packages/${pkg}/chunks/${i}`);
  /** Downloads every chunk, as the app does, and returns the recipients and the raw texts. */
  async function fetchAll(p: Phone, m: PackageManifest) {
    const texts: string[] = [];
    for (let i = 0; i < m.chunkCount; i++) {
      const r = await chunk(p, m.packageId, i);
      expect(r.status).toBe(200);
      texts.push(r.text);
    }
    return { texts, recipients: texts.flatMap((t) => (PackageChunkSchema.parse(JSON.parse(t)).recipients)) };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    issuer = (await h.newUser([[gz, 'country_manager']])).id;
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it('issues a distribution PIN only to the assigned lead and locks enrollment per phone', async () => {
    const lead = await phone([[gz, 'country_manager']]);
    const worker = await phone([[gz, 'case_worker']]);
    const second = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    const base = `/api/field/distributions/${d.id}/supervisor-pin`;
    expect((await lead.post(base)).status).toBe(403);
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2),($1,$3),($1,$4)', [d.id, lead.u.id, worker.u.id, second.u.id]);
    expect((await worker.post(base)).status).toBe(403);
    const result = await lead.post(base);
    expect(result.status).toBe(201);
    expect(/^\d{6}$/.test(result.body.pin)).toBe(true);
    expect(result.headers['cache-control']).toBe('no-store');
    expect((await lead.post(base)).status).toBe(409);
    const credential = { supervisorId: lead.u.id, pin: result.body.pin };
    const wrong = String((Number(result.body.pin) + 1) % 1000000).padStart(6, '0');
    for (let i = 0; i < 5; i++) {
      expect((await worker.post(base + '/enroll', { ...credential, pin: wrong })).status).toBe(i === 4 ? 423 : 403);
    }
    expect((await worker.post(base + '/enroll', credential)).status).toBe(423);
    const enrolled = await second.post(base + '/enroll', credential);
    expect(enrolled.status).toBe(200);
    expect(enrolled.body.supervisorId).toBe(lead.u.id);
    expect('pin' in enrolled.body).toBe(false);
    const fresh = PackageManifestSchema.parse((await download(second,d.id)).body);
    const { texts } = await fetchAll(second,fresh);
    expect(JSON.parse(texts[0]!).supervisors).toEqual([{id:lead.u.id,name:expect.any(String)}]);
    const blocked = PackageManifestSchema.parse((await download(worker,d.id)).body);
    expect(JSON.parse((await fetchAll(worker,blocked)).texts[0]!).supervisors).toBeUndefined();
    expect(JSON.parse(texts[0]!).hubApprovals).toBeUndefined();
    const hub = await lead.post(`/api/field/distributions/${d.id}/package`, {hubFingerprint:'e'.repeat(64)});
    expect(hub.status).toBe(201);
    const chunk = (await fetchAll(lead, PackageManifestSchema.parse(hub.body))).texts[0]!;
    expect(JSON.parse(chunk).hubApprovals).toEqual([{deviceId:second.device, supervisorId:lead.u.id}]);
  });

  it('ships country defaults and audited admin overrides inside the signed download', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    const policy = async () => {
      const m = PackageManifestSchema.parse((await download(worker,d.id)).body);
      const {texts} = await fetchAll(worker,m);
      expect(texts.map(sha)).toEqual(m.chunkSha256);
      return JSON.parse(texts[0]!).fieldPolicy;
    };
    expect(await policy()).toEqual({hubRequired:true,supervisorPinRequired:true});
    const admin = await h.login(await h.newUser([[gz,'system_admin']]));
    const path = `/api/countries/${gz}/settings`;
    const settings = {hubRequired:false,supervisorPinRequired:false};
    await h.patch(path,admin,{settings:{hubRequired:'false'},reason:'invalid setting'}).expect(422);
    await h.patch(path,admin,{settings,reason:'test site'}).expect(200);
    expect(await policy()).toEqual(settings);
    await h.patch(path,admin,{settings:{hubRequired:true,supervisorPinRequired:true},reason:'restore defaults'}).expect(200);
  });

  it('pins one assigned Android lead per distribution and never silently changes hosts', async () => {
    const lead = await phone([[gz, 'country_manager']]);
    const worker = await phone([[gz, 'case_worker']]);
    const backup = await phone([[gz, 'country_manager']]);
    const outsider = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    const path = `/api/field/distributions/${d.id}/package`;
    const pin = 'a'.repeat(64);
    async function endpoint(p: Phone, hubFingerprint?: string) {
      const response = await p.post(path, { hubFingerprint });
      expect(response.status).toBe(201);
      const manifest = PackageManifestSchema.parse(response.body);
      const { texts } = await fetchAll(p, manifest);
      expect(texts.map(sha)).toEqual(manifest.chunkSha256);
      return JSON.parse(texts[0]!).hub;
    }
    expect((await lead.post(path, { hubFingerprint: pin })).status).toBe(403);
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2), ($1,$3), ($1,$4)', [d.id, lead.u.id, worker.u.id, backup.u.id]);
    expect((await worker.post(path, { hubFingerprint: pin })).status).toBe(403);
    const expected = { fingerprint: pin, deviceId: lead.device };
    expect(await endpoint(lead, pin)).toEqual(expected);
    expect(await endpoint(lead, pin)).toEqual(expected);
    expect(await endpoint(backup, 'b'.repeat(64))).toEqual(expected);
    expect(await endpoint(worker)).toEqual(expected);
    expect(await endpoint(outsider)).toBeUndefined();
  });

  it('changes hub only after release and a fresh enrolled supervisor approval', async () => {
    const lead = await phone([[gz, 'country_manager']]);
    const backup = await phone([[gz, 'country_manager']]);
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    const base = `/api/field/distributions/${d.id}`;
    const route = base + '/supervisor-pin';
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2), ($1,$3), ($1,$4)', [d.id, lead.u.id, backup.u.id, worker.u.id]);
    const old = '1'.repeat(64);
    const next = '2'.repeat(64);
    expect((await lead.post(base + '/package', { hubFingerprint: old })).status).toBe(201);
    const issue = await lead.post(route);
    const credential = { supervisorId: lead.u.id, pin: issue.body.pin };
    const change = { ...credential, previous: old, fingerprint: next };
    const transfer = route + '/takeover';
    expect((await backup.post(route + '/enroll', credential)).status).toBe(200);
    expect((await backup.post(transfer, change)).body.error).toBe('hub_in_use');
    expect((await backup.post(route + '/release', { fingerprint: old })).body.error).toBe('hub_changed');
    expect((await lead.post(route + '/release', { fingerprint: old })).status).toBe(200);
    expect((await worker.post(transfer, change)).status).toBe(403);
    const wrong = credential.pin === '000000' ? '000001' : '000000';
    expect((await backup.post(transfer, { ...change, pin: wrong })).body.error).toBe('pin_denied');
    expect((await backup.post(transfer, change)).status).toBe(200);
    expect((await backup.post(transfer, change)).status).toBe(200); // the answer was lost: nothing changes
    expect(await h.admin('select 1 from field_hubs where distribution_id = $1', [d.id])).toHaveLength(2);
    const pack = PackageManifestSchema.parse((await download(worker, d.id)).body);
    const { texts } = await fetchAll(worker, pack);
    expect(JSON.parse(texts[0]!).hub).toEqual({ deviceId: backup.device, fingerprint: next });
  });

  it('includes a signed staff roster only for an assigned lead', async () => {
    const lead = await phone([[gz, 'country_manager']]);
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    async function roster(p: Phone) {
      const m = PackageManifestSchema.parse((await download(p, d.id)).body);
      const { texts } = await fetchAll(p, m);
      expect(texts.map(sha)).toEqual(m.chunkSha256);
      return JSON.parse(texts[0]!).hubStaff;
    }
    expect(await roster(lead)).toBeUndefined();
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2), ($1,$3)', [d.id, lead.u.id, worker.u.id]);
    expect(await roster(worker)).toBeUndefined();
    expect(await roster(lead)).toEqual(expect.arrayContaining([
      { id: worker.u.id, name: expect.any(String) },
      { id: lead.u.id, name: expect.any(String) },
    ]));
  });

  it('only assigned staff receive a hub credential bound to the downloading phone and package', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const date = (await h.admin<{ d: string }>("select to_char(current_date + 2, 'YYYY-MM-DD') as d"))[0]!.d;
    const d = await setup(1, { date });
    const first = PackageManifestSchema.parse((await download(worker, d.id)).body);
    expect(first.hubToken).toBeUndefined();
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2)', [d.id, worker.u.id]);
    const second = PackageManifestSchema.parse((await download(worker, d.id)).body);
    const key = publicKeyFromSeed(TEST_FIELD_SIGNING_KEY);
    expect(verifyManifest(second, key)).toBe(true);
    expect(verifyHubToken(second.hubToken!, {
      countryId: gz, userId: worker.u.id, deviceId: worker.device, distributionId: d.id, packageId: second.packageId,
    }, key)).toMatchObject({ issued: Date.parse(second.generatedAt) });
  });

  it('splits 120 recipients into 3 chunks whose hashes match the manifest and whose signature verifies', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(120);
    const res = await download(worker, d.id);
    expect(res.status).toBe(201);
    const m = PackageManifestSchema.parse(res.body);
    expect(m).toMatchObject({ distributionId: d.id, chunkCount: 3, publicKeyId: publicKeyIdFromSeed(TEST_FIELD_SIGNING_KEY) });
    expect(m.chunkSha256).toHaveLength(3);
    const { texts, recipients } = await fetchAll(worker, m);
    expect(texts.map(sha)).toEqual(m.chunkSha256);
    expect(recipients).toHaveLength(120);
    expect(texts.map((t) => (JSON.parse(t) as { recipients: unknown[] }).recipients.length)).toEqual([50, 50, 20]);
    expect(new Set(recipients.map((r) => r.id)).size).toBe(120);
    expect(verifyManifest(m, publicKeyFromSeed(TEST_FIELD_SIGNING_KEY))).toBe(true);
    expect(verifyManifest({ ...m, chunkCount: 2 }, publicKeyFromSeed(TEST_FIELD_SIGNING_KEY))).toBe(false);
    // a chunk past the end is refused
    expect((await chunk(worker, m.packageId, 3)).status).toBe(404);
  });

  it('serves chunk 2 twice as identical bytes, also after another package of the same distribution was made', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(120);
    const m = (await download(worker, d.id)).body as PackageManifest;
    const a = await chunk(worker, m.packageId, 2);
    await download(worker, d.id); // a second package: the first one is unchanged
    const b = await chunk(worker, m.packageId, 2);
    expect(a.text).toBe(b.text);
    expect(sha(a.text)).toBe(m.chunkSha256[2]);
    expect(a.headers['content-type']).toMatch(/application\/json/);
    expect(a.headers['cache-control']).toBe('no-store');
  });

  it('holds token hashes and the figures a phone needs, and never a token, an ID number, a phone or a medical key', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const web = await h.login(await h.newUser([[gz, 'case_worker']]));
    const d = await setup(3);
    await h.admin(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake')`, [gz, d.heads[0]!.id]);
    const [a] = await h.admin<{ id: string }>(`select id from zakat_assessments where person_id = $1`, [d.heads[0]!.id]);
    await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id) values ($1,$2,'eligible', ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, d.heads[0]!.id, a!.id]);
    const issued = await h.withOrigin(h.http().post(`/api/distributions/${d.id}/tokens`)).set('Cookie', `bms_session=${web.session}; bms_csrf=${web.csrf}`).set('x-csrf-token', web.csrf)
      .set('x-country-id', gz).set('Idempotency-Key', randomUUID()).send({});
    expect(issued.status).toBe(201);
    const rawTokens = (issued.body.items as { token: string }[]).map((i) => i.token);
    expect(rawTokens).toHaveLength(3);

    const m = (await download(worker, d.id)).body as PackageManifest;
    const { texts, recipients } = await fetchAll(worker, m);
    const text = texts.join('');
    for (const t of rawTokens) expect(text).not.toContain(t);
    expect(text).not.toContain('tp1.');
    // '12#34' is the ID ending setup() gives every head. The '#' keeps it out of random ids and hashes, which can hold any four digits.
    for (const k of ['idNumber', 'idLast4', 'id_last4', 'phone', 'medical', 'secret-diagnosis', '12#34', 'details']) expect(text, k).not.toContain(k);

    const r = recipients.find((x) => x.householdId === d.hh[0])!;
    expect(r).toMatchObject({
      householdRef: expect.stringMatching(/^HH-/), displayName: 'رب الأسرة 1', size: 3, status: 'waiting', fundRule: 'zakat_and_sadaqah', eligibleForFund: true,
      amount: { items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }] },
      mayReceive: [{ name: 'رب الأسرة 1', note: 'head_of_household' }],
    });
    expect(r.eligibilityId).toBe((await h.admin<{ id: string }>(`select id from zakat_eligibility_determinations where person_id = $1`, [d.heads[0]!.id]))[0]!.id);
    // the family card and this distribution's token, as hashes of what the scan hashes
    expect(r.tokenHashes).toHaveLength(2);
    expect(r.tokenHashes.map((t) => t.kind).sort()).toEqual(['distribution', 'family']);
    const dist = r.tokenHashes.find((t) => t.kind === 'distribution')!;
    expect(dist).toMatchObject({ revoked: false, distributionId: d.id });
    expect(rawTokens.map(sha)).toContain(dist.hash);
    expect(r.tokenHashes.find((t) => t.kind === 'family')!.distributionId).toBeUndefined();
    // a household that is not eligible is a Sadaqah recipient
    expect(recipients.find((x) => x.householdId === d.hh[1])!.eligibleForFund).toBe(false);
    // a re-issued token revokes the old one: the next package says so
    await h.withOrigin(h.http().post(`/api/distributions/${d.id}/tokens`)).set('Cookie', `bms_session=${web.session}; bms_csrf=${web.csrf}`).set('x-csrf-token', web.csrf)
      .set('x-country-id', gz).set('Idempotency-Key', randomUUID()).send({}).expect(201);
    const again = (await fetchAll(worker, (await download(worker, d.id)).body as PackageManifest)).recipients.find((x) => x.householdId === d.hh[0])!;
    expect(again.tokenHashes.filter((t) => t.kind === 'distribution').map((t) => t.revoked).sort()).toEqual([false, true]);
  });

  it('gives a thumbnail to each person who may collect and to nobody else; a person without a photo has none', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const ids = await makePhotos(2);
    const d = await setup(2, { photoIds: ids });
    // the second household's spouse has no photo
    await h.admin(`update persons set photo_document_id = null where household_id = $1 and role_in_household = 'spouse'`, [d.hh[1]]);
    const m = (await download(worker, d.id)).body as PackageManifest;
    const { recipients } = await fetchAll(worker, m);
    const first = recipients.find((x) => x.householdId === d.hh[0])!;
    const second = recipients.find((x) => x.householdId === d.hh[1])!;
    expect(first.people.map((p) => [p.role, p.mayCollect, p.thumbnail !== undefined])).toEqual([['head', true, true], ['spouse', true, true], ['child', false, false]]);
    expect(second.people.map((p) => [p.role, p.thumbnail !== undefined])).toEqual([['head', true], ['spouse', false], ['child', false]]);
    const jpeg = Buffer.from(first.people[0]!.thumbnail!, 'base64');
    const meta = await sharp(jpeg).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 96, height: 96 });
    // the thumbnail is cached under its derived key, so the next package reads it back
    const key = thumbnailKey(ids[0]!);
    expect(h.files.objects.get(key)).toBeDefined();
    expect(h.files.types.get(key)).toBe('image/jpeg');
    const putsBefore = [...h.files.objects.keys()].length;
    await download(worker, d.id);
    expect([...h.files.objects.keys()].length).toBe(putsBefore);
  });

  it('keeps a 500-family package of worst-case (random noise) photos within 4 MB, every thumbnail within its cap', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const ids = await makePhotos(12, noisePhoto);
    const d = await setup(500, { photoIds: ids });
    const res = await download(worker, d.id);
    expect(res.status).toBe(201);
    const m = PackageManifestSchema.parse(res.body);
    const { texts, recipients } = await fetchAll(worker, m);
    const total = texts.reduce((s, t) => s + Buffer.byteLength(t, 'utf8'), 0) + Buffer.byteLength(JSON.stringify(m), 'utf8');
    const thumbs = recipients.flatMap((r) => r.people.flatMap((p) => (p.thumbnail ? [Buffer.from(p.thumbnail, 'base64')] : [])));
    expect(m.chunkCount).toBe(10);
    expect(thumbs.every((t) => t.length <= THUMBNAIL_MAX_BYTES)).toBe(true);
    expect(total).toBeLessThanOrEqual(4 * 1024 * 1024);
  }, 120_000);

  it('keeps 500 families with the largest allowed thumbnails (head and one collector each) within 4 MB', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    // portraits that fit the cap: each thumbnail is as large as the cap lets it be, about
    const ids = await makePhotos(12, portrait);
    const d = await setup(500, { photoIds: ids });
    const m = PackageManifestSchema.parse((await download(worker, d.id)).body);
    const { texts, recipients } = await fetchAll(worker, m);
    const total = texts.reduce((s, t) => s + Buffer.byteLength(t, 'utf8'), 0) + Buffer.byteLength(JSON.stringify(m), 'utf8');
    const collectors = recipients.flatMap((r) => r.people.filter((p) => p.mayCollect));
    expect(collectors).toHaveLength(1000);
    expect(collectors.every((p) => p.thumbnail !== undefined)).toBe(true);
    expect(total).toBeLessThanOrEqual(4 * 1024 * 1024);
  }, 120_000);

  it('refuses a closed or cancelled distribution with its status', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    for (const status of ['closed', 'cancelled']) {
      const d = await setup(1, { status: 'pending' });
      await h.admin(`update distributions set status = $2 where id = $1`, [d.id, status]);
      const res = await download(worker, d.id);
      expect(res.status, status).toBe(409);
      expect(res.body).toMatchObject({ error: 'distribution_not_downloadable', params: { status } });
    }
    expect((await download(worker, randomUUID())).status).toBe(404);
  });

  it('refuses a case worker of Egypt for a Gaza distribution, and a Gaza distribution asked for through Egypt', async () => {
    const egWorker = await phone([[eg, 'case_worker']], eg);
    const d = await setup(1);
    const asGaza = await download(egWorker, d.id, gz);
    expect(asGaza.status).toBe(403);
    expect((await egWorker.get('/api/field/distributions', gz)).status).toBe(403);
    // asking through their own country finds nothing: the distribution belongs to Gaza
    expect((await download(egWorker, d.id, eg)).status).toBe(404);
    expect((await egWorker.get('/api/field/distributions', eg)).body.items).toEqual([]);
  });

  it('lists pending and scheduled distributions from 2 days ago to 14 days ahead, with held trust only for assigned staff and managers', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const assigned = await phone([[gz, 'case_worker']]);
    const manager = await phone([[gz, 'country_manager']]);
    const day = (off: number) => h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date + $1::int, 'YYYY-MM-DD') as d`, [off]).then((r) => r[0]!.d);
    const inside = await setup(1, { date: await day(-2), status: 'pending' });
    const inside2 = await setup(1, { date: await day(14) });
    const tooOld = await setup(1, { date: await day(-3) });
    const extended = await setup(1, { date: await day(-5) });
    await h.admin(`update distributions set late_until = date + 6 where id = $1`, [extended.id]);
    const tooFar = await setup(1, { date: await day(15) });
    const closed = await setup(1, { status: 'pending' });
    await h.admin(`update distributions set status = 'closed' where id = $1`, [closed.id]);
    const held = await setup(1, { fundingSource: 'held_trust', fundRule: 'zakat_only' });
    await h.admin(`insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [held.id, assigned.u.id]);
    await h.admin(`update distributions set late_until = date + 3 where id = $1`, [inside2.id]);
    await h.admin(`insert into distribution_stations (distribution_id, name, position) values ($1, 'Gate 2', 2)`, [inside.id]);

    const ids = async (p: Phone) => ((await p.get('/api/field/distributions')).body.items as { id: string }[]).map((x) => x.id);
    const seen = await ids(worker);
    expect(seen).toEqual(expect.arrayContaining([inside.id, inside2.id, extended.id]));
    for (const x of [tooOld, tooFar, closed, held]) expect(seen).not.toContain(x.id);
    expect(await ids(assigned)).toContain(held.id);
    expect(await ids(manager)).toContain(held.id);

    const items = (await worker.get('/api/field/distributions')).body.items as Array<Record<string, unknown>>;
    const header = items.find((x) => x.id === inside.id)!;
    expect(header).toMatchObject({
      title: 'Cash', status: 'pending', unit: 'household', fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', currency: 'ILS', date: await day(-2),
      location: { name: 'Hall', address: 'Main St' },
    });
    expect((header.stations as { name: string }[]).map((s) => s.name)).toEqual(['Main station', 'Gate 2']);
    expect(header.lateUntil).toBeUndefined();
    expect(items.find((x) => x.id === inside2.id)!.lateUntil).toBe(await day(17));
    // an unassigned case worker cannot download a held-trust distribution either, and is told why
    const no = await download(worker, held.id);
    expect(no.status).toBe(403);
    expect(no.body).toMatchObject({ error: 'staff_not_assigned' });
    expect((await download(assigned, held.id)).status).toBe(201);
    expect((await download(manager, held.id)).status).toBe(201);
  });

  it('a phone gets the name families may see, never the private name of the program', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, public_name_ar, public_name_en, one_off) values ($1,'مساعدة لمرضى السرطان','Cash – Cancer Patients','مساعدة عامة','General Assistance',true) returning id`, [`PK-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [p!.id, gz]);
    await h.admin(`update distributions set program_id = $2, title = 'Cash – Cancer Patients – January' where id = $1`, [d.id, p!.id]);
    const res = await worker.get('/api/field/distributions');
    expect((res.body.items as Array<{ id: string; title: string }>).find((x) => x.id === d.id)!.title).toBe('General Assistance – January');
    expect(JSON.stringify((await download(worker, d.id)).body)).not.toContain('Cancer');
  });

  it('carries the wakalah of a held-trust beneficiary', async () => {
    const manager = await phone([[gz, 'country_manager']]);
    const d = await setup(1, { fundingSource: 'held_trust', fundRule: 'zakat_only' });
    const [w] = await h.admin<{ id: string }>(`insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from)
      values ($1,$2,$2,'{rent,school}','v1','signature',$3, '2020-01-01') returning id`, [gz, d.heads[0]!.id, manager.u.id]);
    const { recipients } = await fetchAll(manager, (await download(manager, d.id)).body as PackageManifest);
    expect(recipients[0]!.wakalah).toEqual({ id: w!.id, scopes: ['rent', 'school'], validFrom: '2020-01-01', validTo: '9999-12-31' });
  });

  it('judges a revoked wakalah by the clock of the country: revoked just after the distribution day it still counts, though that is the same day in UTC', async () => {
    const manager = await phone([[gz, 'country_manager']]);
    const wakalah = async (revokedAt: string) => {
      const d = await setup(1, { fundingSource: 'held_trust', fundRule: 'zakat_only' });
      await h.admin(`insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, revoked_at, revoked_by, revoke_reason)
        select $1,$2,$2,'{rent}','v1','signature',$3,'2020-01-01', ((d.date + $4::interval) at time zone 'Asia/Gaza'), $3, 'asked' from distributions d where d.id = $5`, [gz, d.heads[0]!.id, manager.u.id, revokedAt, d.id]);
      return (await fetchAll(manager, (await download(manager, d.id)).body as PackageManifest)).recipients[0]!.wakalah;
    };
    expect(await wakalah('30 minutes')).toBeUndefined();
    expect(await wakalah('1 day 30 minutes')).toMatchObject({ scopes: ['rent'] });
  });

  it('registers a hub only from a sign-in on that phone, never from the web', async () => {
    const manager = await phone([[gz, 'country_manager']]);
    const d = await setup(1);
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2)', [d.id, manager.u.id]);
    const web = await h.post(`/api/field/distributions/${d.id}/package`, await h.login(manager.u), { hubFingerprint: randomUUID().replaceAll('-', '').repeat(2) })
      .set('X-Device-Id', manager.device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect(web.status).toBe(403);
    expect(web.body.error).toBe('device_not_registered');
    expect(await h.admin('select 1 from field_hubs where distribution_id = $1', [d.id])).toHaveLength(0);
  });

  it('serves chunks and completion only to the user and phone that made the package, within 24 hours', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const other = await phone([[gz, 'case_worker']]);
    const d = await setup(60);
    const m = (await download(worker, d.id)).body as PackageManifest;
    const stranger = await chunk(other, m.packageId, 0);
    expect(stranger.status).toBe(404);
    expect(stranger.body.error).toBe('package_not_found');
    expect((await other.post(`/api/field/packages/${m.packageId}/complete`)).status).toBe(404);
    // the same user on another registered phone does not get it either
    const second = deviceId();
    const token = await h.loginField(worker.u, second);
    await h.withOrigin(h.http().post('/api/field/devices')).set('Authorization', `Bearer ${token}`).send({ deviceId: second, platform: 'ios', model: 'iPhone', osVersion: '17', appVersion: VERSION }).expect(201);
    const onSecond = await h.withOrigin(h.http().get(`/api/field/packages/${m.packageId}/chunks/0`)).set('Authorization', `Bearer ${token}`).set('X-Device-Id', second).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect(onSecond.status).toBe(404);
    expect((await chunk(worker, randomUUID(), 0)).body.error).toBe('package_not_found');
    // after 24 hours the package is expired
    await h.admin(`update field_packages set generated_at = now() - interval '25 hours' where id = $1`, [m.packageId]);
    const old = await chunk(worker, m.packageId, 0);
    expect(old.status).toBe(409);
    expect(old.body).toMatchObject({ error: 'package_expired' });
    expect((await worker.post(`/api/field/packages/${m.packageId}/complete`)).status).toBe(409);
  });

  it('limits one phone to 6 packages of a distribution per hour, with a clear refusal', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const d = await setup(1);
    for (let i = 0; i < 6; i++) expect((await download(worker, d.id)).status).toBe(201);
    const res = await download(worker, d.id);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: 'package_rate_limited', params: { max: 6 } });
    // another distribution is not affected; an hour later the phone may download again
    expect((await download(worker, (await setup(1)).id)).status).toBe(201);
    await h.admin(`update field_packages set generated_at = now() - interval '2 hours' where device_id = $1 and distribution_id = $2`, [worker.device, d.id]);
    expect((await download(worker, d.id)).status).toBe(201);
  });

  it('warns about offline phones once a package is complete, not before', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const web = await h.login(await h.newUser([[gz, 'case_worker']]));
    const d = await setup(2);
    const issue = async () => (await h.withOrigin(h.http().post(`/api/distributions/${d.id}/tokens`)).set('Cookie', `bms_session=${web.session}; bms_csrf=${web.csrf}`).set('x-csrf-token', web.csrf)
      .set('x-country-id', gz).set('Idempotency-Key', randomUUID()).send({})).body as { warnOfflinePhones: boolean };
    expect((await issue()).warnOfflinePhones).toBe(false);
    const m = (await download(worker, d.id)).body as PackageManifest;
    // downloaded but not complete: the phone may still be on its way
    expect((await issue()).warnOfflinePhones).toBe(false);
    const done = await worker.post(`/api/field/packages/${m.packageId}/complete`);
    expect(done.status).toBe(200);
    expect((await worker.post(`/api/field/packages/${m.packageId}/complete`)).status).toBe(200);
    expect((await issue()).warnOfflinePhones).toBe(true);
    expect((await h.admin<{ completed_at: Date | null }>(`select completed_at from field_packages where id = $1`, [m.packageId]))[0]!.completed_at).not.toBeNull();
  });

  it('is behind the field guard: an unregistered phone is refused', async () => {
    const d = await setup(1);
    const res = await h.withOrigin(h.http().post(`/api/field/distributions/${d.id}/package`)).set('Authorization', `Bearer ${(await h.loginField(await h.newUser([[gz, 'case_worker']]), deviceId()))}`)
      .set('X-App-Version', VERSION).set('x-country-id', gz).send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('device_not_registered');
  });
});

