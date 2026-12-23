import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { startTestDb, type DB, type TestDb } from '@bms/test-db';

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

/** 0099 to 0101 and 0103: the hub phone of a distribution, its history, and the supervisor PINs. */
describe('field hubs and supervisor PINs (0099, 0100, 0101, 0103)', () => {
  let db: TestDb;
  let gz: string, eg: string, program: string, location: string;
  let lead: string, backup: string, worker: string, outsider: string, egLead: string, hq: string;
  let n = 0;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const sessions = new Map<string, Kysely<DB>>();
  const as = (userId: string, countries = [gz]) => {
    const key = `${userId}/${countries.join()}`;
    if (!sessions.has(key)) sessions.set(key, db.asRole('app_api', countries, userId));
    return sessions.get(key)!;
  };
  const user = async (name: string, c: string, role: string) => {
    const id = (await a(`insert into users (email, name_en) values ($1, $2) returning id`, [`${name}@example.org`, name]))[0]!.id as string;
    await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [id, c, role]);
    return id;
  };
  const phone = async (userId: string, platform = 'android') =>
    (await a(`insert into devices (id, user_id, platform, model, os_version, app_version) values (gen_random_uuid(),$1,$2,'m','14','1.0.0') returning id`, [userId, platform]))[0]!.id as string;
  const pin = () => (++n).toString(16).padStart(64, '0');
  /** A scheduled-to-be distribution in Gaza with these staff. */
  const distribution = async (...staff: string[]) => {
    const id = (await a(`insert into distributions (country_id, ref_code, program_id, title, date, location_id, fund_rule, currency)
      values ($1,$2,$3,'W','2031-01-10',$4,'zakat_and_sadaqah','USD') returning id`, [gz, `HB-${++n}`, program, location]))[0]!.id as string;
    for (const s of staff) await a(`insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [id, s]);
    return id;
  };
  const register = (userId: string, dist: string, device: string, fingerprint = pin(), countries = [gz]) =>
    sql<Row>`insert into field_hubs (distribution_id, country_id, device_id, fingerprint)
      values (${dist}::uuid, ${countries[0]!}::uuid, ${device}::uuid, ${fingerprint}) returning id`.execute(as(userId, countries)).then((r) => r.rows[0]!.id as string);
  const replaceable = async (userId: string, dist: string, countries = [gz]) =>
    (await sql<{ ok: boolean }>`select app.field_hub_replaceable(${dist}::uuid) as ok`.execute(as(userId, countries))).rows[0]!.ok;
  const denied = { code: '42501' };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    lead = await user('hblead', gz, 'country_manager');
    backup = await user('hbbackup', gz, 'country_manager');
    worker = await user('hbworker', gz, 'case_worker');
    outsider = await user('hboutsider', gz, 'country_manager');
    egLead = await user('hbeg', eg, 'country_manager');
    hq = await user('hbhq', eg, 'system_admin');
    program = (await a(`insert into programs (code, name_ar, name_en) values ('HB','y','P') returning id`))[0]!.id;
    location = (await a(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main','https://m.example/1') returning id`, [gz]))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('belong to a country, force row-level security and carry the audit trigger', async () => {
    const tables = ['field_hubs', 'field_pin_enrollments', 'field_supervisor_pins'];
    const rows = await a(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited,
        exists (select 1 from pg_attribute t where t.attrelid = c.oid and t.attname = 'country_id' and t.attnotnull) country
      from pg_class c join pg_namespace s on s.oid = c.relnamespace
      where s.nspname = 'public' and c.relname = any ($1) order by c.relname`, [tables]);
    expect(rows).toEqual(tables.map((relname) => ({ relname, rls: true, force: true, audited: true, country: true })));
  });

  describe('registration', () => {
    it('is for an assigned lead with their own Android phone, once per distribution', async () => {
      const d = await distribution(lead, backup, worker);
      const own = await phone(lead);
      await expect(register(worker, d, await phone(worker))).rejects.toMatchObject(denied); // assigned, but may not approve
      await expect(register(outsider, d, await phone(outsider))).rejects.toMatchObject(denied); // may approve, but not assigned
      await expect(register(egLead, d, await phone(egLead), pin(), [eg])).rejects.toMatchObject(denied);
      await expect(register(lead, d, await phone(lead, 'ios'))).rejects.toMatchObject(denied);
      await expect(register(lead, d, await phone(backup))).rejects.toMatchObject(denied);
      await register(lead, d, own);
      await expect(register(backup, d, await phone(backup))).rejects.toMatchObject({ code: '23505' });
      const seen = (u: string, countries = [gz]) => sql`select 1 from field_hubs where distribution_id = ${d}::uuid`.execute(as(u, countries)).then((r) => r.rows.length);
      expect([await seen(worker), await seen(outsider), await seen(egLead, [eg])]).toEqual([1, 0, 0]);
    });

    it('is audited in its country, with who hosted on which phone', async () => {
      const d = await distribution(lead);
      const device = await phone(lead);
      const id = await register(lead, d, device);
      const log = await a(`select action, user_id, after from audit_log where table_name = 'field_hubs' and row_id = $1`, [id]);
      expect(log).toMatchObject([{ action: 'INSERT', user_id: lead, after: { country_id: gz, device_id: device, user_id: lead } }]);
    });
  });

  describe('a hub that can be replaced', () => {
    it('is one that was released, whose phone is out of use, or whose host may no longer host', async () => {
      const d = await distribution(lead, backup);
      const device = await phone(lead);
      expect(await replaceable(backup, d)).toBe(false); // none registered
      const id = await register(lead, d, device);
      expect(await replaceable(backup, d)).toBe(false);
      const during = async (make: string, undo: string, params: unknown[]) => {
        await a(make, params);
        expect(await replaceable(backup, d), make).toBe(true);
        expect(await replaceable(egLead, d, [eg]), 'another country learns nothing').toBe(false);
        await a(undo, params);
        expect(await replaceable(backup, d), undo).toBe(false);
      };
      await during(`update devices set revoked_at = now(), revoked_by = user_id, revoke_reason = 'lost' where id = $1`, `update devices set revoked_at = null, revoked_by = null where id = $1`, [device]);
      await during(`update devices set wipe_requested_at = now(), wipe_requested_by = user_id where id = $1`, `update devices set wipe_requested_at = null, wipe_requested_by = null where id = $1`, [device]);
      await during(`update users set deactivated_at = now() where id = $1`, `update users set deactivated_at = null where id = $1`, [lead]);
      await during(`delete from distribution_staff where distribution_id = $1 and user_id = $2`, `insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [d, lead]);
      await during(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'approve_overrides','revoke')`,
        `delete from user_permission_overrides where user_id = $1 and country_id = $2`, [lead, gz]);
      await during(`update field_hubs set released_at = now() where id = $1`, `update field_hubs set released_at = null where id = $1`, [id]);
    });

    it('keeps the old registration as history and allows one new one', async () => {
      const d = await distribution(lead, backup);
      const old = await register(lead, d, await phone(lead));
      const release = sql`update field_hubs set released_at = now() where id = ${old}::uuid`;
      await expect(release.execute(as(backup))).rejects.toMatchObject(denied); // only the host hands it back
      expect((await release.execute(as(lead))).numAffectedRows).toBe(1n);
      await sql`update field_hubs set replaced_at = now(), replaced_by_supervisor = ${lead}::uuid where id = ${old}::uuid`.execute(as(backup));
      const next = await register(backup, d, await phone(backup));
      expect(await a(`select id, replaced_at is not null as replaced from field_hubs where distribution_id = $1 order by registered_at`, [d]))
        .toEqual([{ id: old, replaced: true }, { id: next, replaced: false }]);
      expect(await replaceable(backup, d)).toBe(false);
      // a replaced registration can never be changed again, and nobody can rewrite who hosted
      expect((await sql`update field_hubs set replaced_at = null where id = ${old}::uuid`.execute(as(backup))).numAffectedRows).toBe(0n);
      for (const set of ['device_id = device_id', 'user_id = user_id', 'fingerprint = fingerprint', 'registered_at = now()']) {
        await expect(sql`update field_hubs set ${sql.raw(set)} where id = ${next}::uuid`.execute(as(backup)), set).rejects.toMatchObject(denied);
      }
      await expect(sql`delete from field_hubs where id = ${old}::uuid`.execute(as(backup))).rejects.toMatchObject(denied);
    });

    it('needs a written reason and a supervisor when the hub is still in use', async () => {
      const d = await distribution(lead, backup, worker);
      const id = await register(lead, d, await phone(lead));
      const replace = (u: string, supervisor: string | null, reason: string | null) =>
        sql`update field_hubs set replaced_at = now(), replaced_by_supervisor = ${supervisor}::uuid, replaced_reason = ${reason} where id = ${id}::uuid`.execute(as(u));
      await expect(replace(backup, backup, null)).rejects.toMatchObject(denied);
      await expect(replace(backup, null, 'the phone fell into water')).rejects.toMatchObject(denied);
      await expect(replace(backup, worker, 'the phone fell into water')).rejects.toMatchObject(denied); // not a supervisor
      await expect(replace(backup, backup, 'x')).rejects.toMatchObject({ code: '23514' });
      expect((await replace(worker, backup, 'the phone fell into water')).numAffectedRows).toBe(0n);
      expect((await replace(outsider, backup, 'the phone fell into water')).numAffectedRows).toBe(0n);
      expect((await replace(backup, backup, 'the phone fell into water')).numAffectedRows).toBe(1n);
    });
  });

  it('tells a registered hub, current or replaced, about the staff member it relays, also one without a role in the country', async () => {
    const d = await distribution(lead, backup, hq);
    const hub = await phone(lead);
    const origin = await phone(hq);
    const pack = (await a(`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count) values ($1,$2,$3,$4,0) returning id`, [d, gz, origin, hq]))[0]!.id as string;
    const author = (u: string, device: string) => sql<Row>`select * from app.field_relay_author(${d}::uuid, ${device}::uuid, ${hq}::uuid, ${origin}::uuid, ${pack}::uuid)`.execute(as(u)).then((r) => r.rows);
    expect(await author(lead, hub)).toEqual([]); // not registered
    const id = await register(lead, d, hub);
    const known = { replaced: false, revoked: false, deactivated: false, assigned: true, pulled_at: expect.any(Date) };
    expect(await author(lead, hub)).toEqual([known]);
    expect(await author(lead, await phone(lead))).toEqual([]); // another phone of the host
    expect(await author(backup, hub)).toEqual([]); // another person
    await a(`update field_hubs set replaced_at = now() where id = $1`, [id]);
    await a(`delete from distribution_staff where distribution_id = $1 and user_id = $2`, [d, hq]);
    await a(`update devices set revoked_at = now(), revoked_by = user_id where id = $1`, [origin]);
    expect(await author(lead, hub)).toEqual([{ ...known, replaced: true, revoked: true, assigned: false }]);
  });

  describe('supervisor PINs', () => {
    const secret = (byte: string) => Buffer.from(byte.repeat(32), 'hex');
    const issue = (u: string, dist: string, supervisor = u) =>
      sql`insert into field_supervisor_pins (country_id, distribution_id, supervisor_id, salt, verifier)
        values (${gz}::uuid, ${dist}::uuid, ${supervisor}::uuid, ${secret('ab')}, ${secret('cd')})`.execute(as(u));
    const enroll = (u: string, dist: string, supervisor: string, device: string) =>
      sql`insert into field_pin_enrollments (country_id, distribution_id, supervisor_id, device_id, enrolled_at)
        values (${gz}::uuid, ${dist}::uuid, ${supervisor}::uuid, ${device}::uuid, now())`.execute(as(u));
    const visible = (u: string, dist: string, table: string, countries = [gz]) =>
      sql`select 1 from ${sql.table(table)} where distribution_id = ${dist}::uuid`.execute(as(u, countries)).then((r) => r.rows.length);

    it('are issued by the supervisor for themselves and enrolled on the holder\'s own phone', async () => {
      const d = await distribution(lead, worker, backup);
      await expect(issue(worker, d)).rejects.toMatchObject(denied);
      await expect(issue(backup, d, lead)).rejects.toMatchObject(denied);
      await expect(issue(outsider, d)).rejects.toMatchObject(denied);
      await issue(lead, d);
      expect([await visible(worker, d, 'field_supervisor_pins'), await visible(outsider, d, 'field_supervisor_pins'), await visible(egLead, d, 'field_supervisor_pins', [eg])]).toEqual([1, 0, 0]);
      const device = await phone(worker);
      await expect(enroll(backup, d, lead, device)).rejects.toMatchObject(denied);
      await enroll(worker, d, lead, device);
      expect([await visible(worker, d, 'field_pin_enrollments'), await visible(backup, d, 'field_pin_enrollments')]).toEqual([1, 0]);
      // the current hub host reads who is enrolled, an earlier one does not
      const hub = await register(backup, d, await phone(backup));
      expect(await visible(backup, d, 'field_pin_enrollments')).toBe(1);
      await a(`update field_hubs set replaced_at = now() where id = $1`, [hub]);
      expect(await visible(backup, d, 'field_pin_enrollments')).toBe(0);
    });

    it('never reach the audit log, while wrong tries do', async () => {
      const d = await distribution(lead, worker);
      await issue(lead, d);
      await enroll(worker, d, lead, await phone(worker));
      await sql`update field_supervisor_pins set failures = failures + 1 where distribution_id = ${d}::uuid`.execute(as(worker));
      const log = await a(`select table_name, action, before, after from audit_log where coalesce(after, before) ->> 'distribution_id' = $1 and table_name in ('field_supervisor_pins', 'field_pin_enrollments') order by id`, [d]);
      expect(log.map((r) => [r.table_name, r.action])).toEqual([['field_supervisor_pins', 'INSERT'], ['field_pin_enrollments', 'INSERT'], ['field_supervisor_pins', 'UPDATE']]);
      for (const r of log) expect((r.after as Row).country_id).toBe(gz);
      expect(log[2]!.after).toMatchObject({ failures: 1 });
      for (const word of ['salt', 'verifier', 'abab', 'cdcd']) expect(JSON.stringify(log)).not.toContain(word);
    });

    it('stop counting at 15 wrong tries, and only the supervisor starts again with a new PIN, which every phone must enroll', async () => {
      const d = await distribution(lead, backup, worker);
      await issue(lead, d);
      await issue(backup, d);
      const device = await phone(worker);
      await enroll(worker, d, lead, device);
      await enroll(worker, d, backup, device);
      const count = (to: number) => sql`update field_supervisor_pins set failures = ${to} where distribution_id = ${d}::uuid and supervisor_id = ${lead}::uuid`.execute(as(worker));
      await count(15);
      await expect(count(16)).rejects.toMatchObject({ code: '23514' });
      await expect(sql`update field_supervisor_pins set verifier = salt where distribution_id = ${d}::uuid`.execute(as(lead))).rejects.toMatchObject(denied);
      const replace = (u: string) => sql<{ ok: boolean }>`select app.replace_field_pin(${d}::uuid, ${secret('01')}, ${secret('02')}) as ok`.execute(as(u)).then((r) => r.rows[0]!.ok);
      await expect(replace(worker)).rejects.toMatchObject(denied);
      await expect(replace(outsider)).rejects.toMatchObject(denied);
      expect(await replace(lead)).toBe(true);
      expect(await a(`select supervisor_id, failures, encode(verifier, 'hex') as v from field_supervisor_pins where distribution_id = $1 order by failures, supervisor_id = $2 desc`, [d, lead]))
        .toEqual([{ supervisor_id: lead, failures: 0, v: '02'.repeat(32) }, { supervisor_id: backup, failures: 0, v: 'cd'.repeat(32) }]);
      expect(await a(`select supervisor_id from field_pin_enrollments where distribution_id = $1`, [d])).toEqual([{ supervisor_id: backup }]);
    });

    it('count as an approval only while enrolled on that phone by someone who is still a supervisor', async () => {
      const d = await distribution(lead, worker);
      const device = await phone(worker);
      const approves = (phoneId = device) => sql<{ ok: boolean }>`select app.field_pin_approves(${d}::uuid, ${phoneId}::uuid, ${lead}::uuid) as ok`.execute(as(worker)).then((r) => r.rows[0]!.ok);
      expect(await approves()).toBe(false);
      await issue(lead, d);
      await enroll(worker, d, lead, device);
      expect([await approves(), await approves(await phone(worker))]).toEqual([true, false]);
      await a(`delete from distribution_staff where distribution_id = $1 and user_id = $2`, [d, lead]);
      expect(await approves()).toBe(false);
    });
  });
});
