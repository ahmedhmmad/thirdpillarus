import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin<T extends pg.QueryResultRow>(url: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

describe('document types, documents and medical needs', () => {
  let db: TestDb;
  let gz: string, eg: string, person: string, household: string, generalType: string, medicalType: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const medical = async (api: Kysely<any>, ids: string) => { await sql`select set_config('app.medical_country_ids', ${ids}, false)`.execute(api); }; // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','EG')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    household = (await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    person = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Head') returning id`, [gz, household]))[0]!.id;
    generalType = (await admin<Row>(db.url, `select id from document_types where name_en = 'Birth Certificate'`))[0]!.id;
    medicalType = (await admin<Row>(db.url, `select id from document_types where name_en = 'Surgical Records'`))[0]!.id;
    const ins = `insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status) values ($1,$2,$3,$4,$5,$6,10,'application/pdf','pending_upload')`;
    await admin(db.url, ins, [gz, household, person, generalType, 'general', 'docs/a']);
    await admin(db.url, ins, [gz, household, person, medicalType, 'medical', 'medical/b']);
    await admin(db.url, `insert into medical_needs (country_id, person_id, diagnosis, treatment, urgency) values ($1,$2,'Type 1 diabetes','yes','ongoing')`, [gz, person]);
  });
  afterAll(async () => {
    await db.stop();
  });

  it('seeds the mockup: 11 general and 6 medical types (plus proof of delivery, 0030, and the signed sheet, 0041) and the upload field mapping', async () => {
    const t = await admin<Row>(db.url, `select area, count(*)::int n from document_types group by area order by area`);
    expect(t).toEqual([{ area: 'assistance', n: 1 }, { area: 'distribution', n: 1 }, { area: 'general', n: 11 }, { area: 'medical', n: 6 }]);
    const m = await admin<Row>(db.url, `select f.field, t.name_en from upload_field_defaults f left join document_types t on t.id = f.document_type_id order by f.field`);
    expect(m).toHaveLength(12);
    expect(m.find((r) => r.field === 'portrait_photo')!.name_en).toBe('Photo for ID Card');
    expect(m.find((r) => r.field === 'medical_record')!.name_en).toBeNull();
    expect(m.find((r) => r.field === 'partner_legal')!.name_en).toBe('Partner Legal Document');
  });

  it('without medical a session sees general documents only, and no medical needs', async () => {
    const api = db.asRole('app_api', [gz]);
    expect((await sql<Row>`select s3_key from documents order by s3_key`.execute(api)).rows.map((r) => r.s3_key)).toEqual(['docs/a']);
    expect((await sql<Row>`select 1 from medical_needs`.execute(api)).rows).toEqual([]);
  });

  it('with medical in the country a session sees both; medical in another country does not help', async () => {
    const withGz = db.asRole('app_api', [gz]);
    await medical(withGz, gz);
    expect((await sql<Row>`select s3_key from documents order by s3_key`.execute(withGz)).rows.map((r) => r.s3_key)).toEqual(['docs/a', 'medical/b']);
    expect((await sql<Row>`select diagnosis from medical_needs`.execute(withGz)).rows).toHaveLength(1);
    const other = db.asRole('app_api', [gz, eg]);
    await medical(other, eg);
    expect((await sql<Row>`select s3_key from documents`.execute(other)).rows.map((r) => r.s3_key)).toEqual(['docs/a']);
    expect((await sql<Row>`select 1 from medical_needs`.execute(other)).rows).toEqual([]);
  });

  it('medical in the GUC cannot widen the country scope', async () => {
    const api = db.asRole('app_api', [eg]);
    await medical(api, `${gz},${eg}`);
    expect((await sql<Row>`select 1 from documents`.execute(api)).rows).toEqual([]);
    expect((await sql<Row>`select 1 from medical_needs`.execute(api)).rows).toEqual([]);
  });

  it('a session without medical cannot insert or update a medical row', async () => {
    const api = db.asRole('app_api', [gz], U);
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status)
      values (${gz}, ${household}, ${person}, ${medicalType}, 'medical', 'medical/c', 5, 'application/pdf', 'pending_upload')`.execute(api)).rejects.toThrow(/row-level security/);
    await expect(sql`insert into medical_needs (country_id, person_id) values (${gz}, ${person})`.execute(api)).rejects.toThrow(/row-level security/);
    const upd = await sql`update documents set status = 'missing', s3_key = null, size_bytes = null, content_type = null where s3_key = 'medical/b'`.execute(api);
    expect(upd.numAffectedRows).toBe(0n);
  });

  it('a document must carry its type area, and a missing document needs no file', async () => {
    const api = db.asRole('app_api', [gz], U);
    await medical(api, gz);
    const otherMedical = (await admin<Row>(db.url, `select id from document_types where area = 'medical' and id <> $1 limit 1`, [medicalType]))[0]!.id as string;
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status)
      values (${gz}, ${household}, ${person}, ${otherMedical}, 'general', 'docs/x', 5, 'application/pdf', 'pending_upload')`.execute(api)).rejects.toThrow(/foreign key/);
    // the pending upload of generalType already holds its open slot (documents_open_slot covers pending_upload too)
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason)
      values (${gz}, ${household}, ${person}, ${generalType}, 'general', 'missing', 'lost')`.execute(api)).rejects.toThrow(/unique|duplicate/);
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status)
      values (${gz}, ${household}, ${person}, ${generalType}, 'general', 'docs/second', 5, 'application/pdf', 'pending_upload')`.execute(api)).rejects.toThrow(/unique|duplicate/);
    const otherType = (await admin<Row>(db.url, `select id from document_types where area = 'general' and id <> $1 limit 1`, [generalType]))[0]!.id as string;
    await sql`insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason)
      values (${gz}, ${household}, ${person}, ${otherType}, 'general', 'missing', 'lost')`.execute(api);
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason)
      values (${gz}, ${household}, ${person}, ${otherType}, 'general', 'missing', 'lost')`.execute(api)).rejects.toThrow(/unique|duplicate/);
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status)
      values (${gz}, ${household}, ${person}, ${generalType}, 'general', 'docs/big', 10485761, 'application/pdf', 'pending_upload')`.execute(api)).rejects.toThrow(/check/);
    await expect(sql`insert into documents (country_id, household_id, person_id, document_type_id, area, s3_key, size_bytes, content_type, status)
      values (${gz}, ${household}, ${person}, ${generalType}, 'general', 'docs/html', 5, 'text/html', 'pending_upload')`.execute(api)).rejects.toThrow(/check/);
  });

  it('medical rows are audited without the medical columns or the document kind', async () => {
    const api = db.asRole('app_api', [gz], U);
    await medical(api, gz);
    await sql`update medical_needs set diagnosis = 'Secret dx', urgency = 'critical' where person_id = ${person}`.execute(api);
    await sql`update documents set status = 'requested' where s3_key = 'medical/b'`.execute(api).catch(() => undefined);
    const rows = await admin<Row>(db.url, `select table_name, before::text b, after::text a, changed_fields from audit_log where table_name in ('medical_needs', 'documents') and user_id = $1`, [U]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain('Secret dx');
    expect(text).not.toContain('Type 1 diabetes');
    expect(text).not.toContain('medical/b');
    expect(text).not.toContain(medicalType);
  });

  it('audit_read hides medical_needs and medical-document rows from a reader without medical, whatever the audit scope', async () => {
    // a general document, a medical document and a medical need, all changed by U
    const w = db.asRole('app_api', [gz], U);
    await medical(w, gz);
    await sql`update medical_needs set mobility = 'cane' where person_id = ${person}`.execute(w);
    await sql`update documents set size_bytes = 11 where s3_key = 'medical/b'`.execute(w);
    await sql`update documents set size_bytes = 12 where s3_key = 'docs/a'`.execute(w);
    await sql`select app.audit_business('document_view', null, ${JSON.stringify({ documentId: person, countryId: gz, area: 'medical' })}::jsonb)`.execute(w);
    await sql`select app.audit_business('document_view', null, ${JSON.stringify({ documentId: person, countryId: gz, area: 'general' })}::jsonb)`.execute(w);
    const read = async (api: Kysely<any>, all: boolean) => // eslint-disable-line @typescript-eslint/no-explicit-any
      (await sql<Row>`select table_name, action, context, after from app.audit_read(${all}, ${[gz]}::uuid[], null, 200)`.execute(api)).rows;
    const kinds = (rows: Row[]) => ({
      needs: rows.filter((r) => r.table_name === 'medical_needs').length,
      medDocs: rows.filter((r) => r.table_name === 'documents' && r.after?.area === 'medical').length + rows.filter((r) => r.context?.area === 'medical').length,
      general: rows.filter((r) => r.table_name === 'documents' && r.after?.area === 'general').length + rows.filter((r) => r.context?.area === 'general').length,
    });
    for (const all of [true, false]) {
      const plain = db.asRole('app_api', [gz], U);
      const none = kinds(await read(plain, all));
      expect(none.needs).toBe(0);
      expect(none.medDocs).toBe(0);
      expect(none.general).toBeGreaterThan(0);
      const other = db.asRole('app_api', [gz, eg], U);
      await medical(other, eg); // medical elsewhere does not help
      expect(kinds(await read(other, all))).toEqual(none);
      const withMedical = db.asRole('app_api', [gz], U);
      await medical(withMedical, gz);
      const seen = kinds(await read(withMedical, all));
      expect(seen.needs).toBeGreaterThan(0);
      expect(seen.medDocs).toBeGreaterThan(1);
    }
  });

  it('app_api cannot delete documents or medical needs; app_worker has no access', async () => {
    const api = db.asRole('app_api', [gz]);
    await expect(sql`delete from documents`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from medical_needs`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from documents`.execute(db.asRole('app_worker', [gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`select 1 from medical_needs`.execute(db.asRole('app_worker', [gz]))).rejects.toThrow(/permission denied/);
  });
});
