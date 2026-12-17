import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runFieldPackagePurge } from './field-package-purge';

describe('field package purge', () => {
  let tdb: TestDb;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  beforeAll(async () => { tdb = await startTestDb(); await tdb.migrate(); });
  afterAll(() => tdb?.stop());

  it('deletes the chunks of a package older than 24 hours and logs counts only', async () => {
    const gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
    const u = (await admin(`insert into users (email, name_en) values ('purge@example.org','P') returning id`))[0].id;
    const prog = (await admin(`insert into programs (code, name_ar, name_en) values ('PG','y','P') returning id`))[0].id;
    const loc = (await admin(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main','https://m.example/1') returning id`, [gz]))[0].id;
    const dist = (await admin(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'PG-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, prog, loc]))[0].id;
    const dev = '00000000-0000-4000-8000-0000000000b1';
    await admin(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','m','14','1.0.0')`, [dev, u]);
    const pkg = (await admin(`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count, generated_at)
      values ($1,$2,$3,$4,1, now() - interval '25 hours') returning id`, [dist, gz, dev, u]))[0].id;
    await admin(`insert into field_package_chunks (package_id, index, body) values ($1, 0, '{"index":0,"recipients":[]}'::jsonb)`, [pkg]);
    const logs: Record<string, unknown>[] = [];
    const r = await runFieldPackagePurge(tdb.asRole('app_worker'), (l) => void logs.push(l));
    expect(r).toEqual({ chunks: 1, packages: 0 });
    expect(logs).toEqual([{ event: 'field.package_purge', chunks: 1, packages: 0 }]);
    expect((await admin(`select count(*)::int as n from field_package_chunks`))[0].n).toBe(0);
  });
});
