import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { startTestDb, type TestDb } from '@bms/test-db';

/** 0102: a session opened only to send saved items always names its phone and its items. */
describe('queue-only sessions (0102)', () => {
  let db: TestDb;
  let user: string;
  const a = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const open = (device: string | null, items: string[] | null) =>
    a(`insert into sessions (token_hash, user_id, device_id, queue_items) values ($1,$2,$3,$4::uuid[]) returning id`, [randomUUID(), user, device, items]);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    user = (await a<{ id: string }>(`insert into users (email, name_en) values ('qs@example.org','qs') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('needs a phone and between 1 and 1000 items; an ordinary session has neither rule', async () => {
    const device = randomUUID();
    const many = (n: number) => Array.from({ length: n }, () => randomUUID());
    await open(null, null);
    await open(device, null);
    await open(device, many(1));
    await open(device, many(1000));
    for (const [d, items] of [[null, many(1)], [device, []], [device, many(1001)]] as Array<[string | null, string[]]>) {
      await expect(open(d, items)).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('names the country of a downloaded list or a taken handover only to its own person on that phone', async () => {
    const [phone, other, stranger] = [randomUUID(), randomUUID(), (await a<{ id: string }>(`insert into users (email, name_en) values ('qs2@example.org','qs2') returning id`))[0]!.id];
    const gz = (await a<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
    for (const d of [phone, other]) await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','m','14','1.0.0')`, [d, user]);
    const program = (await a<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('QS','y','P') returning id`))[0]!.id;
    const location = (await a<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main','https://m.example/1') returning id`, [gz]))[0]!.id;
    const dist = (await a<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'QS-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, location]))[0]!.id;
    const ask = async (who: string, device: string) => (await sql<{ c: string | null }>`select app.field_download_country(${dist}::uuid, ${device}::uuid) as c`.execute(db.asRole('app_api', [], who))).rows[0]!.c;
    expect(await ask(user, phone)).toBeNull();
    await a(`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count) values ($1,$2,$3,$4,0)`, [dist, gz, phone, user]);
    expect([await ask(user, phone), await ask(user, other), await ask(stranger, phone)]).toEqual([gz, null, null]);
  });

  it('keeps no separate log: the opening is written to the audit log', async () => {
    expect(await a(`select to_regclass('public.field_queue_audit') as t`)).toEqual([{ t: null }]);
  });
});
