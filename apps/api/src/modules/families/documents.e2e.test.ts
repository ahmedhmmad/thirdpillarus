import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('document types, documents and restricted medical records', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session; // case worker, no `medical`
  let medic: Session; // case worker with a `medical` override in GZ
  let viewer: Session;
  let admin: Session;
  let outsider: Session; // case worker in EG only
  let householdId: string;
  let personId: string;
  let generalType: string;
  let medicalType: string;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const typeId = async (name: string) => (await h.admin<{ id: string }>(`select id from document_types where name_en = $1`, [name]))[0]!.id;
  const household = (s: Session) => inGz(h.get(`/api/households/${householdId}`, s));
  const auditViews = async (docId: string) =>
    Number((await h.admin<{ n: string }>(`select count(*)::text n from audit_log where action = 'document_view' and context->>'documentId' = $1`, [docId]))[0]!.n);

  /** A document row straight in the database, in any status. */
  async function seedDoc(o: { type: string; area: 'general' | 'medical'; key: string; status?: string; body?: Buffer }) {
    const body = o.body ?? Buffer.from(`file ${o.key}`);
    const status = o.status ?? 'uploaded';
    const sha = createHash('sha256').update(body).digest('hex');
    const [row] = await h.admin<{ id: string }>(
      `insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status, sha256, uploaded_at)
       values ($1,$2,$3,$4,$5,$6,$7,'application/pdf',$8,$9,$10) returning id`,
      [gz, householdId, personId, o.type, o.area, o.key, body.length, status, status === 'uploaded' ? sha : null, status === 'uploaded' ? new Date() : null]);
    if (status === 'uploaded') h.files.put(o.key, body);
    return row!.id;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const medicUser = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [medicUser.id, gz]);
    medic = await h.login(medicUser);
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    outsider = await h.login(await h.newUser([[eg, 'case_worker']]));
    generalType = await typeId('Birth Certificate');
    medicalType = await typeId('Surgical Records');
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','two_parents','staff','ar') returning id`, [gz]);
    householdId = hh!.id;
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Docs Head','1980-01-01','male') returning id`, [gz, householdId]);
    personId = p!.id;
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, diagnosis, treatment, urgency, mobility, evacuated, monthly_cost_minor, monthly_cost_currency)
                   values ($1,$2,'{chronic,injury}','Zebra fever','yes','urgent','wheelchair',true,12050,'USD')`, [gz, personId]);
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  describe('restricted medical records (Review Focus 4)', () => {
    let medDoc: string;
    let genDoc: string;
    beforeAll(async () => {
      genDoc = await seedDoc({ type: generalType, area: 'general', key: `docs/${gz}/seed-general` });
      medDoc = await seedDoc({ type: medicalType, area: 'medical', key: `medical/${gz}/seed-medical` });
    });

    it('a Case Worker without medical gets 404 (not 403) on a medical document URL, and no audit row', async () => {
      const res = await inGz(h.get(`/api/documents/${medDoc}/url`, worker)).expect(404);
      expect(JSON.stringify(res.body)).not.toContain('medical');
      expect(await auditViews(medDoc)).toBe(0);
      expect(h.files.gets.some((g) => g.key.includes('seed-medical'))).toBe(false);
    });

    it('the 404 for a medical document is the same as for a document id that does not exist', async () => {
      const real = await inGz(h.get(`/api/documents/${medDoc}/url`, worker)).expect(404);
      const ghost = await inGz(h.get(`/api/documents/00000000-0000-4000-8000-000000000000/url`, worker)).expect(404);
      expect(real.body).toEqual(ghost.body);
      await inGz(h.post(`/api/documents/${medDoc}/confirm`, worker)).expect(404);
    });

    it('without medical the household record has no medical documents and no medicalNeeds key at all', async () => {
      const res = await household(worker).expect(200);
      const text = JSON.stringify(res.body);
      expect(res.body.documents.map((d: { id: string }) => d.id)).toEqual([genDoc]);
      expect(res.body).not.toHaveProperty('medicalNeeds');
      for (const secret of ['Zebra fever', 'wheelchair', 'chronic', 'seed-medical', 'Surgical Records', 'medical/']) expect(text).not.toContain(secret);
    });

    it('with a medical override the same user sees the medical document, the needs, and can open the file', async () => {
      const res = await household(medic).expect(200);
      expect(res.body.documents.map((d: { id: string }) => d.id).sort()).toEqual([genDoc, medDoc].sort());
      expect(res.body.documents.find((d: { id: string }) => d.id === medDoc).documentType).toMatchObject({ nameEn: 'Surgical Records', area: 'medical' });
      expect(res.body.medicalNeeds).toEqual([
        expect.objectContaining({ personId, conditions: ['chronic', 'injury'], diagnosis: 'Zebra fever', treatment: 'yes', urgency: 'urgent', mobility: 'wheelchair', evacuated: true, monthlyCost: { minor: '12050', currency: 'USD' } }),
      ]);
      const url = await inGz(h.get(`/api/documents/${medDoc}/url`, medic)).expect(200);
      expect(url.body.url).toContain('memory://get/');
      expect(url.body.expiresInSeconds).toBe(300);
    });

    it('the record never lists s3 keys or checksums, for anyone', async () => {
      const text = JSON.stringify((await household(medic).expect(200)).body);
      expect(text).not.toContain('seed-');
      expect(text).not.toMatch(/sha256|s3Key|s3_key/);
    });

    it('a medical override in another country does not open this country', async () => {
      const other = await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [other.id, eg]);
      const s = await h.login(other);
      await inGz(h.get(`/api/documents/${medDoc}/url`, s)).expect(404);
      expect(await household(s).expect(200).then((r) => r.body)).not.toHaveProperty('medicalNeeds');
    });

    it('a revoked medical override closes it again', async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [u.id, gz]);
      const s = await h.login(u);
      await inGz(h.get(`/api/documents/${medDoc}/url`, s)).expect(200);
      await h.admin(`update user_permission_overrides set effect = 'revoke' where user_id = $1`, [u.id]);
      await inGz(h.get(`/api/documents/${medDoc}/url`, s)).expect(404);
    });

    it('search and list never expose medical data', async () => {
      await h.admin(`update persons set name_en = 'Searchable Docs Head' where id = $1`, [personId]);
      for (const q of ['Zebra', 'Zebra fever', 'wheelchair', 'Surgical']) {
        const res = await inGz(h.get(`/api/households?q=${encodeURIComponent(q)}`, medic)).expect(200); // even a medic: it is the name search
        expect(res.body.items, q).toEqual([]);
      }
      const list = await inGz(h.get('/api/households?q=Searchable%20Docs%20Head', worker)).expect(200);
      expect(list.body.items).toHaveLength(1);
      const text = JSON.stringify(list.body);
      expect(text).not.toMatch(/medical|diagnosis|Zebra|documents/i);
    });

    it('a user without medical cannot upload a medical type (404), a user with it can', async () => {
      await inGz(h.post(`/api/persons/${personId}/documents`, worker, { documentTypeId: medicalType, contentType: 'application/pdf', size: 100 })).expect(404);
      await inGz(h.post(`/api/persons/${personId}/documents/missing`, worker, { documentTypeId: medicalType, reason: 'lost' })).expect(404);
      const ok = await inGz(h.post(`/api/persons/${personId}/documents`, medic, { documentTypeId: medicalType, contentType: 'application/pdf', size: 100 })).expect(201);
      const [row] = await h.admin<{ s3_key: string; area: string }>(`select s3_key, area from documents where id = $1`, [ok.body.documentId]);
      expect(row!.area).toBe('medical');
      expect(row!.s3_key).toBe(`medical/${gz}/${personId}/${ok.body.documentId}`);
    });
  });

  describe('uploads', () => {
    const body = (extra: object = {}) => ({ documentTypeId: generalType, contentType: 'application/pdf', size: 2048, ...extra });
    const upload = (s: Session, b: object = body(), person = personId) => inGz(h.post(`/api/persons/${person}/documents`, s, b));

    it('returns a document id and a presigned PUT, and files general documents under docs/', async () => {
      const res = await upload(worker).expect(201);
      expect(res.body.documentId).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body.uploadUrl).toContain('memory://put/');
      const put = h.files.puts.at(-1)!;
      expect(put).toEqual({ key: `docs/${gz}/${personId}/${res.body.documentId}`, contentType: 'application/pdf', size: 2048 });
      const [row] = await h.admin<{ status: string }>(`select status from documents where id = $1`, [res.body.documentId]);
      expect(row!.status).toBe('pending_upload');
    });

    it('refuses other content types (text/html) and files over 10 MB with 422', async () => {
      await upload(worker, body({ contentType: 'text/html' })).expect(422);
      await upload(worker, body({ contentType: 'application/x-msdownload' })).expect(422);
      await upload(worker, body({ size: 11 * 1024 * 1024 })).expect(422);
      await upload(worker, body({ size: 10 * 1024 * 1024 + 1 })).expect(422);
      await upload(worker, body({ size: 0 })).expect(422);
      await upload(worker, body({ size: 10 * 1024 * 1024 })).expect(201);
      for (const ct of ['image/jpeg', 'image/png', 'image/webp']) await upload(worker, body({ contentType: ct })).expect(201);
    });

    it('answers 404 for an unknown person or type, 422 for an inactive type, and never crosses countries', async () => {
      await upload(worker, body(), '00000000-0000-4000-8000-000000000000').expect(404);
      await upload(worker, body({ documentTypeId: '00000000-0000-4000-8000-000000000000' })).expect(404);
      const t = await typeId('Lease Agreement');
      await h.admin(`update document_types set active = false where id = $1`, [t]);
      try {
        await upload(worker, body({ documentTypeId: t })).expect(422);
      } finally {
        await h.admin(`update document_types set active = true where id = $1`, [t]);
      }
      await h.post(`/api/persons/${personId}/documents`, outsider, body()).set('x-country-id', eg).expect(404);
      await h.post(`/api/persons/${personId}/documents`, outsider, body()).set('x-country-id', gz).expect(403);
    });

    it('confirm before the object exists is 409; after it exists it stores the checksum and size', async () => {
      const up = await upload(worker).expect(201);
      const id = up.body.documentId as string;
      const res409 = await inGz(h.post(`/api/documents/${id}/confirm`, worker)).expect(409);
      expect(res409.body.error).toBe('not_uploaded');
      const file = Buffer.alloc(2048, 7);
      h.files.put(`docs/${gz}/${personId}/${id}`, file);
      const ok = await inGz(h.post(`/api/documents/${id}/confirm`, worker)).expect(201);
      expect(ok.body).toEqual({ documentId: id, status: 'uploaded', sha256: createHash('sha256').update(file).digest('hex'), size: 2048 });
      const [row] = await h.admin<{ status: string; sha256: string; uploaded_at: Date }>(`select status, sha256, uploaded_at from documents where id = $1`, [id]);
      expect(row).toMatchObject({ status: 'uploaded', sha256: ok.body.sha256 });
      expect(row!.uploaded_at).toBeTruthy();
      // a second confirm changes nothing
      await inGz(h.post(`/api/documents/${id}/confirm`, worker)).expect(201);
    });

    it('confirm refuses an object of a different size than was declared', async () => {
      const up = await upload(worker).expect(201);
      h.files.put(`docs/${gz}/${personId}/${up.body.documentId}`, Buffer.alloc(10));
      const res = await inGz(h.post(`/api/documents/${up.body.documentId}/confirm`, worker)).expect(409);
      expect(res.body.error).toBe('size_mismatch');
    });

    it('the URL of a file that is not uploaded yet is 409', async () => {
      const up = await upload(worker).expect(201);
      await inGz(h.get(`/api/documents/${up.body.documentId}/url`, worker)).expect(409);
    });

    it('viewing writes exactly one document_view audit row per view, with who and which document', async () => {
      const id = await seedDoc({ type: generalType, area: 'general', key: `docs/${gz}/view-me` });
      expect(await auditViews(id)).toBe(0);
      const res = await inGz(h.get(`/api/documents/${id}/url`, worker)).expect(200);
      expect(res.body.url).toContain('memory://get/');
      // The same request also gives the link the page shows the file with, so one view is one audit row.
      expect(res.body.viewUrl).toContain('memory://view/');
      expect(await auditViews(id)).toBe(1);
      const rows = await h.admin<{ kind: string; user_id: string; context: { personId: string; countryId: string } }>(
        `select kind, user_id, context from audit_log where action = 'document_view' and context->>'documentId' = $1`, [id]);
      expect(rows[0]).toMatchObject({ kind: 'business', context: { personId, countryId: gz } });
      expect(rows[0]!.user_id).toBeTruthy();
      await inGz(h.get(`/api/documents/${id}/url`, viewer)).expect(200);
      expect(await auditViews(id)).toBe(2);
    });
  });

  describe('permissions', () => {
    it('View Only reads (url) but cannot upload, confirm or mark missing', async () => {
      const id = await seedDoc({ type: generalType, area: 'general', key: `docs/${gz}/viewer-doc` });
      await inGz(h.get(`/api/documents/${id}/url`, viewer)).expect(200);
      await inGz(h.post(`/api/persons/${personId}/documents`, viewer, { documentTypeId: generalType, contentType: 'application/pdf', size: 5 })).expect(403);
      await inGz(h.post(`/api/documents/${id}/confirm`, viewer)).expect(403);
      await inGz(h.post(`/api/persons/${personId}/documents/missing`, viewer, { documentTypeId: generalType, reason: 'lost' })).expect(403);
    });

    it('a user of another country cannot reach a guessed document id', async () => {
      const id = await seedDoc({ type: generalType, area: 'general', key: `docs/${gz}/foreign` });
      await h.get(`/api/documents/${id}/url`, outsider).set('x-country-id', eg).expect(404);
      await h.get(`/api/documents/${id}/url`, outsider).set('x-country-id', gz).expect(403);
    });
  });

  describe('missing documents', () => {
    it('marks a document missing with a reason, once per person and type, and a later upload fills that slot', async () => {
      const t = await typeId('Visa Document');
      const first = await inGz(h.post(`/api/persons/${personId}/documents/missing`, worker, { documentTypeId: t, reason: 'lost' })).expect(201);
      expect(first.body.status).toBe('missing');
      const again = await inGz(h.post(`/api/persons/${personId}/documents/missing`, worker, { documentTypeId: t, reason: 'being_issued' })).expect(201);
      expect(again.body.documentId).toBe(first.body.documentId);
      const [row] = await h.admin<{ status: string; missing_reason: string; s3_key: string | null }>(`select status, missing_reason, s3_key from documents where id = $1`, [first.body.documentId]);
      expect(row).toEqual({ status: 'missing', missing_reason: 'being_issued', s3_key: null });
      await inGz(h.post(`/api/persons/${personId}/documents/missing`, worker, { documentTypeId: t, reason: 'bogus' })).expect(422);
      // the household record lists it as missing, with its reason
      const rec = await household(worker).expect(200);
      expect(rec.body.documents.find((d: { id: string }) => d.id === first.body.documentId)).toMatchObject({ status: 'missing', missingReason: 'being_issued', contentType: null, size: null, uploadedAt: null });
      // an upload for the same type reuses the slot
      const up = await inGz(h.post(`/api/persons/${personId}/documents`, worker, { documentTypeId: t, contentType: 'image/png', size: 9 })).expect(201);
      expect(up.body.documentId).toBe(first.body.documentId);
      const [after] = await h.admin<{ status: string; missing_reason: string | null }>(`select status, missing_reason from documents where id = $1`, [first.body.documentId]);
      expect(after).toEqual({ status: 'pending_upload', missing_reason: null });
    });
  });

  describe('document types', () => {
    it('lists 11 general and 6 medical types with the upload field mapping', async () => {
      const res = await h.get('/api/document-types', admin).expect(200);
      const items = res.body.items as Array<{ id: string; nameEn: string; area: string; active: boolean; defaultFor: string[] }>;
      expect(items.filter((i) => i.area === 'general')).toHaveLength(11);
      expect(items.filter((i) => i.area === 'medical')).toHaveLength(6);
      expect(items.find((i) => i.nameEn === 'Photo for ID Card')!.defaultFor).toEqual(['portrait_photo']);
      expect(items.find((i) => i.nameEn === 'Surgical Records')!.defaultFor).toEqual([]);
      expect(items.every((i) => i.active)).toBe(true);
      await h.get('/api/document-types', worker).expect(200); // staff choose a type when they upload
    });

    it('is refused for a Case Worker, View Only and Country Manager: create, change and delete', async () => {
      const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
      for (const s of [worker, viewer, cm]) {
        await h.post('/api/document-types', s, { nameAr: 'س', nameEn: 'Nope', area: 'general' }).expect(403);
        await h.patch(`/api/document-types/${generalType}`, s, { active: false }).expect(403);
        await h.del(`/api/document-types/${generalType}`, s).expect(403);
      }
      const [still] = await h.admin<{ active: boolean }>(`select active from document_types where id = $1`, [generalType]);
      expect(still!.active).toBe(true);
    });

    it('a System Admin creates, renames, deactivates and remaps a type, all audited', async () => {
      const c = await h.post('/api/document-types', admin, { nameAr: 'فاتورة كهرباء', nameEn: 'Utility bill', area: 'general' }).expect(201);
      expect(c.body).toMatchObject({ nameEn: 'Utility bill', area: 'general', active: true, defaultFor: [] });
      const id = c.body.id as string;
      await h.post('/api/document-types', admin, { nameAr: 'x', nameEn: 'UTILITY BILL', area: 'general' }).expect(409);
      await h.post('/api/document-types', admin, { nameAr: 'x', nameEn: 'X', area: 'other' }).expect(422);
      const p = await h.patch(`/api/document-types/${id}`, admin, { nameEn: 'Utility bill (copy)', active: false, defaultFor: ['lease'] }).expect(200);
      expect(p.body).toMatchObject({ nameEn: 'Utility bill (copy)', active: false, defaultFor: [] }); // switching off wins over a default in the same request
      expect((await h.get('/api/document-types', admin)).body.items.find((i: { nameEn: string }) => i.nameEn === 'Lease Agreement').defaultFor).toEqual(['lease']); // the request switched the type off, so its default was not taken
      await h.patch(`/api/document-types/${id}`, admin, { area: 'medical' }).expect(422); // the area never changes
      await h.patch(`/api/document-types/${id}`, admin, {}).expect(422);
      await h.patch(`/api/document-types/${medicalType}`, admin, { defaultFor: ['visa'] }).expect(422);
      const audits = await h.admin<{ n: string }>(`select count(*)::text n from audit_log where table_name = 'document_types' and row_id = $1`, [id]);
      expect(Number(audits[0]!.n)).toBeGreaterThanOrEqual(2);
    });

    it('DELETE returns 400 document_type_delete_disabled, saying to switch the type off instead', async () => {
      const t = await typeId('Guardianship Document');
      const res = await h.del(`/api/document-types/${t}`, admin).expect(400);
      expect(res.body.error).toBe('document_type_delete_disabled');
      expect(res.body.message).toMatch(/switch .*off/i);
      const [still] = await h.admin<{ n: string }>(`select count(*)::text n from document_types where id = $1`, [t]);
      expect(still!.n).toBe('1');
    });

    it('deactivating a type removes it from upload_field_defaults', async () => {
      const t = await typeId('Lease Agreement');
      await h.patch(`/api/document-types/${t}`, admin, { defaultFor: ['lease'] }).expect(200);
      const res = await h.patch(`/api/document-types/${t}`, admin, { active: false }).expect(200);
      expect(res.body).toMatchObject({ active: false, defaultFor: [] });
      const rows = await h.admin<{ field: string }>(`select field from upload_field_defaults where document_type_id = $1`, [t]);
      expect(rows).toEqual([]);
      await h.patch(`/api/document-types/${t}`, admin, { active: true }).expect(200); // switching back on does not restore it
      expect((await h.admin(`select 1 from upload_field_defaults where document_type_id = $1`, [t]))).toHaveLength(0);
    });
  });

  describe('audit log and upload details', () => {
    it('GET /api/audit shows no medical rows to a reader without medical, and shows them with it', async () => {
      const medDoc = await seedDoc({ type: medicalType, area: 'medical', key: `medical/${gz}/audit-med` });
      await inGz(h.get(`/api/documents/${medDoc}/url`, medic)).expect(200); // business row, area medical
      await h.admin(`update medical_needs set mobility = 'crutches' where person_id = $1`, [personId]); // no user: row audit still written
      const cmUser = await h.newUser([[gz, 'country_manager']]);
      const plain = await h.login(cmUser);
      const boss = await h.newUser([[gz, 'country_manager']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [boss.id, gz]);
      const withMed = await h.login(boss);
      const sysAdmin = admin; // system admin holds no medical either
      type Row = { tableName: string | null; action: string; context: { area?: string } | null; after: { area?: string } | null };
      const medicalRows = (rows: Row[]) => rows.filter((r) => r.tableName === 'medical_needs' || r.context?.area === 'medical' || (r.tableName === 'documents' && r.after?.area === 'medical'));
      for (const s of [plain, sysAdmin]) {
        const res = await h.get('/api/audit?limit=200', s).expect(200);
        expect(medicalRows(res.body.items)).toEqual([]);
        expect(JSON.stringify(res.body)).not.toContain('audit-med');
      }
      const seen = await h.get('/api/audit?limit=200', withMed).expect(200);
      expect(medicalRows(seen.body.items).length).toBeGreaterThan(0);
      expect(seen.body.items.some((r: Row) => r.action === 'document_view' && r.context?.area === 'medical')).toBe(true);
    });

    it('confirm refuses a stored object whose content type differs from the declared one (409)', async () => {
      const up = await inGz(h.post(`/api/persons/${personId}/documents`, worker, { documentTypeId: generalType, contentType: 'image/png', size: 8 })).expect(201);
      h.files.put(`docs/${gz}/${personId}/${up.body.documentId}`, Buffer.alloc(8), 'text/html');
      const res = await inGz(h.post(`/api/documents/${up.body.documentId}/confirm`, worker)).expect(409);
      expect(res.body.error).toBe('content_type_mismatch');
    });

    it('a second upload request for the same person and type reuses the pending row', async () => {
      const t = await typeId('Death Certificate');
      const a = await inGz(h.post(`/api/persons/${personId}/documents`, worker, { documentTypeId: t, contentType: 'image/png', size: 8 })).expect(201);
      const b = await inGz(h.post(`/api/persons/${personId}/documents`, worker, { documentTypeId: t, contentType: 'application/pdf', size: 9 })).expect(201);
      expect(b.body.documentId).toBe(a.body.documentId);
      const rows = await h.admin<{ content_type: string; size_bytes: string }>(`select content_type, size_bytes::text from documents where person_id = $1 and document_type_id = $2`, [personId, t]);
      expect(rows).toEqual([{ content_type: 'application/pdf', size_bytes: '9' }]);
    });
  });
});
