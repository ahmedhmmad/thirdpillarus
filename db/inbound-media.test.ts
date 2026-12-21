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

/** 0072: reply attachments (inbound_media), recorded by the worker, read by a country's staff; unknown numbers for System Admins only. */
describe('inbound media (0072)', () => {
  let db: TestDb;
  let gz: string;
  let known: string, unknown: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    known = (await a(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ('SMm1',$1,'whatsapp','+970599000072','pic') returning id::text`, [gz]))[0]!.id;
    unknown = (await a(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ('SMm2',null,'whatsapp','+970599000073','pic') returning id::text`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('the worker sees the rows of a SID, records an attachment once (a retry adds nothing) and cannot read the table', async () => {
    const w = db.asRole('app_worker');
    try {
      expect((await sql<{ inbound_id: string; done: boolean }>`select inbound_id::text, done from app.inbound_media_targets('SMm1', 0)`.execute(w)).rows).toEqual([{ inbound_id: known, done: false }]);
      await sql`select app.record_inbound_media(${known}::bigint, 0, ${`inbound/${known}/0`}, 'image/jpeg', 1234, null)`.execute(w);
      await sql`select app.record_inbound_media(${known}::bigint, 0, ${`inbound/${known}/0`}, 'image/jpeg', 1234, null)`.execute(w);
      await sql`select app.record_inbound_media(${known}::bigint, 1, null, 'video/mp4', null, 'type')`.execute(w);
      expect((await sql<{ done: boolean }>`select done from app.inbound_media_targets('SMm1', 0)`.execute(w)).rows).toEqual([{ done: true }]);
      await expect(sql`select * from inbound_media`.execute(w)).rejects.toThrow(/permission denied/);
    } finally {
      await w.destroy();
    }
    expect(await a(`select n, country_id, s3_key, refused from inbound_media where inbound_id = $1 order by n`, [known])).toEqual([
      { n: 0, country_id: gz, s3_key: `inbound/${known}/0`, refused: null },
      { n: 1, country_id: gz, s3_key: null, refused: 'type' },
    ]);
  });

  it('a kept attachment has a key and no refusal; a refused one the other way round', async () => {
    await expect(a(`insert into inbound_media (inbound_id, n, s3_key, content_type, refused) values ($1, 5, 'k', 'image/png', 'type')`, [known])).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into inbound_media (inbound_id, n, content_type) values ($1, 6, 'image/png')`, [known])).rejects.toMatchObject({ code: '23514' });
  });

  it('staff read their country only; an unknown number is for System Admins, through the definer function', async () => {
    await a(`select app.record_inbound_media($1::bigint, 0, $2, 'application/pdf', 10, null)`, [unknown, `inbound/${unknown}/0`]);
    const api = db.asRole('app_api', [gz], U);
    try {
      expect((await sql<{ n: number }>`select n from inbound_media order by inbound_id, n`.execute(api)).rows).toEqual([{ n: 0 }, { n: 1 }]);
      const id = (await a(`select id::text from inbound_media where inbound_id = $1`, [unknown]))[0]!.id;
      expect((await sql`select * from app.unknown_inbound_media(${id}::bigint)`.execute(api)).rows).toEqual([]);
      await a(`insert into users (id, email, name_en) values ($1, 'sa@example.org', 'SA') on conflict do nothing`, [U]);
      await a(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, 'system_admin')`, [U, gz]);
      expect((await sql`select * from app.unknown_inbound_media(${id}::bigint)`.execute(api)).rows).toEqual([{ s3_key: `inbound/${unknown}/0`, content_type: 'application/pdf', refused: null }]);
      await expect(sql`select app.record_inbound_media(1, 0, null, 'x', null, 'type')`.execute(api)).rejects.toThrow(/permission denied/);
    } finally {
      await api.destroy();
    }
  });
});
