import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PackageChunkSchema, PackageManifestSchema, SyncResultSchema, type PackageManifest } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { publicKeyIdFromSeed, TEST_FIELD_SIGNING_KEY } from '../../config';
import { publicKeyFromSeed, verifyManifest } from './signing';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const STROKES = Buffer.from('{"strokes":[[[1,2],[3,4]]]}');
const JPG = Buffer.from('ffd8ffe000104a46494600', 'hex');
const TYPE: Record<string, string> = { signature: 'image/png', signature_strokes: 'application/json', thumbprint: 'image/jpeg' };

/**
 * The Phase 3c journey (Task 18), start to end through the real API: two phones register and download a distribution, hand
 * over to the same family while offline, one of them loses its connection part way through, both sync, the files reach the
 * server and the distribution closes. A second test runs the online race through the field client.
 *
 * With RECORD_FIELD_JOURNEY=1 the answers the API gave are written to apps/field/test/journey/recorded_journey.dart, which
 * the app's journey test replays from a fake API (the real API gets no test sign-in path). Without it nothing is written.
 */
describe('field journey', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string;
  let n = 0;
  let worker: Session, manager: Session, issuer: string;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const idem = <T extends { set(k: string, v: string): T }>(r: T) => r.set('Idempotency-Key', randomUUID());
  const deviceId = () => `00000000-0000-4000-8000-${String(++n + 0x9000).toString(16).padStart(12, '0')}`;

  /** A signed-in phone: a user, a registered device, bearer helpers with the device headers and the country. */
  const phone = async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;
  /** What the packages said about each recipient's eligibility (the phone sends it back as evidence). */
  const elig = new Map<string, string>();
  type Fam = { hh: string; head: string; recipient: string; token: string };

  /** A scheduled USD distribution made through the web API, with `count` eligible families, each with a family card. */
  async function distribution(count: number) {
    const d = (await idem(inC(h.post('/api/distributions', worker, {
      programId, title: 'Winter cash', status: 'scheduled', date: today, locationId, fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', unit: 'household',
      currency: 'USD', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'USD' } }], disclaimerEn: 'a', disclaimerAr: 'ب',
    }))).expect(201)).body as { id: string };
    const fams: Fam[] = [];
    for (let i = 1; i <= count; i++) {
      const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
        values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
      const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head',$3) returning id`, [gz, hh!.id, `Head ${i}`]);
      const [a] = await h.admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, p!.id]);
      await h.admin(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
        values ($1,$2,'eligible', ('2020-01-01'::date)::timestamp at time zone 'Asia/Gaza', null, $3)`, [gz, p!.id, a!.id]);
      await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) select $1, h, 'family', sha256(('family-' || h)::text::bytea), $3 from unnest($2::uuid[]) h`, [gz, [hh!.id], issuer]);
      fams.push({ hh: hh!.id, head: p!.id, recipient: '', token: `family-${hh!.id}` });
    }
    await idem(inC(h.post(`/api/distributions/${d.id}/recipients`, worker, { ids: fams.map((f) => f.hh) }))).expect(201);
    const rows = (await inC(h.get(`/api/distributions/${d.id}/recipients`, worker)).expect(200)).body.items as { id: string; householdId: string }[];
    for (const f of fams) f.recipient = rows.find((r) => r.householdId === f.hh)!.id;
    return { id: d.id, fams };
  }
  type Dist = Awaited<ReturnType<typeof distribution>>;

  /** The handover a phone writes: online or offline, with the files it declares. */
  const handover = (p: Phone, f: Fam, mode: 'online' | 'offline', files: Array<{ kind: string; bytes: Buffer }> = [{ kind: 'signature', bytes: PNG }, { kind: 'signature_strokes', bytes: STROKES }]) => ({
    id: randomUUID(), recipientId: f.recipient, method: 'scan', mode, deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true, receipt: 'signature',
    tokenHash: sha(f.token), eligibilityId: elig.get(f.recipient), deviceId: p.device, files: files.map((x) => ({ kind: x.kind, sha256: sha(x.bytes), size: x.bytes.length })),
  });
  const sendBatch = (p: Phone, d: Dist, collections: object[]) =>
    p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: collections.map((c) => ({ type: 'collection', distributionId: d.id, collection: c })) });
  const collectOnline = (p: Phone, d: Dist, c: object) => p.post(`/api/distributions/${d.id}/collections`, { ...c, mode: 'online' });
  const close = (s: Session, d: Dist, b: object = {}) => inC(h.post(`/api/distributions/${d.id}/close`, s, b));

  /** Uploads one declared file as the phone does: presign, put the bytes, complete. Returns the presign and complete answers. */
  async function upload(p: Phone, d: Dist, collectionId: string, kind: string, bytes: Buffer) {
    const presign = await p.post('/api/field/files/presign', { collectionId, kind, sha256: sha(bytes), size: bytes.length, contentType: TYPE[kind] });
    expect(presign.status).toBe(201);
    h.files.put(`collections/${gz}/${d.id}/${collectionId}/${kind}`, bytes, TYPE[kind]!);
    const complete = await p.post('/api/field/files/complete', { collectionId, kind });
    expect(complete.status).toBe(200);
    return { presign: presign.body, complete: complete.body };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const mgr = await h.newUser([[gz, 'country_manager']]);
    issuer = mgr.id;
    manager = await h.login(mgr);
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it('two phones download, hand over to the same family offline, one loses its connection part way, both sync, the files arrive and the distribution closes', async () => {
    const a = await phone();
    const b = await phone();
    const d = await distribution(3);
    const [f0, f1, f2] = d.fams as [Fam, Fam, Fam];

    // each phone reads the settings and the list, then downloads the package: signed, every chunk matching its hash
    const config = await a.get('/api/field/config');
    expect(config.status).toBe(200);
    const list = await a.get('/api/field/distributions');
    expect(list.status).toBe(200);
    expect(list.body.items.map((x: { id: string }) => x.id)).toContain(d.id);
    let manifestBody: unknown = null;
    let chunkTexts: string[] = [];
    let packageComplete: unknown = null;
    for (const p of [a, b]) {
      const res = await p.post(`/api/field/distributions/${d.id}/package`);
      expect(res.status).toBe(201);
      const m = PackageManifestSchema.parse(res.body) as PackageManifest;
      expect(m.publicKeyId).toBe(publicKeyIdFromSeed(TEST_FIELD_SIGNING_KEY));
      expect(verifyManifest(m, publicKeyFromSeed(TEST_FIELD_SIGNING_KEY))).toBe(true);
      const texts: string[] = [];
      for (let i = 0; i < m.chunkCount; i++) {
        const c = await p.get(`/api/field/packages/${m.packageId}/chunks/${i}`);
        expect(c.status).toBe(200);
        texts.push(c.text);
      }
      expect(texts.map(sha)).toEqual(m.chunkSha256);
      const recs = texts.flatMap((t) => PackageChunkSchema.parse(JSON.parse(t)).recipients);
      expect(recs).toHaveLength(3);
      for (const r of recs) if (r.eligibilityId) elig.set(r.id, r.eligibilityId);
      const done = await p.post(`/api/field/packages/${m.packageId}/complete`);
      expect(done.status).toBe(200);
      if (p === a) { manifestBody = res.body; chunkTexts = texts; packageComplete = done.body; }
    }

    const feed = await a.get(`/api/field/distributions/${d.id}/changes`); // the feed as a fresh download sees it
    expect(feed.status).toBe(200);

    // an online scan of a family card answers who it is (recorded for the app's journey)
    const scans = [];
    for (const f of [f0, f1]) {
      const s = await a.post(`/api/distributions/${d.id}/scan`, { token: f.token });
      expect(s.status).toBe(200);
      scans.push(s.body);
    }

    // both phones are offline and hand over to family 0; phone A also hands over to family 1 while still online, then loses
    // its connection and hands over to family 2
    const aFam0 = handover(a, f0, 'offline');
    const bFam0 = handover(b, f0, 'offline', [{ kind: 'signature', bytes: PNG }, { kind: 'thumbprint', bytes: JPG }]);
    const aFam1 = handover(a, f1, 'online');
    const online = await collectOnline(a, d, aFam1);
    expect(online.status).toBe(201);
    const aFam2 = handover(a, f2, 'offline', [{ kind: 'signature', bytes: PNG }]);

    // the connection is back: both phones send. One accepted, one duplicate for the Country Manager to review, nothing twice.
    const sentA = await sendBatch(a, d, [aFam0, aFam2]);
    expect(sentA.status).toBe(201);
    expect(SyncResultSchema.parse(sentA.body).items).toEqual([{ id: aFam0.id, status: 'accepted' }, { id: aFam2.id, status: 'accepted' }]);
    const sentB = await sendBatch(b, d, [bFam0]);
    expect(SyncResultSchema.parse(sentB.body).items).toEqual([{ id: bFam0.id, status: 'duplicate' }]);
    // a resend of either batch creates nothing new
    expect((await sendBatch(a, d, [aFam0])).body.items).toEqual([{ id: aFam0.id, status: 'replay' }]);
    expect((await a.post(`/api/distributions/${d.id}/collections`, { ...aFam1, mode: 'online' })).body.replay).toBe(true);
    expect(await h.admin(`select 1 from collection_events where distribution_id = $1`, [d.id])).toHaveLength(4);
    expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(3);
    const review = await h.get('/api/distribution-review?kind=duplicate', manager).set('x-country-id', gz);
    expect(review.body.items.map((x: { id: string }) => x.id)).toContain(bFam0.id);

    // the distribution does not close while files are missing, and says how many
    const refused = await close(worker, d).expect(409);
    expect(refused.body).toMatchObject({ error: 'files_pending', params: { count: 7 } });

    // the files go up from each phone, the declared ones only
    const up = await upload(a, d, aFam0.id, 'signature', PNG);
    await upload(a, d, aFam0.id, 'signature_strokes', STROKES);
    await upload(a, d, aFam1.id, 'signature', PNG);
    await upload(a, d, aFam1.id, 'signature_strokes', STROKES);
    await upload(a, d, aFam2.id, 'signature', PNG);
    await upload(b, d, bFam0.id, 'signature', PNG);
    expect((await close(worker, d).expect(409)).body.params.count).toBe(1);
    await upload(b, d, bFam0.id, 'thumbprint', JPG);

    const closed = await close(worker, d).expect(200);
    expect(closed.body).toMatchObject({ status: 'closed', filesPendingCount: 0 });
    // a phone that pulls the feed after the close is told to delete the distribution
    expect((await a.get(`/api/field/distributions/${d.id}/changes`)).body).toMatchObject({ wipe: 'distribution', wipeReason: 'closed' });

    if (process.env.RECORD_FIELD_JOURNEY === '1') {
      const dist = (list.body.items as { id: string }[]).find((x) => x.id === d.id);
      const recorded = {
        note: 'Recorded from field-journey.e2e.test.ts (RECORD_FIELD_JOURNEY=1). Answers of the real API; the app journey test replays them.',
        publicKey: publicKeyFromSeed(TEST_FIELD_SIGNING_KEY),
        countryId: gz, countryCode: 'GZ', date: today, distributionId: d.id,
        config: config.body, listItem: dist, manifest: manifestBody, chunks: chunkTexts, packageComplete,
        tokens: [f0.token, f1.token, f2.token], collection201: online.body, sync: sentA.body, presign: up.presign, complete: up.complete,
        changes: feed.body, scans,
      };
      const out = path.resolve(__dirname, '../../../../field/test/journey/recorded_journey.dart');
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, `// GENERATED by apps/api/src/modules/field/field-journey.e2e.test.ts with RECORD_FIELD_JOURNEY=1. Do not edit by hand.\n// The answers the real API gave in the Phase 3c journey, replayed by the app's journey test (a test signing key, no real data).\nconst recordedJourneyJson =\n    r'''${JSON.stringify(recorded)}''';\n`);
    }
  });

  it('two phones online confirm the same family at the same moment and get exactly one acceptance', async () => {
    const a = await phone();
    const b = await phone();
    const d = await distribution(2);
    const f = d.fams[0]!;
    for (const p of [a, b]) {
      const m = (await p.post(`/api/field/distributions/${d.id}/package`)).body as PackageManifest;
      expect(m.chunkCount).toBeGreaterThan(0);
      expect((await p.post(`/api/field/packages/${m.packageId}/complete`)).status).toBe(200);
    }
    const res = await Promise.all([collectOnline(a, d, handover(a, f, 'online')), collectOnline(b, d, handover(b, f, 'online'))]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    const won = res.find((r) => r.status === 201)!;
    const lost = res.find((r) => r.status === 409)!;
    expect(lost.body.error).toBe('already_collected');
    expect(lost.body.params).toMatchObject({ at: won.body.collection.receivedAt });
    // one collection, one set of events (one cash item), one counted family, and nothing in the collected-twice review
    expect(await h.admin(`select 1 from collection_events where recipient_id = $1`, [f.recipient])).toHaveLength(1);
    expect(await h.admin(`select 1 from assistance_events where household_id = $1 and source = 'distribution'`, [f.hh])).toHaveLength(1);
    expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(1);
    const review = await h.get('/api/distribution-review?kind=duplicate', manager).set('x-country-id', gz);
    expect(review.body.items.filter((x: { distributionId?: string }) => x.distributionId === d.id)).toHaveLength(0);
  });
});
