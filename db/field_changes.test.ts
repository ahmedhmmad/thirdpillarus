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

/** 0048: a phone's last pull, when a recipient was removed, and the package audit trigger that skips pulls. */
describe('field changes (0048)', () => {
  let db: TestDb;
  let gz: string, dist: string, station: string, me: string, other: string, device: string, otherDevice: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const as = (userId: string) => db.asRole('app_api', [gz], userId);
  const pull = (userId: string, d = device) => sql`select app.record_field_pull(${dist}::uuid, ${d}::uuid)`.execute(as(userId));
  const lastPulled = async (id: string) => (await a(`select last_pulled_at from field_packages where id = $1`, [id]))[0]!.last_pulled_at as Date | null;
  const pkg = async (userId: string, deviceId: string, generatedAt = 'now()') =>
    (await a(`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count, generated_at) values ($1,$2,$3,$4,0,${generatedAt}) returning id`, [dist, gz, deviceId, userId]))[0]!.id as string;
  const recipient = async () => {
    const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    return (await a(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3) returning id`, [gz, dist, hh]))[0]!.id as string;
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    const user = async (name: string) => {
      const id = (await a(`insert into users (email, name_en) values ($1,$2) returning id`, [`${name}@example.org`, name]))[0]!.id as string;
      await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker')`, [id, gz]);
      return id;
    };
    me = await user('fcme');
    other = await user('fcother');
    const program = (await a(`insert into programs (code, name_ar, name_en) values ('FC','y','P') returning id`))[0]!.id;
    const loc = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main','https://m.example/1') returning id`, [gz]))[0]!.id;
    dist = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,'FC-1',$2,'W','2031-01-10',$3,'zakat_and_sadaqah','USD') returning id`, [gz, program, loc]))[0]!.id;
    station = (await a(`select id from distribution_stations where distribution_id = $1 limit 1`, [dist]))[0]!.id;
    device = '00000000-0000-4000-8000-0000000000d1';
    otherDevice = '00000000-0000-4000-8000-0000000000d2';
    await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values ($1,$2,'android','m','14','1.0.0'), ($3,$4,'android','m','14','1.0.0')`, [device, me, otherDevice, other]);
  });
  afterAll(() => db?.stop());

  describe('last_pulled_at and record_field_pull', () => {
    it('is empty on a new package and set on the latest package of the caller\'s own phone only', async () => {
      const older = await pkg(me, device, `now() - interval '2 hours'`);
      const latest = await pkg(me, device);
      const theirs = await pkg(other, otherDevice);
      expect(await lastPulled(latest)).toBeNull();
      await pull(me);
      expect(await lastPulled(latest)).not.toBeNull();
      expect(await lastPulled(older)).toBeNull(); // only the latest one
      expect(await lastPulled(theirs)).toBeNull(); // never someone else's
    });

    it('does nothing for a phone that is not the caller\'s, and refuses a caller without a session', async () => {
      const p = await pkg(other, otherDevice);
      await pull(me, otherDevice); // me names the other user's phone: their package is not touched
      expect(await lastPulled(p)).toBeNull();
      await expect(sql`select app.record_field_pull(${dist}::uuid, ${device}::uuid)`.execute(db.asRole('app_api', [gz]))).rejects.toMatchObject({ code: '42501' });
    });

    it('cannot be set directly by app_api', async () => {
      const p = await pkg(me, device);
      await expect(sql`update field_packages set last_pulled_at = now() where id = ${p}::uuid`.execute(as(me))).rejects.toMatchObject({ code: '42501' });
    });
  });

  describe('field_packages audit triggers', () => {
    it('audits the creation and the completion of a package, and not a pull', async () => {
      const id = await pkg(me, device);
      const count = async () => (await a(`select count(*)::int as n from audit_log where table_name = 'field_packages' and row_id = $1`, [id]))[0]!.n as number;
      expect(await count()).toBe(1);
      await pull(me);
      await pull(me);
      expect(await count()).toBe(1);
      await a(`update field_packages set completed_at = now() where id = $1`, [id]);
      expect(await count()).toBe(2);
    });

    it('swapped the generic row trigger for the two narrower ones', async () => {
      const t = (await a(`select tgname from pg_trigger where tgrelid = 'field_packages'::regclass and not tgisinternal order by tgname`)).map((r) => r.tgname);
      expect(t).toContain('audit_row_insert');
      expect(t).toContain('audit_row_complete');
      expect(t).not.toContain('audit_row');
    });
  });

  describe('distribution_recipients.removed_at', () => {
    it('is set when a recipient is removed, cleared when it is restored, and unchanged by other updates', async () => {
      const id = await recipient();
      const at = async () => (await a(`select removed_at from distribution_recipients where id = $1`, [id]))[0]!.removed_at as Date | null;
      expect(await at()).toBeNull();
      await a(`update distribution_recipients set status = 'removed' where id = $1`, [id]);
      const first = await at();
      expect(first).not.toBeNull();
      // a later write that keeps it removed does not move the time
      await a(`update distribution_recipients set station_id = station_id where id = $1`, [id]);
      expect((await at())?.getTime()).toBe(first!.getTime());
      await a(`update distribution_recipients set status = 'waiting' where id = $1`, [id]);
      expect(await at()).toBeNull();
      await a(`update distribution_recipients set status = 'removed' where id = $1`, [id]);
      expect((await at())!.getTime()).toBeGreaterThanOrEqual(first!.getTime());
    });

    it('is set for a recipient inserted already removed', async () => {
      const hh = (await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
      const r = (await a(`insert into distribution_recipients (country_id, distribution_id, household_id, station_id, status) values ($1,$2,$3,$4,'removed') returning removed_at`, [gz, dist, hh, station]))[0]!;
      expect(r.removed_at).not.toBeNull();
    });

    it('has the partial index the feed reads removals through', async () => {
      const ix = (await a(`select indexdef from pg_indexes where indexname = 'distribution_recipients_removed'`))[0]!.indexdef as string;
      expect(ix).toContain('(distribution_id, removed_at)');
      expect(ix).toContain('WHERE (removed_at IS NOT NULL)');
    });
  });
});
