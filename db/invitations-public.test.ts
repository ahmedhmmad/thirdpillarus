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

/** 0055: invitations, public drafts, rate counters, intake sources, the system user. */
describe('invitations and public tables (0055)', () => {
  let db: TestDb;
  let gz: string, wb: string, phone: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);
  let n = 0;
  const invite = (over: Record<string, unknown> = {}) => {
    const v = { country_id: gz, name: 'Guest', phone_number_id: phone, email: null, language: 'ar', status: 'sent', sent_by: U,
      expires_at: '2031-06-01T00:00:00Z', ...over };
    const cols = Object.keys(v);
    return a(`insert into invitations (token_hash, ${cols.join(',')}) values (sha256(($1)::text::bytea), ${cols.map((_, i) => `$${i + 2}`).join(',')}) returning *`,
      [`tok${n++}`, ...Object.values(v)]);
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    wb = (await a(`select id from countries where code = 'WB'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U')`, [U]);
    phone = (await a(`insert into phone_numbers (e164) values ('+970599000003') returning id`))[0]!.id;
  });
  afterAll(() => db?.stop());

  it('intake_source accepts invitation and public_link and still accepts staff and import', async () => {
    for (const s of ['staff', 'import', 'invitation', 'public_link']) {
      await a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'draft',$2,'ar')`, [gz, s]);
    }
    await expect(a(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'draft','walk_in','ar')`, [gz])).rejects.toMatchObject({ code: '23514' });
  });

  it('app_public has no SELECT on invitations, public_drafts, digital_ids', async () => {
    const pub = db.asRole('app_public');
    for (const t of ['invitations', 'public_drafts', 'digital_ids', 'invitation_consents', 'rate_counters', 'messaging_consents', 'outbox_messages']) {
      await expect(sql.raw(`select * from ${t}`).execute(pub)).rejects.toThrow(/permission denied/);
    }
    const priv = await a(`select table_name from information_schema.role_table_grants where grantee = 'app_public' and table_name in
      ('invitations','public_drafts','digital_ids','invitation_consents','rate_counters') and privilege_type = 'SELECT'`);
    expect(priv).toEqual([]);
  });

  it('an invitation needs a contact point; cancelled needs a reason; the token hash is 32 unique bytes', async () => {
    await expect(invite({ phone_number_id: null })).rejects.toMatchObject({ code: '23514' });
    await invite({ phone_number_id: null, email: 'g@example.org' });
    await expect(invite({ status: 'cancelled' })).rejects.toMatchObject({ code: '23514' });
    await invite({ status: 'cancelled', cancel_reason: 'wrong number' });
    await expect(invite({ cancel_reason: 'x' })).rejects.toMatchObject({ code: '23514' });
    await expect(invite({ status: 'weird' })).rejects.toMatchObject({ code: '23514' });
    await expect(a(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'x',$2,'ar','\\x00', now())`, [gz, phone])).rejects.toMatchObject({ code: '23514' });
    await a(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'x',$2,'ar', '\\x${'cd'.repeat(32)}', now())`, [gz, phone]);
    await expect(a(`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at) values ($1,'x',$2,'ar', '\\x${'cd'.repeat(32)}', now())`, [gz, phone])).rejects.toMatchObject({ code: '23505' });
  });

  it('a resend links old to new through replaced_by; a draft links back both ways', async () => {
    const [old] = await invite();
    const [fresh] = await invite();
    await a(`update invitations set status = 'cancelled', cancel_reason = 'replaced', replaced_by = $2 where id = $1`, [old!.id, fresh!.id]);
    const [d] = await a(`insert into public_drafts (country_id, invitation_id, payload) values ($1, $2, '{"step":2}') returning id`, [gz, fresh!.id]);
    await a(`update invitations set draft_id = $2 where id = $1`, [fresh!.id, d!.id]);
    await expect(a(`insert into public_drafts (country_id, payload) values ($1, '[1]')`, [gz])).rejects.toMatchObject({ code: '23514' });
  });

  it('invitation_consents: one per invitation, scoped, with the two sources', async () => {
    const [i] = await invite();
    await a(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version, recorded_by) values ($1, '{invitation}', '{whatsapp}', 'invitation_only', 'v1', $2)`, [i!.id, U]);
    await expect(a(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version) values ($1, '{invitation}', '{whatsapp}', 'invitation_only', 'v1')`, [i!.id])).rejects.toMatchObject({ code: '23505' });
    const [j] = await invite();
    await expect(a(`insert into invitation_consents (invitation_id, purposes, channels, source, wording_version) values ($1, '{invitation}', '{whatsapp}', 'verbal', 'v1')`, [j!.id])).rejects.toMatchObject({ code: '23514' });
    expect((await sql<Row>`select invitation_id from invitation_consents`.execute(db.asRole('app_api', [wb], U))).rows).toHaveLength(0);
    expect((await sql<Row>`select invitation_id from invitation_consents`.execute(db.asRole('app_api', [gz], U))).rows.length).toBeGreaterThan(0);
  });

  it('a consent event can name the invitation it came from', async () => {
    const [i] = await invite();
    await a(`insert into messaging_consents (country_id, phone_number_id, status, purposes, channels, source, invitation_id) values ($1,$2,'granted','{invitation}','{whatsapp}','invitation_full',$3)`, [gz, phone, i!.id]);
    await expect(a(`insert into messaging_consents (country_id, phone_number_id, status, purposes, channels, source, invitation_id) values ($1,$2,'granted','{invitation}','{whatsapp}','x', gen_random_uuid())`, [gz, phone])).rejects.toMatchObject({ code: '23503' });
  });

  it('app_api: staff of the country read and create invitations and change only the status columns; no delete', async () => {
    const api = db.asRole('app_api', [gz], U);
    await sql`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at)
      values (${gz}::uuid, 'S', ${phone}::uuid, 'ar', decode(${'ef'.repeat(32)}, 'hex'), now() + interval '30 days')`.execute(api);
    const [r] = (await sql<Row>`select id from invitations where name = 'S'`.execute(api)).rows;
    await sql`update invitations set opened_count = opened_count + 1, status = 'opened' where id = ${r!.id}::uuid`.execute(api);
    await expect(sql`update invitations set token_hash = decode(${'aa'.repeat(32)}, 'hex') where id = ${r!.id}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from invitations where id = ${r!.id}::uuid`.execute(api)).rejects.toThrow(/permission denied/);
    await expect(sql`insert into invitations (country_id, name, phone_number_id, language, token_hash, expires_at)
      values (${wb}::uuid, 'S', ${phone}::uuid, 'ar', decode(${'ee'.repeat(32)}, 'hex'), now())`.execute(api)).rejects.toThrow(/row-level security/);
    expect((await sql<Row>`select id from invitations`.execute(db.asRole('app_api', [wb], U))).rows).toHaveLength(0);
    const audit = await a(`select after ? 'token_hash' as leaked from audit_log where table_name = 'invitations' and row_id = $1`, [r!.id]);
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((x) => x.leaked === false)).toBe(true);
  });

  it('the worker can read an invitation and set its status, nothing more', async () => {
    const [i] = await invite();
    const w = db.asRole('app_worker');
    await sql`update invitations set status = 'delivered' where id = ${i!.id}::uuid`.execute(w);
    await expect(sql`update invitations set name = 'x' where id = ${i!.id}::uuid`.execute(w)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from rate_counters`.execute(w)).resolves.toBeDefined();
    await expect(sql`insert into rate_counters (key, window_start) values ('k', now())`.execute(w)).rejects.toThrow(/permission denied/);
  });

  it('public_apply_config: a locked country is closed whatever its setting', async () => {
    const pub = db.asRole('app_public');
    const isOpen = async () => (await sql<{ c: Row }>`select app.public_apply_config('GZ') as c`.execute(pub)).rows[0]!.c.applicationsOpen;
    await a(`update countries set settings = settings || '{"applicationsOpen": true}'::jsonb where id = $1`, [gz]);
    expect(await isOpen()).toBe(true);
    await a(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      expect(await isOpen()).toBe(false);
    } finally {
      await a(`update countries set locked_at = null where id = $1`, [gz]);
    }
    expect(await isOpen()).toBe(true);
  });

  it('forces RLS everywhere; audit on all but rate_counters', async () => {
    const tables = ['invitations', 'invitation_consents', 'public_drafts', 'rate_counters'];
    const rows = await a(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`, [tables]);
    expect(rows).toEqual(tables.slice().sort().map((relname) => ({ relname, rls: true, force: true, audited: relname !== 'rate_counters' })));
  });

  it('the Public application system user exists, is non-login, and cannot be given a login', async () => {
    const u = await a(`select id, is_system, cognito_sub, deactivated_at from users where is_system`);
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ cognito_sub: null, deactivated_at: null });
    expect((await a(`select is_system from users where id = $1`, [U]))[0]!.is_system).toBe(false);
    await expect(a(`update users set cognito_sub = 'x' where is_system`)).rejects.toMatchObject({ code: '23514' });
    expect((await a(`select count(*)::int c from audit_log where table_name = 'users' and after->>'is_system' = 'true'`))[0]!.c).toBe(0);
  });
});
