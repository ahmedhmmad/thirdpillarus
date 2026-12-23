import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function admin(url: string, text: string, params: unknown[] = []): Promise<Row[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

const SHA = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const TYPES: Record<string, string> = { signature: 'image/png', signature_strokes: 'application/json', thumbprint: 'image/jpeg', family_photo: 'image/jpeg', document: 'image/jpeg' };

/** 0050: the files a handover declared, and how one becomes uploaded. */
describe('collection files (0050)', () => {
  let db: TestDb;
  let gz: string, other: string, program: string, loc: string, user: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const as = (scope: string[]) => db.asRole('app_api', scope, user);

  async function collection() {
    const d = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,$2,$3,'W','2031-01-10',$4,'zakat_and_sadaqah','USD') returning id`, [gz, `F-${Math.random().toString(36).slice(2, 10)}`, program, loc]))[0]!;
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const p = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh]))[0]!.id;
    const rec = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning *`, [gz, d.id, hh]))[0]!;
    const c = (await a(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, collected_by_person_id)
      values (gen_random_uuid(),$1,$2,$3,$4,$5,'scan','offline',$6,'2031-01-10T10:00:00Z',false,$7) returning id`, [gz, d.id, rec.id, hh, rec.station_id, user, p]))[0]!;
    return { dist: d.id as string, id: c.id as string };
  }
  type Coll = Awaited<ReturnType<typeof collection>>;

  const insertFile = (c: Coll, kind = 'signature', over: { sha256?: string; size?: number; content_type?: string } = {}, scope = [gz]) =>
    sql`insert into collection_files (collection_id, country_id, distribution_id, kind, sha256, size, content_type, s3_key)
      values (${c.id}::uuid, ${gz}::uuid, ${c.dist}::uuid, ${kind}, ${over.sha256 ?? SHA}, ${over.size ?? 100}::int, ${over.content_type ?? TYPES[kind] ?? 'x'}, ${`collections/x/${c.dist}/${c.id}/${kind}`})`.execute(as(scope));
  const complete = (c: Coll, kind: string, sha = SHA, size = 100, scope = [gz]) =>
    sql<Row>`select app.complete_collection_file(${c.id}::uuid, ${kind}, ${sha}, ${size}::int) as ok`.execute(as(scope));
  const row = (c: Coll, kind = 'signature') => a(`select * from collection_files where collection_id = $1 and kind = $2`, [c.id, kind]).then((r) => r[0]!);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    other = (await a(`select id from countries where code <> 'GZ' limit 1`))[0]!.id;
    program = (await a(`insert into programs (code, name_ar, name_en) values ('CF','y','Files') returning id`))[0]!.id;
    loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    user = (await a(`insert into users (email, name_en) values ('cf@example.org','cf') returning id`))[0]!.id;
  }, 120_000);
  afterAll(() => db?.stop());

  it('stores a declared file with no upload time, and refuses a bad hash, size, kind or content type', async () => {
    const c = await collection();
    await insertFile(c);
    expect(await row(c)).toMatchObject({ uploaded_at: null, sha256: SHA, size: 100, content_type: 'image/png' });
    const bad = await collection();
    await expect(insertFile(bad, 'signature', { sha256: 'ABC' })).rejects.toMatchObject({ code: '23514' });
    await expect(insertFile(bad, 'signature', { size: 2_097_153 })).rejects.toMatchObject({ code: '23514' });
    await expect(insertFile(bad, 'signature', { size: 0 })).rejects.toMatchObject({ code: '23514' });
    await expect(insertFile(bad, 'selfie')).rejects.toMatchObject({ code: '23514' });
    await expect(insertFile(bad, 'signature', { content_type: 'image/jpeg' })).rejects.toMatchObject({ code: '23514' });
    await expect(insertFile(c)).rejects.toMatchObject({ code: '23505' }); // one row per kind
  });

  it('takes a family photo and a document as JPEG only, one of each, under the same rules (0106)', async () => {
    const c = await collection();
    for (const kind of ['family_photo', 'document']) {
      for (const content_type of ['image/png', 'application/pdf']) await expect(insertFile(c, kind, { content_type })).rejects.toMatchObject({ code: '23514' });
      await expect(insertFile(c, kind, { size: 2_097_153 })).rejects.toMatchObject({ code: '23514' });
      await expect(insertFile(c, kind, {}, [other])).rejects.toThrow(/row-level security/);
      await insertFile(c, kind);
      await expect(insertFile(c, kind)).rejects.toMatchObject({ code: '23505' });
      await expect(complete(c, kind, OTHER)).rejects.toMatchObject({ code: 'BR409' });
      await complete(c, kind);
      expect((await row(c, kind)).uploaded_at).not.toBeNull();
    }
  });

  it('cannot be written outside the caller scope', async () => {
    const c = await collection();
    await expect(insertFile(c, 'signature', {}, [other])).rejects.toThrow(/row-level security/);
  });

  it('is marked uploaded only through complete_collection_file, once the hash and size match', async () => {
    const c = await collection();
    await insertFile(c);
    await expect(sql`update collection_files set uploaded_at = now()`.execute(as([gz]))).rejects.toThrow(/permission denied/);
    await expect(complete(c, 'signature', OTHER)).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^file_mismatch/) });
    await expect(complete(c, 'signature', SHA, 101)).rejects.toMatchObject({ code: 'BR409' });
    expect((await row(c)).uploaded_at).toBeNull();
    expect((await complete(c, 'signature')).rows[0]!.ok).toBe(true);
    const first = (await row(c)).uploaded_at as Date;
    expect(first).not.toBeNull();
    // sent again after success: still true, the time does not move
    expect((await complete(c, 'signature')).rows[0]!.ok).toBe(true);
    expect((await row(c)).uploaded_at).toEqual(first);
  });

  it('refuses a kind the collection did not declare, and a collection outside the caller scope', async () => {
    const c = await collection();
    await insertFile(c);
    await expect(complete(c, 'thumbprint')).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^file_not_expected/) });
    await expect(complete(c, 'signature', SHA, 100, [other])).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^file_not_expected/) });
  });

  it('is never removed, and its declared facts never change (not even by the owner)', async () => {
    const c = await collection();
    await insertFile(c);
    await expect(sql`delete from collection_files`.execute(as([gz]))).rejects.toThrow(/permission denied/);
    await expect(a(`delete from collection_files where collection_id = $1`, [c.id])).rejects.toThrow(/never deleted/);
    await expect(a(`update collection_files set sha256 = $2 where collection_id = $1`, [c.id, OTHER])).rejects.toThrow(/only changes by being uploaded/);
    await complete(c, 'signature');
    await expect(a(`update collection_files set uploaded_at = null where collection_id = $1`, [c.id])).rejects.toThrow(/only changes by being uploaded/);
  });

  it('keeps the list of files missing at close on the distribution', async () => {
    const c = await collection();
    await a(`update distributions set files_missing = $2::jsonb where id = $1`, [c.dist, JSON.stringify([{ collectionId: c.id, kind: 'signature' }])]);
    expect((await a(`select files_missing from distributions where id = $1`, [c.dist]))[0]!.files_missing).toEqual([{ collectionId: c.id, kind: 'signature' }]);
  });
});
