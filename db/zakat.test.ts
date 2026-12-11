import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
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

describe('zakat schema', () => {
  let db: TestDb;
  let gz: string, wb: string;
  let person: string;
  let assessment: string;
  let determination: string;
  let settings: string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<Row>(db.url, `select id, code from countries where code in ('GZ','WB')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;
    const [hh] = await admin<Row>(db.url, `insert into households (country_id, status, intake_source, preferred_language) values ($1,'draft','staff','ar') returning id`, [gz]);
    [person] = (await admin<Row>(db.url, `insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','P') returning id`, [gz, hh!.id])).map((r) => r.id);
    [settings] = (
      await admin<Row>(
        db.url,
        `insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
         values (null, 87.48, 612.36, 'gold', 'global', false, 12, 'follow_guardian', 'r', 'ref') returning id`,
      )
    ).map((r) => r.id);
    [assessment] = (
      await admin<Row>(
        db.url,
        `insert into zakat_assessments (country_id, person_id, answers, settings_version_id, outcome, reasons, change_reason_kind)
         values ($1,$2,'{"wealth":{"cash":"5"}}'::jsonb,$3,'eligible','{below_nisab}','intake') returning id`,
        [gz, person, settings],
      )
    ).map((r) => r.id);
    [determination] = (
      await admin<Row>(db.url, `insert into zakat_eligibility_determinations (country_id, person_id, status, assessment_id) values ($1,$2,'eligible',$3) returning id`, [gz, person, assessment])
    ).map((r) => r.id);
  });
  afterAll(async () => {
    await db.stop();
  });

  it('an assessment can never be updated or deleted, even by the superuser (42501)', async () => {
    await expect(admin(db.url, `update zakat_assessments set outcome = 'needs_review' where id = $1`, [assessment])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from zakat_assessments where id = $1`, [assessment])).rejects.toMatchObject({ code: '42501' });
    await expect(sql`update zakat_assessments set outcome = 'needs_review'`.execute(db.asRole('app_api', [gz]))).rejects.toMatchObject({ code: '42501' });
  });

  it('a settings version can never be updated or deleted', async () => {
    await expect(admin(db.url, `update zakat_settings_versions set reason = 'x' where id = $1`, [settings])).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from zakat_settings_versions where id = $1`, [settings])).rejects.toMatchObject({ code: '42501' });
  });

  it('a determination status cannot change, but valid_to can be set', async () => {
    await expect(admin(db.url, `update zakat_eligibility_determinations set status = 'needs_review' where id = $1`, [determination])).rejects.toMatchObject({ code: '42501' });
    await expect(sql`update zakat_eligibility_determinations set status = 'needs_review'`.execute(db.asRole('app_api', [gz]))).rejects.toMatchObject({ code: '42501' });
    await expect(admin(db.url, `delete from zakat_eligibility_determinations where id = $1`, [determination])).rejects.toMatchObject({ code: '42501' });
    await sql`update zakat_eligibility_determinations set valid_to = now() + interval '1 day' where id = ${determination}::uuid`.execute(db.asRole('app_api', [gz]));
    const r = await admin<Row>(db.url, `select valid_to from zakat_eligibility_determinations where id = $1`, [determination]);
    expect(r[0]!.valid_to).not.toBeNull();
  });

  it('only one open (valid_to null) determination per person', async () => {
    await admin(db.url, `update zakat_eligibility_determinations set valid_to = null where id = $1`, [determination]);
    await expect(
      admin(db.url, `insert into zakat_eligibility_determinations (country_id, person_id, status, assessment_id) values ($1,$2,'eligible',$3)`, [gz, person, assessment]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('RLS: assessments and determinations follow the session countries; global settings are readable everywhere', async () => {
    const gzRows = await sql<Row>`select id from zakat_assessments`.execute(db.asRole('app_api', [gz]));
    expect(gzRows.rows).toHaveLength(1);
    const wbRows = await sql<Row>`select id from zakat_assessments`.execute(db.asRole('app_api', [wb]));
    expect(wbRows.rows).toHaveLength(0);
    const wbDet = await sql<Row>`select id from zakat_eligibility_determinations`.execute(db.asRole('app_api', [wb]));
    expect(wbDet.rows).toHaveLength(0);
    const s = await sql<Row>`select id from zakat_settings_versions`.execute(db.asRole('app_api', [wb]));
    expect(s.rows).toHaveLength(1);
    // a country row of another country stays hidden; writing one for a foreign country is refused
    await expect(
      sql`insert into zakat_settings_versions (country_id, gold_nisab_grams, silver_nisab_grams, threshold_metal, price_source, banu_hashim_may_receive, reassess_months, child_rule, reason, reference)
          values (${gz}::uuid, 1, 1, 'gold', 'global', false, null, 'follow_guardian', 'r', 'r')`.execute(db.asRole('app_api', [wb])),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('the audit log never carries the answers', async () => {
    const r = await admin<Row>(db.url, `select count(*)::int as n from audit_log where table_name = 'zakat_assessments' and (before::text like '%"cash"%' or after::text like '%"cash"%')`);
    expect(r[0]!.n).toBe(0);
  });
});
