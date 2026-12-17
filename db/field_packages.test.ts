import { createHash } from 'node:crypto';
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

/** 0045: offline packages, their stored chunks and the two definer functions. */
describe('field packages (0045)', () => {
  let db: TestDb;
  let gz: string, eg: string, dist: string, device: string, deviceOther: string;
  let worker: string, other: string, egWorker: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const as = (userId: string, countries = [gz]) => db.asRole('app_api', countries, userId);
  const user = async (name: string, c: string) => {
    const id = (await a(`insert into users (email, name_en) values ($1, $2) returning id`, [`${name}@example.org`, name]))[0]!.id as string;
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker')`, [id, c]);
    return id;
  };
  const makePackage = async (userId: string, deviceId = device, countries = [gz]) =>
    (await sql<Row>`insert into field_packages (distribution_id, country_id, device_id, chunk_count)
      values (${dist}::uuid, ${countries[0]!}::uuid, ${deviceId}::uuid, 1) returning id`.execute(as(userId, countries))).rows[0]!.id as string;

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    worker = await user('fpworker', gz);
    other = await user('fpother', gz);
    egWorker = await user('fpegworker', eg);
    const program = (await a(`insert into programs (code, name_ar, name_en) values ('FP','y','P') returning id`))[0]!.id;
    const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main','https://m.example/1') returning id`, [gz]))[0]!.id;
    dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'FP-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
    device = '00000000-0000-4000-8000-0000000000a1';
    deviceOther = '00000000-0000-4000-8000-0000000000a2';
    await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','m','14','1.0.0'), ($3,$4,'android','m','14','1.0.0')`,
      [device, worker, deviceOther, other]);
  });
  afterAll(() => db?.stop());

  it('stores a chunk with the sha256 of its body text, made by the database', async () => {
    const id = await makePackage(worker);
    await sql`insert into field_package_chunks (package_id, index, body) values (${id}::uuid, 0, ${JSON.stringify({ index: 0, recipients: [{ id: 'é' }] })}::jsonb)`.execute(as(worker));
    const row = (await a(`select sha256, body::text as text from field_package_chunks where package_id = $1`, [id]))[0]!;
    expect(row.sha256).toBe(createHash('sha256').update(row.text, 'utf8').digest('hex'));
    // a hash given by the caller is replaced: it cannot disagree with the body
    await sql`insert into field_package_chunks (package_id, index, sha256, body) values (${id}::uuid, 1, ${'0'.repeat(64)}, '{"index":1,"recipients":[]}'::jsonb)`.execute(as(worker));
    const two = (await a(`select sha256, body::text as text from field_package_chunks where package_id = $1 and index = 1`, [id]))[0]!;
    expect(two.sha256).toBe(createHash('sha256').update(two.text, 'utf8').digest('hex'));
    // one chunk per index
    await expect(sql`insert into field_package_chunks (package_id, index, body) values (${id}::uuid, 1, '{}'::jsonb)`.execute(as(worker))).rejects.toMatchObject({ code: '23505' });
  });

  it('lets app_api select and insert but never update or delete; only the definer completes', async () => {
    const id = await makePackage(worker);
    await expect(sql`update field_packages set completed_at = now() where id = ${id}::uuid`.execute(as(worker))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`delete from field_packages where id = ${id}::uuid`.execute(as(worker))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`update field_package_chunks set body = '{}'::jsonb`.execute(as(worker))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`delete from field_package_chunks`.execute(as(worker))).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a package for another user or another country, and one for a distribution outside the session countries', async () => {
    await expect(sql`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count)
      values (${dist}::uuid, ${gz}::uuid, ${device}::uuid, ${other}::uuid, 1)`.execute(as(worker))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`insert into field_packages (distribution_id, country_id, device_id, chunk_count)
      values (${dist}::uuid, ${gz}::uuid, ${device}::uuid, 1)`.execute(as(egWorker, [eg]))).rejects.toMatchObject({ code: '42501' });
  });

  it('shows packages to the staff of the country only', async () => {
    const id = await makePackage(worker);
    expect((await sql`select id from field_packages where id = ${id}::uuid`.execute(as(other))).rows).toHaveLength(1);
    expect((await sql`select id from field_packages where id = ${id}::uuid`.execute(as(egWorker, [eg]))).rows).toHaveLength(0);
  });

  it('completes a package once, for its own user only', async () => {
    const id = await makePackage(worker);
    const done = (u: string) => sql<{ ok: boolean }>`select app.complete_field_package(${id}::uuid) as ok`.execute(as(u)).then((r) => r.rows[0]!.ok);
    expect(await done(other)).toBe(false);
    expect((await a(`select completed_at from field_packages where id = $1`, [id]))[0]!.completed_at).toBeNull();
    expect(await done(worker)).toBe(true);
    expect(await done(worker)).toBe(false);
    expect((await a(`select completed_at from field_packages where id = $1`, [id]))[0]!.completed_at).not.toBeNull();
    // the completion is in the audit log
    expect((await a(`select count(*)::int as n from audit_log where table_name = 'field_packages' and row_id = $1::text`, [id]))[0]!.n).toBeGreaterThanOrEqual(2);
  });

  it('answers whether any package of a distribution is complete, for staff of its country only', async () => {
    const q = (u: string, countries = [gz]) => sql<{ ok: boolean }>`select app.distribution_has_offline_package(${dist}::uuid) as ok`.execute(as(u, countries)).then((r) => r.rows[0]!.ok);
    // an earlier test completed one
    expect(await q(other)).toBe(true);
    expect(await q(egWorker, [eg])).toBe(false);
  });

  it('lets only the owner of a package read its chunks, not other staff of the same country', async () => {
    const id = await makePackage(worker);
    await sql`insert into field_package_chunks (package_id, index, body) values (${id}::uuid, 0, '{"index":0,"recipients":[]}'::jsonb)`.execute(as(worker));
    expect((await sql`select 1 from field_package_chunks where package_id = ${id}::uuid`.execute(as(worker))).rows).toHaveLength(1);
    expect((await sql`select 1 from field_package_chunks where package_id = ${id}::uuid`.execute(as(other))).rows).toHaveLength(0);
    expect((await sql`select 1 from field_package_chunks`.execute(as(other))).rows.length).toBe(0);
    // nor can they add a chunk to it
    await expect(sql`insert into field_package_chunks (package_id, index, body) values (${id}::uuid, 1, '{}'::jsonb)`.execute(as(other))).rejects.toMatchObject({ code: '42501' });
  });

  it('does not copy chunk bodies into the audit log', async () => {
    expect((await a(`select count(*)::int as n from audit_log where table_name = 'field_package_chunks'`))[0]!.n).toBe(0);
  });

  it('purges chunks after 24 hours and manifests after 30 days, only for the worker', async () => {
    const mk = async (ageHours: number) => {
      const id = await makePackage(worker);
      await sql`insert into field_package_chunks (package_id, index, body) values (${id}::uuid, 0, '{"index":0,"recipients":[]}'::jsonb)`.execute(as(worker));
      await a(`update field_packages set generated_at = now() - make_interval(hours => $2) where id = $1`, [id, ageHours]);
      return id;
    };
    const fresh = await mk(2);
    const day = await mk(30);
    const old = await mk(24 * 31);
    const wdb = db.asRole('app_worker');
    const r = (await sql<{ chunks_deleted: number; packages_deleted: number }>`select * from app.field_package_purge()`.execute(wdb)).rows[0]!;
    expect(r.chunks_deleted).toBeGreaterThanOrEqual(2);
    expect(r.packages_deleted).toBeGreaterThanOrEqual(1);
    const chunks = async (id: string) => (await a(`select count(*)::int as n from field_package_chunks where package_id = $1`, [id]))[0]!.n as number;
    const pkgs = async (id: string) => (await a(`select count(*)::int as n from field_packages where id = $1`, [id]))[0]!.n as number;
    expect([await chunks(fresh), await pkgs(fresh)]).toEqual([1, 1]);
    expect([await chunks(day), await pkgs(day)]).toEqual([0, 1]);
    expect([await chunks(old), await pkgs(old)]).toEqual([0, 0]);
    await expect(sql`select * from app.field_package_purge()`.execute(as(worker))).rejects.toMatchObject({ code: '42501' });
  });
});
