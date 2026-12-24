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

/** 0044: devices of the field app, who can read them, and the definer functions that change them. */
describe('devices (0044)', () => {
  let db: TestDb;
  let gz: string, eg: string;
  let sysadmin: string, gzManager: string, gzWorker: string, egWorker: string, other: string;
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  const as = (userId: string) => db.asRole('app_api', [gz, eg], userId);
  const user = async (name: string, roles: Array<[string, string]>) => {
    const id = (await a(`insert into users (email, name_en) values ($1, $2) returning id`, [`${name}@example.org`, name]))[0]!.id as string;
    for (const [c, r] of roles) await a(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [id, c, r]);
    return id;
  };
  let n = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const register = async (userId: string, id = newId()) => {
    const r = await sql<Row>`select app.register_device(${id}::uuid, 'android', 'Pixel', '14', '1.0.0') as owner`.execute(as(userId));
    return { id, owner: r.rows[0]!.owner as string | null };
  };
  const visible = async (userId: string) => (await sql<Row>`select id from devices`.execute(as(userId))).rows.map((r) => r.id).sort();

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    sysadmin = await user('admin', [[gz, 'system_admin']]);
    gzManager = await user('gzmanager', [[gz, 'country_manager']]);
    gzWorker = await user('gzworker', [[gz, 'case_worker']]);
    egWorker = await user('egworker', [[eg, 'case_worker']]);
    other = await user('other', [[gz, 'case_worker']]);
  });
  afterAll(() => db?.stop());

  it('registers a phone, refreshes it for the same user and names the owner when another user registers it', async () => {
    const { id, owner } = await register(gzWorker);
    expect(owner).toBeNull();
    expect((await register(gzWorker, id)).owner).toBeNull();
    expect((await register(other, id)).owner).toBe('gzworker');
    expect((await a(`select user_id from devices where id = $1`, [id]))[0]!.user_id).toBe(gzWorker);
  });

  it('lets app_api read but not write devices directly', async () => {
    const { id } = await register(gzWorker);
    await expect(sql`update devices set revoked_at = null where id = ${id}::uuid`.execute(as(gzWorker))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`delete from devices where id = ${id}::uuid`.execute(as(gzWorker))).rejects.toMatchObject({ code: '42501' });
  });

  it('shows a user their own devices, a System Admin all, and a Country Manager only their own (0111)', async () => {
    const mine = (await register(gzWorker)).id;
    const eg1 = (await register(egWorker)).id;
    expect(await visible(gzWorker)).toContain(mine);
    expect(await visible(gzWorker)).not.toContain(eg1);
    expect(await visible(other)).not.toContain(mine);
    expect(await visible(sysadmin)).toEqual(expect.arrayContaining([mine, eg1]));
    const managers = (await register(gzManager)).id;
    expect(await visible(gzManager)).toEqual([managers]);
  });

  it('revokes and wipes through the definers, audits both with their reasons, and refuses others', async () => {
    const { id } = await register(gzWorker);
    await expect(sql`select app.revoke_device(${id}::uuid, 'x')`.execute(as(egWorker))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.request_device_wipe(${id}::uuid, 'x')`.execute(as(other))).rejects.toMatchObject({ code: '42501' });
    await expect(sql`select app.revoke_device(${id}::uuid, 'x')`.execute(as(gzManager))).rejects.toMatchObject({ code: '42501' }); // 0111
    await expect(sql`select app.request_device_wipe(${id}::uuid, 'x')`.execute(as(gzManager))).rejects.toMatchObject({ code: '42501' });
    await sql`select app.revoke_device(${id}::uuid, 'phone lost')`.execute(as(sysadmin));
    await sql`select app.request_device_wipe(${id}::uuid, 'stolen')`.execute(as(sysadmin));
    const d = (await a(`select * from devices where id = $1`, [id]))[0]!;
    expect(d.revoked_by).toBe(sysadmin);
    expect(d.revoke_reason).toBe('phone lost');
    expect(d.wipe_requested_by).toBe(sysadmin);
    const audit = await a(`select action, reason from audit_log where kind = 'business' and context->>'deviceId' = $1 order by id`, [id]);
    expect(audit).toEqual([{ action: 'device_revoked', reason: 'phone lost' }, { action: 'device_wipe_requested', reason: 'stolen' }]);
    const rows = await a(`select action from audit_log where table_name = 'devices' and row_id = $1 order by id`, [id]);
    expect(rows.map((r) => r.action)).toEqual(['INSERT', 'UPDATE', 'UPDATE']);
  });

  it('lets a user revoke or wipe their own phone, and so do a Country Manager and a System Admin; a Country Manager still not a System Admin phone', async () => {
    const mine = (await register(gzWorker)).id;
    await sql`select app.revoke_device(${mine}::uuid, 'lost')`.execute(as(gzWorker));
    await sql`select app.request_device_wipe(${mine}::uuid, 'stolen')`.execute(as(gzWorker));
    const d = (await a(`select revoked_by, wipe_requested_by from devices where id = $1`, [mine]))[0]!;
    expect(d).toEqual({ revoked_by: gzWorker, wipe_requested_by: gzWorker });
    const managerPhone = (await register(gzManager)).id;
    await sql`select app.revoke_device(${managerPhone}::uuid, 'lost')`.execute(as(gzManager));
    await sql`select app.request_device_wipe(${managerPhone}::uuid, 'stolen')`.execute(as(gzManager));
    const adminPhone = (await register(sysadmin)).id;
    await sql`select app.request_device_wipe(${adminPhone}::uuid, 'stolen')`.execute(as(sysadmin));
    expect((await a(`select wipe_requested_by from devices where id = $1`, [adminPhone]))[0]!.wipe_requested_by).toBe(sysadmin);
    const adminPhone2 = (await register(sysadmin)).id;
    await expect(sql`select app.revoke_device(${adminPhone2}::uuid, 'x')`.execute(as(gzManager))).rejects.toMatchObject({ code: '42501' });
  });

  it('touch reports the state, does not write an audit row, and a confirmed wipe leaves the phone blocked', async () => {
    const { id } = await register(gzWorker);
    const before = Number((await a(`select count(*) n from audit_log where table_name = 'devices' and row_id = $1`, [id]))[0]!.n);
    const t = await sql<Row>`select * from app.touch_device(${id}::uuid, ${gzWorker}::uuid, '1.2.0')`.execute(as(gzWorker));
    expect(t.rows).toEqual([{ user_id: gzWorker, revoked: false, wipe: false }]);
    expect(Number((await a(`select count(*) n from audit_log where table_name = 'devices' and row_id = $1`, [id]))[0]!.n)).toBe(before);
    expect((await a(`select app_version from devices where id = $1`, [id]))[0]!.app_version).toBe('1.2.0');
    expect((await sql`select * from app.touch_device(${newId()}::uuid, ${gzWorker}::uuid, '1.0.0')`.execute(as(gzWorker))).rows).toEqual([]);

    await sql`select app.request_device_wipe(${id}::uuid, 'stolen')`.execute(as(sysadmin));
    expect((await sql<Row>`select * from app.touch_device(${id}::uuid, ${gzWorker}::uuid, '1.2.0')`.execute(as(gzWorker))).rows[0]).toMatchObject({ wipe: true });
    await sql`select app.mark_device_wiped(${id}::uuid)`.execute(as(other)); // not the owner: nothing happens
    expect((await a(`select wiped_at from devices where id = $1`, [id]))[0]!.wiped_at).toBeNull();
    await sql`select app.mark_device_wiped(${id}::uuid)`.execute(as(gzWorker));
    expect((await a(`select wiped_at from devices where id = $1`, [id]))[0]!.wiped_at).not.toBeNull();
    expect((await sql<Row>`select * from app.touch_device(${id}::uuid, ${gzWorker}::uuid, '1.2.0')`.execute(as(gzWorker))).rows[0]).toMatchObject({ revoked: true, wipe: false });
  });

  it('touches only the caller own phone and keeps the version when none is sent', async () => {
    const { id } = await register(gzWorker);
    expect((await sql`select * from app.touch_device(${id}::uuid, ${other}::uuid, '9.9.9')`.execute(as(other))).rows).toEqual([]);
    expect((await a(`select app_version from devices where id = $1`, [id]))[0]!.app_version).toBe('1.0.0');
    await sql`select * from app.touch_device(${id}::uuid, ${gzWorker}::uuid, ${null})`.execute(as(gzWorker));
    expect((await a(`select app_version from devices where id = $1`, [id]))[0]!.app_version).toBe('1.0.0');
  });

  it('never lets a Country Manager act on a System Admin, even one with a role in their country', async () => {
    const adminPhone = (await register(sysadmin)).id;
    await expect(sql`select app.revoke_device(${adminPhone}::uuid, 'x')`.execute(as(gzManager))).rejects.toMatchObject({ code: '42501' });
    expect(await visible(gzManager)).not.toContain(adminPhone);
    await sql`select app.revoke_device(${adminPhone}::uuid, 'x')`.execute(as(await user('admin2', [[eg, 'system_admin']])));
  });

  it('ends the sessions of a phone when it is revoked or wiped, and not other sessions', async () => {
    const { id } = await register(gzWorker);
    const ins = (hash: string, dev: string | null) => a(`insert into sessions (token_hash, user_id, device_id) values ($1, $2, $3)`, [hash, gzWorker, dev]);
    await ins('h-phone-1', id);
    await ins('h-web', null);
    await sql`select app.revoke_device(${id}::uuid, 'lost')`.execute(as(sysadmin));
    const ended = await a(`select token_hash, ended_at is not null as ended from sessions where token_hash in ('h-phone-1','h-web') order by token_hash`);
    expect(ended).toEqual([{ token_hash: 'h-phone-1', ended: true }, { token_hash: 'h-web', ended: false }]);
    const w = (await register(gzWorker)).id;
    await ins('h-phone-2', w);
    await sql`select app.request_device_wipe(${w}::uuid, 'stolen')`.execute(as(sysadmin));
    expect((await a(`select ended_at is not null as ended from sessions where token_hash = 'h-phone-2'`))[0]!.ended).toBe(true);
  });

  it('gives the loser of two simultaneous first registrations the owner, not an error', async () => {
    const id = newId();
    const results = await Promise.all([register(gzWorker, id), register(other, id)]);
    const owners = results.map((r) => r.owner);
    expect(owners.filter((o) => o === null)).toHaveLength(1);
    expect(owners.filter((o) => o !== null)).toHaveLength(1);
  });
});
