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

/** 0039: digital_ids (Phase 3b, Task 5). */
describe('digital ids schema (0039)', () => {
  let db: TestDb;
  let gz: string, wb: string, dist: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const api = (countries: string[]) => db.asRole('app_api', countries, U);
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;
  const household = async (country = gz) =>
    (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [country]))[0]!.id as string;
  const card = (c: string, hh: string, kind: string, d: string | null = null) =>
    a(`insert into digital_ids (country_id, household_id, kind, distribution_id, token_hash, issued_by)
       values ($1,$2,$3,$4, sha256(($5)::text::bytea), $6) returning *`, [c, hh, kind, d, `t${n++}`, U]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U') on conflict do nothing`, [U]);
    const program = (await a(`insert into programs (code, name_ar, name_en) values ('ORPH','y','Orphans') returning id`))[0]!.id;
    const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','S1','https://maps.google.com/?q=1') returning id`, [gz]))[0]!.id;
    dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'T-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('a distribution token needs a distribution, a family token must not have one', async () => {
    const hh = await household();
    await expect(card(gz, hh, 'distribution')).rejects.toMatchObject({ code: '23514' });
    await expect(card(gz, hh, 'family', dist)).rejects.toMatchObject({ code: '23514' });
    await card(gz, hh, 'family');
    await card(gz, hh, 'distribution', dist);
  });

  it('allows one unrevoked row per household, kind and distribution, but not two', async () => {
    const hh = await household();
    await card(gz, hh, 'family');
    await expect(card(gz, hh, 'family')).rejects.toMatchObject({ code: '23505' });
    await card(gz, hh, 'distribution', dist);
    await expect(card(gz, hh, 'distribution', dist)).rejects.toMatchObject({ code: '23505' });
    await a(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where household_id = $1 and kind = 'family'`, [hh, U]);
    await card(gz, hh, 'family');
  });

  it('the token hash is unique, 32 bytes, and no column of the table can hold a plaintext token', async () => {
    const hh = await household();
    await a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', '\\x${'ab'.repeat(32)}', $3)`, [gz, hh, U]);
    await expect(a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', '\\x${'ab'.repeat(32)}', $3)`, [gz, await household(), U])).rejects.toMatchObject({ code: '23505' });
    await expect(a(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', '\\x00', $3)`, [gz, await household(), U])).rejects.toMatchObject({ code: '23514' });
    const cols = await a(`select column_name, data_type from information_schema.columns where table_name = 'digital_ids' and data_type in ('text', 'character varying')`);
    expect(cols.map((c) => c.column_name).sort()).toEqual(['holder_role', 'kind', 'revoke_reason']); // holder_role: head | spouse | representative
  });

  it('revocation needs who and why together, and a revoked row cannot change again', async () => {
    const hh = await household();
    const [r] = await card(gz, hh, 'family');
    await expect(a(`update digital_ids set revoked_at = now() where id = $1`, [r!.id])).rejects.toMatchObject({ code: '23514' });
    await a(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [r!.id, U]);
    await expect(a(`update digital_ids set revoke_reason = 'other' where id = $1`, [r!.id])).rejects.toMatchObject({ code: '23514' });
  });

  it('app_api can select, insert and update only the revocation columns; no delete; RLS scopes by country; audit is attached', async () => {
    const hh = await household();
    const other = await household(wb);
    const [r] = await card(gz, hh, 'family');
    await card(wb, other, 'family');
    const rows = (await sql<Row>`select id from digital_ids`.execute(api([gz]))).rows;
    expect(rows.map((x) => x.id)).toContain(r!.id);
    expect(rows).toHaveLength((await a(`select id from digital_ids where country_id = $1`, [gz])).length);
    await expect(sql`update digital_ids set kind = 'distribution' where id = ${r!.id}::uuid`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`update digital_ids set token_hash = decode(${'cd'.repeat(32)}, 'hex') where id = ${r!.id}::uuid`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await expect(sql`delete from digital_ids where id = ${r!.id}::uuid`.execute(api([gz]))).rejects.toThrow(/permission denied/);
    await sql`update digital_ids set revoked_at = now(), revoked_by = ${U}::uuid, revoke_reason = 'lost' where id = ${r!.id}::uuid`.execute(api([gz]));
    const audit = await a(`select after ? 'token_hash' as leaked from audit_log where table_name = 'digital_ids' and row_id = $1`, [r!.id]);
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((x) => x.leaked === false)).toBe(true);
  });
});
