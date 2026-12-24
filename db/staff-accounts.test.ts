import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql, type Kysely } from 'kysely';
import { STAFF_ROLES } from '@bms/shared';
import { startTestDb, type TestDb } from '@bms/test-db';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** 0110: what a holder of staff_accounts may write, asked with direct SQL as the API's role: the database refuses it even if the API did not. */
describe('staff accounts: the database limits (0110)', () => {
  let db: TestDb;
  let gz: string, eg: string, wb: string;
  let admin: string, holder: string, manager: string;
  let as: { admin: Kysely<any>; holder: Kysely<any>; manager: Kysely<any>; system: Kysely<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  let n = 0;

  const a = async (text: string, params: unknown[] = []): Promise<Row[]> => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const user = async (...roles: Array<[string, string]>): Promise<string> => {
    const id = (await a(`insert into users (email, name_en) values ($1, 'Person') returning id`, [`p${++n}@example.org`]))[0]!.id as string;
    for (const [c, r] of roles) await a(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, $3)`, [id, c, r]);
    return id;
  };
  const override = (u: string, c: string, p: string, effect: string) =>
    a(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1, $2, $3, $4)`, [u, c, p, effect]);
  const refused = (q: Promise<unknown>) => expect(q).rejects.toMatchObject({ code: '42501', message: 'staff_write_refused' });
  const newUser = (tx: Kysely<any>, email = `n${++n}@example.org`) => // eslint-disable-line @typescript-eslint/no-explicit-any
    sql<{ id: string }>`insert into users (email, name_en, created_by) values (${email}, 'New', app.setting_uuid('app.user_id')) returning id`.execute(tx).then((r) => r.rows[0]!.id);
  const role = (tx: Kysely<any>, u: string, c: string, r: string) => sql`insert into user_country_roles (user_id, country_id, role) values (${u}, ${c}, ${r})`.execute(tx); // eslint-disable-line @typescript-eslint/no-explicit-any
  const setOverride = (tx: Kysely<any>, u: string, c: string, p: string, effect: string) => // eslint-disable-line @typescript-eslint/no-explicit-any
    sql`insert into user_permission_overrides (user_id, country_id, permission, effect) values (${u}, ${c}, ${p}, ${effect})
        on conflict (user_id, country_id, permission) do update set effect = excluded.effect`.execute(tx);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const id = Object.fromEntries((await a(`select id, code from countries`)).map((c) => [c.code, c.id])) as Record<string, string>;
    [gz, eg, wb] = [id.GZ!, id.EG!, id.WB!];
    admin = await user([gz, 'system_admin']);
    holder = await user([gz, 'country_manager'], [wb, 'country_manager'], [eg, 'country_manager']);
    await override(holder, gz, 'staff_accounts', 'grant');
    await override(holder, wb, 'staff_accounts', 'grant');
    manager = await user([gz, 'country_manager']);
    const all = [gz, eg, wb];
    as = { admin: db.asRole('app_api', all, admin), holder: db.asRole('app_api', all, holder), manager: db.asRole('app_api', all, manager), system: db.asRole('app_api', all) };
  });
  afterAll(() => db?.stop());

  it('app.staff_roles() is STAFF_ROLES', async () => {
    expect((await a(`select app.staff_roles() as r`))[0]!.r).toEqual([...STAFF_ROLES]);
  });

  it('the held countries: only where it was given, only unlocked, only while the holder is active', async () => {
    const held = async (u: string) => ((await a(`select app.staff_account_countries($1) as c`, [u]))[0]!.c as string[]).sort();
    expect(await held(holder)).toEqual([gz, wb].sort());
    expect(await held(manager)).toEqual([]);
    expect(await held(admin)).toEqual([]);
    await a(`update countries set locked_at = now() where id = $1`, [wb]);
    expect(await held(holder)).toEqual([gz]);
    await a(`update countries set locked_at = null where id = $1`, [wb]);
    const gone = await user([gz, 'country_manager']);
    await override(gone, gz, 'staff_accounts', 'grant');
    await a(`update users set deactivated_at = now() where id = $1`, [gone]);
    expect(await held(gone)).toEqual([]);
  });

  it('a holder creates a person with staff roles in the held countries, in one transaction', async () => {
    await as.holder.transaction().execute(async (tx) => {
      const u = await newUser(tx);
      for (const r of STAFF_ROLES) await role(tx, u, gz, r);
      await role(tx, u, wb, 'view_only');
    });
  });

  it('no other role, and no other country', async () => {
    for (const r of ['system_admin', 'country_manager', 'finance', 'sharia_reviewer']) {
      await refused(as.holder.transaction().execute(async (tx) => role(tx, await newUser(tx), gz, r)));
    }
    await refused(as.holder.transaction().execute(async (tx) => role(tx, await newUser(tx), eg, 'view_only')));
  });

  it('a Country Manager without the permission writes none of it', async () => {
    const u = await user([gz, 'case_worker']);
    await refused(newUser(as.manager));
    await refused(role(as.manager, u, gz, 'view_only'));
    await refused(setOverride(as.manager, u, gz, 'intake', 'revoke'));
    await refused(sql`update users set deactivated_at = now() where id = ${u}`.execute(as.manager));
  });

  it('no role for a person who exists already, not even by making them look new', async () => {
    const u = await user([gz, 'case_worker']);
    await refused(role(as.holder, u, gz, 'view_only'));
    await refused(as.holder.transaction().execute(async (tx) => {
      await sql`update users set created_at = now() where id = ${u}`.execute(tx);
      await role(tx, u, gz, 'view_only');
    }));
    await refused(sql`update user_country_roles set role = 'view_only' where user_id = ${u}`.execute(as.holder));
    await refused(sql`delete from user_country_roles where user_id = ${u}`.execute(as.holder));
  });

  it('takes a permission away; never gives one, undoes a change or moves one', async () => {
    const u = await user([gz, 'case_worker']);
    await setOverride(as.holder, u, gz, 'intake', 'revoke');
    await refused(setOverride(as.holder, u, gz, 'intake', 'grant'));
    await refused(setOverride(as.holder, u, gz, 'medical', 'grant'));
    await refused(sql`delete from user_permission_overrides where user_id = ${u}`.execute(as.holder));
    await refused(sql`update user_permission_overrides set permission = 'records' where user_id = ${u}`.execute(as.holder));
    await refused(setOverride(as.holder, u, eg, 'intake', 'revoke'));
    // a System Admin's grant can be taken away
    await override(u, gz, 'medical', 'grant');
    await setOverride(as.holder, u, gz, 'medical', 'revoke');
    expect(await a(`select permission, effect from user_permission_overrides where user_id = $1 order by 1`, [u])).toEqual([{ permission: 'intake', effect: 'revoke' }, { permission: 'medical', effect: 'revoke' }]);
  });

  it('acts on nobody with another role, in another country, or on themself', async () => {
    const targets: Array<[string, string]> = [
      [await user([gz, 'finance']), 'other_role'],
      [await user([gz, 'case_worker'], [gz, 'finance']), 'other_role'],
      [await user([gz, 'case_worker'], [eg, 'finance']), 'other_role'],
      [await user([gz, 'case_worker'], [eg, 'case_worker']), 'other_country'],
      [await user([eg, 'case_worker']), 'not_found'],
      [await user(), 'not_found'],
      [manager, 'other_role'],
      [admin, 'other_role'],
      [holder, 'self'],
    ];
    for (const [u, why] of targets) {
      expect((await sql<{ p: string }>`select app.staff_target_problem(${u}::uuid) as p`.execute(as.holder)).rows[0]!.p).toBe(why);
      await refused(sql`update users set deactivated_at = now() where id = ${u}`.execute(as.holder));
      await refused(setOverride(as.holder, u, gz, 'dashboard', 'revoke'));
    }
  });

  it('deactivates own staff and can never reactivate them; a System Admin can', async () => {
    const u = await user([gz, 'case_worker']);
    await sql`update users set deactivated_at = now() where id = ${u}`.execute(as.holder);
    await refused(sql`update users set deactivated_at = null where id = ${u}`.execute(as.holder));
    await sql`update users set deactivated_at = null where id = ${u}`.execute(as.admin);
    expect((await a(`select deactivated_at from users where id = $1`, [u]))[0]!.deactivated_at).toBeNull();
  });

  it('a System Admin, a session with no user (first admin) and a person editing their own name are not limited', async () => {
    for (const who of [as.admin, as.system]) {
      const u = await newUser(who);
      await role(who, u, eg, 'finance');
      await setOverride(who, u, eg, 'rates', 'revoke');
      await sql`delete from user_permission_overrides where user_id = ${u}`.execute(who);
      await sql`delete from user_country_roles where user_id = ${u}`.execute(who);
    }
    await sql`update users set name_en = 'Me' where id = ${manager}`.execute(as.manager);
  });

  it('nobody without `users` changes how another person signs in or is shown, or their own email', async () => {
    const fin = await user([gz, 'finance']);
    const mine = await user([gz, 'case_worker']);
    for (const who of [as.holder, as.manager]) {
      for (const u of [fin, mine, admin]) {
        await refused(sql`update users set email = 'taken-over@example.org' where id = ${u}`.execute(who));
        await refused(sql`update users set cognito_sub = 'sub-of-the-holder' where id = ${u}`.execute(who));
        await refused(sql`update users set name_en = 'Other' where id = ${u}`.execute(who));
        await refused(sql`update users set is_system = true where id = ${u}`.execute(who));
      }
    }
    await refused(sql`update users set deactivated_at = now(), email = 'x@example.org' where id = ${mine}`.execute(as.holder));
    await refused(sql`update users set email = 'x@example.org' where id = ${holder}`.execute(as.holder));
    // the first sign-in binds the person's own identity, once
    const self = db.asRole('app_api', [], mine);
    await sql`update users set cognito_sub = 'sub-mine' where id = ${mine}`.execute(self);
    await refused(sql`update users set cognito_sub = 'sub-other' where id = ${mine}`.execute(self));
    await sql`update users set email = 'corrected@example.org' where id = ${mine}`.execute(as.admin);
  });

  it('a holder makes no account that the user list hides, and none that looks new later', async () => {
    await refused(sql`insert into users (email, name_en, is_system) values ('hidden@example.org', 'Hidden', true)`.execute(as.holder));
    await refused(sql`insert into users (email, name_en, created_at) values ('later@example.org', 'Later', now() + interval '1 hour')`.execute(as.holder));
  });

  it('holds for the login behind the API role too, when it has not switched to app_api', async () => {
    const u = await user([gz, 'finance']);
    await a(`create role api_login login password 'test-only' nobypassrls`);
    await a(`grant app_api to api_login`);
    const url = new URL(db.url);
    [url.username, url.password] = ['api_login', 'test-only'];
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    try {
      await c.query(`select set_config('app.user_id', $1, false), set_config('app.country_ids', $2, false)`, [holder, gz]);
      await refused(c.query(`update users set deactivated_at = now() where id = $1`, [u]));
    } finally {
      await c.end();
    }
  });

  it('tells every active System Admin once of an account the holder just made, with ids only', async () => {
    const second = await user([gz, 'system_admin'], [eg, 'system_admin']);
    const left = await user([gz, 'system_admin']);
    await a(`update users set deactivated_at = now() where id = $1`, [left]);
    const u = await as.holder.transaction().execute(async (tx) => {
      const id = await newUser(tx);
      await role(tx, id, wb, 'view_only');
      await sql`select app.notify_staff_account(${id}::uuid)`.execute(tx);
      return id;
    });
    const rows = () => a(`select user_id, country_id, payload from staff_notifications where kind = 'staff_account_created' order by user_id`);
    const expected = [admin, second].sort().map((x) => ({ user_id: x, country_id: wb, payload: { userId: holder, staffId: u } }));
    expect(await rows()).toEqual(expected);
    // not for a person made earlier, or by someone else
    await sql`select app.notify_staff_account(${u}::uuid)`.execute(as.holder);
    await sql`select app.notify_staff_account(${await user([gz, 'case_worker'])}::uuid)`.execute(as.holder);
    expect(await rows()).toEqual(expected);
  });

  it('keeps the kinds of notice there were', async () => {
    const u = await user([gz, 'case_worker']);
    for (const kind of ['zakat_changes', 'override_added', 'export_threshold', 'schedule_created', 'schedule_blocked']) {
      await a(`insert into staff_notifications (user_id, country_id, kind, payload) values ($1, $2, $3, '{}')`, [u, gz, kind]);
    }
  });
});
