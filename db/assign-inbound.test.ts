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

/** 0078: app.assign_inbound links unlinked replies (and their media) to a household, opens the reply item; null-country rows for System Admins only. */
describe('assign inbound (0078)', () => {
  let db: TestDb;
  let gz: string, eg: string, hh: string, head: string;
  const CM = '00000000-0000-0000-0000-0000000000c1';
  const SA = '00000000-0000-0000-0000-0000000000a1';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let sidN = 0;
  const inbound = async (country: string | null, e164: string) =>
    (await a(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ($1,$2,'whatsapp',$3,'hi') returning id::text`, [`SMa${++sidN}`, country, e164]))[0]!.id as string;
  const assign = (as: string, countries: string[], ids: string[]) => {
    const api = db.asRole('app_api', countries, as);
    return sql<{ n: number }>`select app.assign_inbound(${ids}::bigint[], ${gz}::uuid, ${hh}::uuid, ${head}::uuid) as n`.execute(api)
      .then((r) => r.rows[0]!.n)
      .finally(() => api.destroy());
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    head = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Sara') returning id`, [gz, hh]))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1,'cm@example.org','CM'), ($2,'sa@example.org','SA')`, [CM, SA]);
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'country_manager'), ($3,$2,'system_admin')`, [CM, gz, SA]);
  });
  afterAll(() => db?.stop());

  it('a staff session of the country links its unlinked rows and opens one reply item; a linked row is left alone', async () => {
    const r1 = await inbound(gz, '+970599000781');
    expect(await assign(CM, [gz], [r1])).toBe(1);
    expect(await a(`select household_id, person_id from inbound_messages where id = $1`, [r1])).toEqual([{ household_id: hh, person_id: head }]);
    expect(await a(`select count(*)::int as n from review_items where household_id = $1 and kind = 'reply' and status = 'open'`, [hh])).toEqual([{ n: 1 }]);
    expect(await assign(CM, [gz], [r1])).toBe(0);
  });

  it('a second assign of a linked reply, even to another household, changes nothing', async () => {
    const r = await inbound(gz, '+970599000790');
    expect(await assign(CM, [gz], [r])).toBe(1);
    const hh2 = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const p2 = (await a(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Lina') returning id`, [gz, hh2]))[0]!.id;
    const api = db.asRole('app_api', [gz], CM);
    const n = await sql<{ n: number }>`select app.assign_inbound(${[r]}::bigint[], ${gz}::uuid, ${hh2}::uuid, ${p2}::uuid) as n`.execute(api).then((x) => x.rows[0]!.n).finally(() => api.destroy());
    expect(n).toBe(0);
    expect(await a(`select household_id from inbound_messages where id = $1`, [r])).toEqual([{ household_id: hh }]);
  });

  it('another country\'s session links nothing', async () => {
    const r = await inbound(gz, '+970599000782');
    expect(await assign(CM, [eg], [r])).toBe(0);
  });

  it('a null-country row and its media: only a System Admin, and both get the country', async () => {
    const r = await inbound(null, '+970599000783');
    await a(`insert into inbound_media (inbound_id, n, country_id, s3_key, content_type) values ($1, 0, null, $2, 'image/jpeg')`, [r, `inbound/${r}/0`]);
    expect(await assign(CM, [gz], [r])).toBe(0);
    expect(await assign(SA, [gz], [r])).toBe(1);
    expect(await a(`select country_id, household_id from inbound_messages where id = $1`, [r])).toEqual([{ country_id: gz, household_id: hh }]);
    expect(await a(`select country_id from inbound_media where inbound_id = $1`, [r])).toEqual([{ country_id: gz }]);
  });

  it('only app_api may call it', async () => {
    const w = db.asRole('app_worker', [gz], SA);
    try {
      await expect(sql`select app.assign_inbound('{1}'::bigint[], ${gz}::uuid, ${hh}::uuid, ${head}::uuid)`.execute(w)).rejects.toThrow(/permission denied/);
    } finally {
      await w.destroy();
    }
  });
});
