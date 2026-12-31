import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { IntakeFileDecl } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { fileOf, intakeItem, intakePhone, motherForm, sha, type IntakePhone } from '../../../test/intake-phone';

type H = Awaited<ReturnType<typeof startHarness>>;
type Sender = Pick<IntakePhone, 'post'>;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const SIGNATURE = { scopes: ['rent'], consentMethod: 'signature' };

/** The photos and signatures of a registration: declared, presigned, PUT, completed. */
describe('field intake files', () => {
  let h: H;
  let gz: string, wb: string, admin: Session, birth: string, visa: string;
  let n = 530000000;
  let photos = 0;
  /** Different bytes every time. */
  const jpeg = () => Buffer.from(`photo ${++photos}`);
  const phone = async (roles: Array<[string, string]> = [[gz, 'intake_only']]) => { const p = await intakePhone(h, gz, roles); await p.kit(); return p; };
  /** A registration that declares these files, accepted. Answers its id and the person ids by form key. */
  const registered = async (p: Pick<IntakePhone, 'send'>, files: IntakeFileDecl[], over: { missing?: string[]; wakalah?: Record<string, Record<string, unknown>> } = {}) => {
    const form = motherForm(String(++n), over.wakalah ? { wakalah: over.wakalah } : {});
    const x = intakeItem(gz, {
      ...form,
      // every paper the form asks for is at hand: the server then asks for each one that is not attached
      documents: (form as unknown as { documents: object[] }).documents.map((d) => ({ ...d, state: 'file', reason: undefined })),
      missingDocuments: (over.missing ?? []).map((documentTypeId) => ({ personKey: 'elder', documentTypeId, reason: 'lost' })),
    }, { files });
    expect((await p.send(x)).body.items).toEqual([{ id: x.intake.id, status: 'accepted' }]);
    const people = await h.admin<{ id: string; key: string; household: string }>(`select q.id, split_part(q.name_en, ' ', 1) as key, q.household_id as household from persons q join intake_submissions s on q.household_id = any(s.household_ids) where s.id = $1`, [x.intake.id]);
    // these tests are about the papers they name, so what the form asked for besides is taken away
    await h.admin(`delete from documents where household_id = $1 and status = 'requested'`, [people[0]!.household]);
    return { id: x.intake.id, person: Object.fromEntries(people.map((q) => [q.key, q.id])), household: people[0]!.household };
  };
  const row = async (f: IntakeFileDecl) => (await h.admin<{ s3_key: string; uploaded_at: Date | null }>(`select s3_key, uploaded_at from intake_files where id = $1`, [f.id]))[0]!;
  const declare = (f: IntakeFileDecl, over: object = {}) => ({ fileId: f.id, sha256: f.sha256, size: f.size, contentType: f.contentType, ...over });
  const presign = (p: Sender, f: IntakeFileDecl, over: object = {}) => p.post('/api/field/intake/files/presign', declare(f, over));
  const complete = (p: Sender, f: IntakeFileDecl) => p.post('/api/field/intake/files/complete', { fileId: f.id });
  const said = async (r: ReturnType<Sender['post']>) => { const x = await r; return [x.status, x.body.error]; };
  /** What the phone does: presign, PUT, complete. */
  const upload = async (p: Sender, f: IntakeFileDecl, bytes: Buffer) => {
    const r = await presign(p, f);
    expect(r.status).toBe(201);
    const { s3_key } = await row(f);
    expect(h.files.puts.at(-1)).toEqual({ key: s3_key, contentType: f.contentType, size: f.size });
    expect(r.body.url).toContain(encodeURIComponent(s3_key));
    h.files.put(s3_key, bytes, f.contentType);
    const done = await complete(p, f);
    expect([done.status, done.body]).toEqual([200, { ok: true }]);
    return s3_key;
  };
  const documents = (person: string) => h.admin(`select id, document_type_id as type, area, status, missing_reason, s3_key, sha256, size_bytes::int as size, content_type, uploaded_at is not null as uploaded from documents where person_id = $1 order by created_at, id`, [person]);
  const missingItem = async (household: string) => (await h.admin<{ status: string }>(`select status from review_items where household_id = $1 and kind = 'missing_documents'`, [household])).map((x) => x.status);

  beforeAll(async () => {
    h = await startHarness();
    [gz, wb] = [h.country('GZ'), h.country('WB')];
    admin = await h.login(await h.newUser([[wb, 'system_admin']]));
    const type = async (name: string) => (await h.admin<{ id: string }>(`select id from document_types where name_en = $1`, [name]))[0]!.id;
    [birth, visa] = [await type('Birth Certificate'), await type('Visa Document')];
  }, 120_000);
  afterAll(() => h?.stop());
  afterEach(() => { delete process.env.FIELD_APP_MIN_VERSION; });

  it('presign, PUT and complete for each kind; only a document enters the record of the person', async () => {
    const p = await phone();
    const bytes = { sig: PNG, strokes: Buffer.from('{"s":[]}'), thumb: jpeg(), doc: jpeg() };
    const files = [fileOf('mother', 'consent_signature', bytes.sig), fileOf('mother', 'consent_strokes', bytes.strokes), fileOf('mother', 'consent_thumbprint', bytes.thumb), fileOf('elder', 'document', bytes.doc, birth)];
    const r = await registered(p, files, { wakalah: { mother: SIGNATURE } });
    for (const [i, b] of Object.values(bytes).entries()) {
      const key = await upload(p, files[i]!, b);
      expect(key).toBe(i === 3 ? `docs/${gz}/${r.person.elder}/${files[i]!.id}` : `intake/${gz}/${r.id}/${files[i]!.id}`);
      expect((await row(files[i]!)).uploaded_at).not.toBeNull();
    }
    expect(await documents(r.person.mother!)).toEqual([]);
    expect(await documents(r.person.elder!)).toEqual([{
      id: files[3]!.id, type: birth, area: 'general', status: 'uploaded', missing_reason: null, s3_key: (await row(files[3]!)).s3_key, sha256: sha(bytes.doc), size: bytes.doc.length, content_type: 'image/jpeg', uploaded: true,
    }]);
    // staff who may open the family see it as any other document
    const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const url = await h.get(`/api/documents/${files[3]!.id}/url`, manager).set('x-country-id', gz);
    expect([url.status, url.body.url]).toEqual([200, expect.stringContaining(files[3]!.id)]);
  });

  it('two photos of one type for one person both arrive', async () => {
    const p = await phone();
    const [a, b] = [jpeg(), jpeg()];
    const files = [fileOf('elder', 'document', a, birth), fileOf('elder', 'document', b, birth)];
    const r = await registered(p, files);
    await upload(p, files[0]!, a);
    await upload(p, files[1]!, b);
    expect((await documents(r.person.elder!)).map((d) => [d.id, d.status]).sort()).toEqual(files.map((f) => [f.id, 'uploaded']).sort());
  });

  it('a missing or requested paper becomes uploaded, and the item closes with the last one', async () => {
    const p = await phone();
    const [a, b, c] = [jpeg(), jpeg(), jpeg()];
    const files = [fileOf('elder', 'document', a, birth), fileOf('elder', 'document', b, birth), fileOf('elder', 'document', c, visa)];
    const r = await registered(p, files, { missing: [birth, visa] });
    const elder = r.person.elder!;
    await h.admin(`update documents set status = 'requested', missing_reason = null where person_id = $1 and document_type_id = $2`, [elder, visa]);
    const slots = Object.fromEntries((await documents(elder)).map((d) => [d.type as string, d.id as string]));
    const key = await upload(p, files[0]!, a);
    expect(await documents(elder)).toContainEqual(expect.objectContaining({ id: slots[birth], type: birth, status: 'uploaded', missing_reason: null, s3_key: key, sha256: sha(a), uploaded: true }));
    expect(await documents(elder)).toHaveLength(2);
    expect(await missingItem(r.household)).toEqual(['open']);
    await upload(p, files[1]!, b); // the second side: a row of its own
    await upload(p, files[2]!, c);
    expect((await documents(elder)).map((d) => [d.id, d.status]).sort()).toEqual([[slots[birth], 'uploaded'], [slots[visa], 'uploaded'], [files[1]!.id, 'uploaded']].sort());
    expect(await missingItem(r.household)).toEqual(['done']);
  });

  it('a web upload in progress is not touched', async () => {
    const p = await phone();
    const a = jpeg();
    const file = fileOf('elder', 'document', a, birth);
    const r = await registered(p, [file]);
    const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const web = await h.post(`/api/persons/${r.person.elder}/documents`, manager, { documentTypeId: birth, contentType: 'application/pdf', size: 10 }).set('x-country-id', gz).expect(201);
    const before = (await documents(r.person.elder!))[0];
    await upload(p, file, a);
    const after = await documents(r.person.elder!);
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(before);
    expect(before).toMatchObject({ id: web.body.documentId, status: 'pending_upload' });
  });

  it('a hash, size or type that differs is refused, when asking and when completing', async () => {
    const p = await phone();
    const a = jpeg();
    const file = fileOf('elder', 'document', a, birth);
    const r = await registered(p, [file]);
    for (const over of [{ sha256: sha(Buffer.from('x')) }, { size: a.length + 1 }, { contentType: 'image/png' }]) {
      const x = await presign(p, file, over);
      expect([x.status, x.body.error, x.body.params]).toEqual([409, 'file_mismatch', { kind: 'document' }]);
    }
    expect(await said(complete(p, file))).toEqual([409, 'file_mismatch']); // nothing is stored yet
    const { s3_key } = await row(file);
    for (const [bytes, type] of [[Buffer.from('another file'), 'image/jpeg'], [a.subarray(0, 3), 'image/jpeg'], [a, 'application/pdf']] as const) {
      h.files.put(s3_key, bytes, type);
      expect(await said(complete(p, file))).toEqual([409, 'file_mismatch']);
    }
    expect((await row(file)).uploaded_at).toBeNull();
    expect(await documents(r.person.elder!)).toEqual([]);
    await upload(p, file, a); // cut off, then sent again from the start
  });

  it('an uploaded file cannot be replaced, and completing twice, also at the same moment, writes one document', async () => {
    const p = await phone();
    const a = jpeg();
    const file = fileOf('elder', 'document', a, birth);
    const r = await registered(p, [file], { missing: [birth] });
    expect((await presign(p, file)).status).toBe(201);
    const { s3_key } = await row(file);
    h.files.put(s3_key, a, 'image/jpeg');
    const both = await Promise.all([complete(p, file), complete(p, file)]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    const stored = await documents(r.person.elder!);
    expect(stored).toHaveLength(1);
    h.files.put(s3_key, Buffer.from('swapped'), 'image/jpeg');
    expect((await complete(p, file)).body).toEqual({ ok: true });
    expect(await documents(r.person.elder!)).toEqual(stored);
    const again = await presign(p, file);
    expect([again.status, again.body.error, again.body.params]).toEqual([409, 'file_already_uploaded', { kind: 'document' }]);
  });

  it('another user, another phone and an undeclared id get the same refusal', async () => {
    const p = await phone();
    const file = fileOf('elder', 'document', jpeg(), birth);
    await registered(p, [file]);
    const colleague = await phone([[gz, 'country_manager']]);
    // the same person on a second phone
    const device = randomUUID();
    const token = await h.loginField(p.u, device);
    const second: Sender = { post: (path, b = {}) => h.withOrigin(h.http().post(path)).set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', '1.0.0').send(b) };
    expect((await second.post('/api/field/devices', { deviceId: device, platform: 'android', model: 'P', osVersion: '14', appVersion: '1.0.0' })).status).toBe(201);
    const answers = [];
    for (const [who, f] of [[colleague, file], [second, file], [p, { ...file, id: randomUUID() }]] as Array<[Sender, IntakeFileDecl]>) {
      for (const r of [await presign(who, f), await complete(who, f)]) answers.push(JSON.stringify([r.status, r.body]));
    }
    expect(new Set(answers).size).toBe(1);
    expect(JSON.parse(answers[0]!)).toMatchObject([409, { error: 'file_not_expected', params: {} }]);
  });

  it('intake-only staff can upload but still cannot open the family or list its documents', async () => {
    const p = await phone();
    const a = jpeg();
    const file = fileOf('elder', 'document', a, birth);
    const r = await registered(p, [file]);
    await upload(p, file, a);
    for (const path of [`/api/households/${r.household}`, `/api/documents/${file.id}/url`, `/api/persons/${r.person.elder}/wakalah`]) expect(await said(p.get(path) as ReturnType<Sender['post']>)).toEqual([403, 'permission_denied']);
  });

  it('the files of an accepted registration follow whatever the sender may do now, also from an old app', async () => {
    const p = await phone();
    const [a, b] = [jpeg(), jpeg()];
    const files = [fileOf('elder', 'document', a, birth), fileOf('elder', 'document', b, birth)];
    await registered(p, files);
    await p.override(gz, 'intake', 'revoke');
    process.env.FIELD_APP_MIN_VERSION = '9.0.0';
    await upload(p, files[0]!, a);
    expect((await h.post(`/api/devices/${p.device}/wipe`, admin, { reason: 'lost' })).status).toBe(200);
    await upload(p, files[1]!, b);
  });

  it('the files of a country locked since are still accepted, also from a sign-in that is over; other countries wait', async () => {
    const p = await phone([[gz, 'intake_only'], [wb, 'intake_only']]);
    await p.kit(wb);
    const [a, b] = [jpeg(), jpeg()];
    const [here, later] = [fileOf('elder', 'document', a, birth), fileOf('elder', 'document', b, birth)];
    const r = await registered(p, [here], { missing: [birth] });
    const other = intakeItem(wb, motherForm(String(++n)), { files: [later] });
    expect((await p.send(other)).body.items[0].status).toBe('accepted');
    await h.post(`/api/countries/${gz}/lock`, admin, { reason: 'drill' }).expect(201);
    try {
      await p.expire();
      await upload(p, here, a);
      for (const x of [presign(p, later), complete(p, later)]) expect(await said(x)).toEqual([403, 'queue_signin_denied']);
    } finally {
      await h.post(`/api/countries/${gz}/unlock`, admin, {}).expect(201);
    }
    expect((await documents(r.person.elder!)).map((d) => d.status)).toEqual(['uploaded']);
    expect(await missingItem(r.household)).toEqual(['done']);
    await upload(await p.signIn(), later, b);
  });

  it('a queue-only sign-in sends the files of its listed registrations only', async () => {
    const p = await phone();
    const [a, b] = [jpeg(), jpeg()];
    const [mine, unlisted] = [fileOf('elder', 'document', a, birth), fileOf('elder', 'document', b, birth)];
    const r = await registered(p, [mine]);
    await registered(p, [unlisted]);
    await h.admin('update users set deactivated_at = now() where id = $1', [p.u.id]);
    const queue = await p.queueSignIn(r.id);
    await upload(queue, mine, a);
    for (const x of [presign(queue, unlisted), complete(queue, unlisted)]) expect(await said(x)).toEqual([403, 'queue_signin_denied']);
    expect((await row(unlisted)).uploaded_at).toBeNull();
    // the id of the file itself opens nothing
    const byFile = await p.queueSignIn(unlisted.id);
    expect(await said(presign(byFile, unlisted))).toEqual([403, 'queue_signin_denied']);
  });
});
