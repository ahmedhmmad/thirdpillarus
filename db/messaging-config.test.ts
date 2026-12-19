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

/** 0051: messaging setup (Phase 4b, Task 1). */
describe('messaging config (0051)', () => {
  let db: TestDb;
  let gz: string, eg: string;
  const U = '00000000-0000-0000-0000-000000000001';
  const a = (text: string, params: unknown[] = []) => admin(db.url, text, params);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    gz = (await a(`select id from countries where code = 'GZ'`))[0]!.id;
    eg = (await a(`select id from countries where code = 'EG'`))[0]!.id;
    await a(`insert into users (id, email, name_en) values ($1, 'u@example.org', 'U') on conflict do nothing`, [U]);
  });
  afterAll(() => db?.stop());

  it('migration 0051 creates messaging_config row with global_paused = true', async () => {
    const rows = await a(`select id, global_paused, config_version::text v, account_sid from messaging_config`);
    expect(rows).toEqual([{ id: 1, global_paused: true, v: '0', account_sid: null }]);
    await expect(a(`insert into messaging_config (id) values (2)`)).rejects.toMatchObject({ code: '23514' });
  });

  it('sets familyEmailAllowed for Egypt only, leaving the other settings alone', async () => {
    const s = await a(`select code, settings from countries order by code`);
    expect(s.find((r) => r.code === 'EG')!.settings.familyEmailAllowed).toBe(true);
    expect(s.find((r) => r.code === 'GZ')!.settings.familyEmailAllowed).toBeUndefined();
  });

  it('forces RLS and attaches audit on every new table', async () => {
    const tables = ['messaging_config', 'messaging_config_history', 'twilio_senders', 'twilio_templates', 'messaging_country_senders',
      'messaging_mappings', 'messaging_type_settings', 'messaging_budget_months', 'messaging_prices'];
    const rows = await a(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
        exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`, [tables]);
    expect(rows).toEqual(tables.slice().sort().map((relname) => ({ relname, rls: true, force: true, audited: true })));
  });

  it('sender kinds, template states and timings are constrained', async () => {
    await a(`insert into twilio_senders (sid, kind, address) values ('S1', 'whatsapp', 'whatsapp:+1')`);
    await expect(a(`insert into twilio_senders (sid, kind) values ('S2', 'fax')`)).rejects.toMatchObject({ code: '23514' });
    await a(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HX1', 'invite', 'ar', '{firstName,link}', 'approved')`);
    await expect(a(`insert into twilio_templates (content_sid, name, language, whatsapp_state) values ('HX2', 'x', 'ar', 'live')`)).rejects.toMatchObject({ code: '23514' });
    await a(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1, 'invitation', 'ar', 'HX1')`, [gz]);
    await expect(a(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1, 'invitation', 'ar', 'HX1')`, [gz])).rejects.toMatchObject({ code: '23505' });
    await expect(a(`insert into messaging_type_settings (country_id, purpose, timing) values ($1, 'invitation', 'whenever')`, [gz])).rejects.toMatchObject({ code: '23514' });
  });

  it('budget months: one row per country and month, one global row, first-of-month only', async () => {
    await a(`insert into messaging_budget_months (country_id, month, limit_micros) values (null, '2031-01-01', 1000)`);
    await expect(a(`insert into messaging_budget_months (country_id, month, limit_micros) values (null, '2031-01-01', 5)`)).rejects.toMatchObject({ code: '23505' });
    await a(`insert into messaging_budget_months (country_id, month, limit_micros) values ($1, '2031-01-01', 1000)`, [gz]);
    await expect(a(`insert into messaging_budget_months (country_id, month) values ($1, '2031-01-15')`, [gz])).rejects.toMatchObject({ code: '23514' });
  });

  it('app_api sees only its countries mappings; the worker may reserve budget but not change limits or delete', async () => {
    await a(`insert into messaging_type_settings (country_id, purpose) values ($1, 'invitation'), ($2, 'invitation')`, [gz, eg]);
    const rows = (await sql<Row>`select country_id from messaging_type_settings`.execute(db.asRole('app_api', [gz], U))).rows;
    expect(rows.every((r) => r.country_id === gz)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    const w = db.asRole('app_worker');
    await sql`update messaging_budget_months set reserved_micros = reserved_micros + 10 where country_id is null`.execute(w);
    await expect(sql`update messaging_budget_months set limit_micros = 9 where country_id is null`.execute(w)).rejects.toThrow(/permission denied/);
    await expect(sql`delete from messaging_budget_months`.execute(w)).rejects.toThrow(/permission denied/);
    await expect(sql`update messaging_config set global_paused = false`.execute(w)).rejects.toThrow(/permission denied/);
  });

  it('app_public has no access to any messaging table', async () => {
    for (const t of ['messaging_config', 'twilio_senders', 'twilio_templates', 'messaging_mappings', 'messaging_budget_months']) {
      await expect(sql.raw(`select * from ${t}`).execute(db.asRole('app_public'))).rejects.toThrow(/permission denied/);
    }
  });
});
