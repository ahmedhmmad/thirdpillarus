import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { INTAKE_FILE_CONTENT_TYPES, INTAKE_FILE_KINDS, INTAKE_FLAGS, MAX_INTAKE_FILE_BYTES, type IntakeFileKind } from '@bms/shared';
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
const TABLES = ['field_intake_kits', 'intake_files'] as const;

/** 0113: what a phone was given, what a registration declared, and how a file becomes uploaded. */
describe('phone intake (0113)', () => {
  let db: TestDb;
  let gz: string, eg: string, docType: string;
  let me: string, colleague: string, phone: string, second: string, theirs: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  // one connection per scope and person: every asRole opens its own
  const open = new Map<string, ReturnType<TestDb['asRole']>>();
  const as = (scope: string[], user = me) => {
    const key = `${scope.join()}/${user}`;
    if (!open.has(key)) open.set(key, db.asRole('app_api', scope, user));
    return open.get(key)!;
  };

  const device = async (user: string) => {
    const id = randomUUID();
    await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','P','14','1.0.0')`, [id, user]);
    return id;
  };
  const issue = async (country: string, dev: string, scope = [country], user = me) =>
    (await sql<{ at: Date | null }>`select app.issue_intake_kit(${country}::uuid, ${dev}::uuid) as at`.execute(as(scope, user))).rows[0]!.at;
  const kitOf = async (country: string, dev: string, scope: string[] = [], user = me) =>
    (await sql<{ first_issued_at: Date; issued_at: Date }>`select * from app.field_intake_country(${country}::uuid, ${dev}::uuid)`.execute(as(scope, user))).rows;

  /** A registration received from `dev`, with one person. */
  async function registration(country = gz, user = me, dev = phone) {
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'pending_review','staff','ar') returning id`, [country]))[0]!.id as string;
    const person = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [country, hh]))[0]!.id as string;
    const id = randomUUID();
    await a(`insert into intake_submissions (id, country_id, status, submitted_at, created_by, device_id, signed_at) values ($1,$2,'submitted',now(),$3,$4,now())`, [id, country, user, dev]);
    return { id, person, country };
  }
  type Reg = Awaited<ReturnType<typeof registration>>;
  async function insertFile(r: Reg, over: { kind?: string; type?: string | null; sha256?: string; size?: number; contentType?: string; uploaded?: boolean } = {}, scope = [r.country]) {
    const id = randomUUID();
    const kind = over.kind ?? 'consent_signature';
    const type = over.type === undefined ? (kind === 'document' ? docType : null) : over.type;
    await sql`insert into intake_files (id, country_id, submission_id, person_id, kind, document_type_id, sha256, size, content_type, s3_key, uploaded_at)
      values (${id}::uuid, ${r.country}::uuid, ${r.id}::uuid, ${r.person}::uuid, ${kind}, ${type}::uuid, ${over.sha256 ?? SHA}, ${over.size ?? 100}::int,
              ${over.contentType ?? INTAKE_FILE_CONTENT_TYPES[kind as IntakeFileKind] ?? 'x'}, ${`intake/${r.country}/${r.id}/${id}`}, ${over.uploaded ? new Date() : null}::timestamptz)`.execute(as(scope));
    return id;
  }
  const complete = (file: string, sha = SHA, size = 100, scope = [gz], user = me) =>
    sql<{ ok: boolean }>`select app.complete_intake_file(${file}::uuid, ${sha}, ${size}::int) as ok`.execute(as(scope, user));
  const fileCountry = async (file: string, dev: string, user = me) =>
    (await sql<{ c: string | null }>`select app.field_intake_file_country(${file}::uuid, ${dev}::uuid) as c`.execute(as([], user))).rows[0]!.c;
  const uploadedAt = async (file: string) => (await a(`select uploaded_at from intake_files where id = $1`, [file]))[0]!.uploaded_at as Date | null;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    docType = (await a(`select id from document_types where name_en = 'Birth Certificate'`))[0]!.id;
    me = (await a(`insert into users (email, name_en) values ('fi1@example.org','one') returning id`))[0]!.id;
    colleague = (await a(`insert into users (email, name_en) values ('fi2@example.org','two') returning id`))[0]!.id;
    [phone, second, theirs] = [await device(me), await device(me), await device(colleague)];
  }, 120_000);
  afterAll(() => db?.stop());

  it('row-level security is enabled and forced on both tables', async () => {
    const r = await a(`select relname, relrowsecurity, relforcerowsecurity from pg_class where relname = any($1) order by relname`, [TABLES]);
    expect(r).toEqual(TABLES.map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));
  });

  it('app_api reads and declares, nobody else has a grant', async () => {
    const granted = await a(`select t, r, p from unnest($1::text[]) t, unnest(array['app_api','app_public','app_worker','app_hooks']) r,
      unnest(array['select','insert','update','delete','truncate']) p where has_table_privilege(r, t, p) order by t, p`, [TABLES]);
    expect(granted).toEqual([
      { t: 'field_intake_kits', r: 'app_api', p: 'select' }, { t: 'intake_files', r: 'app_api', p: 'insert' }, { t: 'intake_files', r: 'app_api', p: 'select' },
    ]);
    const functions = ['app.issue_intake_kit(uuid,uuid)', 'app.field_intake_country(uuid,uuid)', 'app.field_intake_file_country(uuid,uuid)', 'app.complete_intake_file(uuid,text,integer)'];
    const may = await a(`select f, r from unnest($1::text[]) f, unnest(array['app_api','app_public','app_worker','app_hooks']) r where has_function_privilege(r, f, 'execute')`, [functions]);
    expect(may).toEqual(functions.map((f) => ({ f, r: 'app_api' })));
  });

  it('the rows of another country are invisible, and nothing is written there', async () => {
    const [here, there] = [await registration(gz), await registration(eg)];
    await insertFile(here);
    await insertFile(there);
    await issue(gz, phone);
    await issue(eg, phone);
    for (const t of TABLES) {
      const seen = await sql<{ country_id: string }>`select distinct country_id from ${sql.table(t)}`.execute(as([gz]));
      expect(seen.rows).toEqual([{ country_id: gz }]);
    }
    await expect(insertFile(there, {}, [gz])).rejects.toThrow(/row-level security/);
  });

  describe('kits', () => {
    it('a second one moves issued_at and keeps first_issued_at', async () => {
      const dev = await device(me);
      const first = await issue(gz, dev);
      expect(await kitOf(gz, dev)).toEqual([{ first_issued_at: first, issued_at: first }]);
      const again = await issue(gz, dev);
      expect(again!.getTime()).toBeGreaterThan(first!.getTime());
      expect(await kitOf(gz, dev)).toEqual([{ first_issued_at: first, issued_at: again }]);
      expect(await a(`select user_id from field_intake_kits where device_id = $1`, [dev])).toEqual([{ user_id: me }]);
    });

    it('answers nothing for another person, another phone or another country', async () => {
      await issue(gz, phone);
      expect(await kitOf(gz, phone)).toHaveLength(1);
      expect(await kitOf(gz, phone, [gz], colleague)).toEqual([]);
      const unused = await device(me);
      expect(await kitOf(gz, unused, [gz])).toEqual([]);
      expect(await kitOf(eg, unused, [eg])).toEqual([]);
    });

    it('is refused for the phone of someone else, a country out of reach, or without a sign-in', async () => {
      await expect(issue(gz, theirs)).rejects.toMatchObject({ code: '42501' });
      await expect(issue(gz, phone, [eg])).rejects.toMatchObject({ code: '42501' });
      await expect(issue(gz, phone, [gz], '')).rejects.toMatchObject({ code: '42501' });
      expect(await a(`select 1 from field_intake_kits where device_id = $1`, [theirs])).toEqual([]);
    });

    it('a locked country gives none and records none', async () => {
      const dev = await device(me);
      await a(`update countries set locked_at = now() where id = $1`, [gz]);
      try {
        expect(await issue(gz, dev)).toBeNull();
        expect(await issue(gz, dev, [])).toBeNull();
      } finally {
        await a(`update countries set locked_at = null where id = $1`, [gz]);
      }
      expect(await kitOf(gz, dev)).toEqual([]);
    });
  });

  describe('submissions', () => {
    it('one from the web has no phone, no signing time and no flags', async () => {
      const r = await sql<Row>`insert into intake_submissions (country_id) values (${gz}::uuid) returning device_id, signed_at, flags`.execute(as([gz]));
      expect(r.rows).toEqual([{ device_id: null, signed_at: null, flags: [] }]);
    });

    it('takes every flag of the contract and refuses an unknown one', async () => {
      const add = (flags: string[]) => sql`insert into intake_submissions (country_id, flags) values (${gz}::uuid, ${flags}::text[])`.execute(as([gz]));
      await add([...INTAKE_FLAGS]);
      await expect(add(['bogus'])).rejects.toMatchObject({ code: '23514' });
    });
  });

  describe('files', () => {
    it('takes every kind of the contract with its content type, and refuses the rest', async () => {
      const r = await registration();
      for (const kind of INTAKE_FILE_KINDS) await insertFile(r, { kind, size: MAX_INTAKE_FILE_BYTES });
      for (const bad of [
        { kind: 'selfie' }, { kind: 'document', type: null }, { kind: 'consent_signature', type: docType }, { sha256: 'ABC' }, { size: 0 }, { size: MAX_INTAKE_FILE_BYTES + 1 },
        { contentType: 'image/jpeg' }, { kind: 'document', contentType: 'application/pdf' },
      ]) await expect(insertFile(r, bad), JSON.stringify(bad)).rejects.toMatchObject({ code: '23514' });
    });

    it('starts as not uploaded, and app_api cannot change or remove it', async () => {
      const r = await registration();
      await expect(insertFile(r, { uploaded: true })).rejects.toMatchObject({ code: '42501' });
      await insertFile(r);
      await expect(sql`update intake_files set uploaded_at = now()`.execute(as([gz]))).rejects.toThrow(/permission denied/);
      await expect(sql`delete from intake_files`.execute(as([gz]))).rejects.toThrow(/permission denied/);
    });

    it('is uploaded once the hash and size match; completing twice answers true and moves nothing', async () => {
      const f = await insertFile(await registration());
      await expect(complete(f, OTHER)).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^file_mismatch/) });
      await expect(complete(f, SHA, 101)).rejects.toMatchObject({ code: 'BR409', message: expect.stringMatching(/^file_mismatch/) });
      expect(await uploadedAt(f)).toBeNull();
      expect((await complete(f)).rows).toEqual([{ ok: true }]);
      const at = await uploadedAt(f);
      expect(at).not.toBeNull();
      expect((await complete(f)).rows).toEqual([{ ok: true }]);
      expect(await uploadedAt(f)).toEqual(at);
    });

    it('is not expected when it is unknown, out of reach, or of a registration somebody else sent', async () => {
      const f = await insertFile(await registration());
      const none = { code: 'BR409', message: expect.stringMatching(/^file_not_expected/) };
      await expect(complete(randomUUID())).rejects.toMatchObject(none);
      await expect(complete(f, SHA, 100, [eg])).rejects.toMatchObject(none);
      await expect(complete(f, SHA, 100, [gz], colleague)).rejects.toMatchObject(none);
      expect(await uploadedAt(f)).toBeNull();
    });

    it('names its country only to the person and the phone that sent the registration', async () => {
      const f = await insertFile(await registration());
      expect(await fileCountry(f, phone)).toBe(gz);
      expect(await fileCountry(f, second)).toBeNull();
      expect(await fileCountry(f, phone, colleague)).toBeNull();
      expect(await fileCountry(randomUUID(), phone)).toBeNull();
    });

    it('is never removed and its declared facts never change, not even by the owner', async () => {
      const f = await insertFile(await registration());
      await expect(a(`delete from intake_files where id = $1`, [f])).rejects.toThrow(/never deleted/);
      await expect(a(`truncate intake_files`)).rejects.toMatchObject({ code: '42501' });
      await expect(a(`update intake_files set sha256 = $2 where id = $1`, [f, OTHER])).rejects.toThrow(/only changes by being uploaded/);
      await complete(f);
      for (const at of ['null', `now() + interval '1 day'`]) await expect(a(`update intake_files set uploaded_at = ${at} where id = $1`, [f])).rejects.toThrow(/only changes by being uploaded/);
    });
  });

  it('both tables are written to the audit log, without the hash, the address or the document type', async () => {
    const dev = await device(me);
    await issue(gz, dev);
    await issue(gz, dev);
    const kit = (await a(`select id from field_intake_kits where device_id = $1`, [dev]))[0]!.id;
    const f = await insertFile(await registration(), { kind: 'document' });
    await complete(f);
    const log = (table: string, id: string) => a(`select action, after, before, changed_fields, user_id from audit_log where table_name = $1 and row_id = $2 order by id`, [table, id]);
    expect((await log('field_intake_kits', kit)).map((r) => [r.action, r.user_id])).toEqual([['INSERT', me], ['UPDATE', me]]);
    const rows = await log('intake_files', f);
    expect(rows.map((r) => [r.action, r.user_id])).toEqual([['INSERT', me], ['UPDATE', me]]);
    expect(rows[1]!.changed_fields).toEqual(['uploaded_at']);
    expect(rows[0]!.after).toMatchObject({ kind: 'document', size: 100 });
    for (const r of rows) for (const side of [r.before, r.after]) for (const c of ['sha256', 's3_key', 'document_type_id']) expect(side ?? {}).not.toHaveProperty(c);
  });
});
