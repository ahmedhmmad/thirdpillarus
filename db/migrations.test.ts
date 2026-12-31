import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { sql } from 'kysely';
import { bootstrapMasterRoles, startTestDb, type TestDb } from '@bms/test-db';
import { migrate } from './migrate';

const here = dirname(fileURLToPath(import.meta.url));

async function query<T extends pg.QueryResultRow>(url: string, text: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text)).rows;
  } finally {
    await c.end();
  }
}

describe('migrations', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await startTestDb();
  });
  afterAll(async () => {
    await db.stop();
  });

  it('without the master-created role app_medical_facts, 0081 stops with the runbook message and changes nothing', async () => {
    await expect(migrate(db.url)).rejects.toThrow(/0081_tags_rules\.sql.*app_medical_facts is missing.*db-bootstrap\.sql.*medical-facts-role\.md/s);
    expect(await query(db.url, `select 1 from schema_migrations where name = '0081_tags_rules.sql'`)).toEqual([]);
    expect(await query(db.url, `select to_regclass('public.tags') t`)).toEqual([{ t: null }]);
    await bootstrapMasterRoles(db.url);
  });

  it('0082 also stops with the runbook message when app_medical_facts is missing, and changes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      cpSync(join(here, 'migrations'), dir, { recursive: true, filter: (f) => !/[\\/]0(08[2-9]|09\d|1\d\d)_/.test(f) });
      await migrate(db.url, dir);
      await query(db.url, `alter role app_medical_facts rename to app_medical_facts_away`);
      await expect(migrate(db.url)).rejects.toThrow(/0082_retag\.sql.*app_medical_facts is missing.*medical-facts-role\.md/s);
      expect(await query(db.url, `select 1 from schema_migrations where name = '0082_retag.sql'`)).toEqual([]);
      expect(await query(db.url, `select to_regprocedure('app.retag_tags()') f`)).toEqual([{ f: null }]);
    } finally {
      await query(db.url, `alter role app_medical_facts_away rename to app_medical_facts`);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrate is idempotent: second run applies 0 new files', async () => {
    await migrate(db.url);
    const before = await query<{ n: string }>(db.url, 'select count(*) n from schema_migrations');
    expect(Number(before[0]?.n)).toBeGreaterThanOrEqual(3);
    await migrate(db.url);
    const after = await query<{ n: string }>(db.url, 'select count(*) n from schema_migrations');
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('edited applied migration is refused', async () => {
    await migrate(db.url);
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      cpSync(join(here, 'migrations'), dir, { recursive: true });
      appendFileSync(join(dir, '0002_reference.sql'), '\n-- tampered\n');
      await expect(migrate(db.url, dir)).rejects.toThrow(/0002_reference\.sql.*changed/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('app_api cannot DROP or ALTER tables', async () => {
    await migrate(db.url);
    const api = db.asRole('app_api');
    try {
      await expect(sql`drop table users`.execute(api)).rejects.toThrow(/must be owner/);
      await expect(sql`alter table users add column x int`.execute(api)).rejects.toThrow(/must be owner/);
      await expect(sql`create table t_evil (a int)`.execute(api)).rejects.toThrow(/permission denied/);
    } finally {
      await api.destroy();
    }
  });

  it('JOD has 3 minor digits and countries are seeded', async () => {
    await migrate(db.url);
    const api = db.asRole('app_api');
    try {
      const r = await sql<{ minor_digits: number }>`select minor_digits from currencies where code = 'JOD'`.execute(api);
      expect(r.rows[0]?.minor_digits).toBe(3);
      const c = await sql<{ code: string }>`select code from countries order by code`.execute(api);
      expect(c.rows.map((x) => x.code)).toEqual(['EG', 'GZ', 'WB']);
    } finally {
      await api.destroy();
    }
  });

  it('tables are owned by app_owner and no role has BYPASSRLS', async () => {
    await migrate(db.url);
    const owners = await query<{ tableowner: string }>(
      db.url,
      `select distinct tableowner from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'`,
    );
    expect(owners).toEqual([{ tableowner: 'app_owner' }]);
    const bypass = await query(db.url, `select rolname from pg_roles where rolname like 'app\\_%' and rolbypassrls`);
    expect(bypass).toEqual([]);
  });

  it('user_permission_overrides.effect only accepts grant|revoke', async () => {
    await migrate(db.url);
    const [u] = await query<{ id: string }>(
      db.url,
      `insert into users (email, cognito_sub, name_en) values ('fx@example.org', 'sub-fx', 'Fx') returning id`,
    );
    const [c] = await query<{ id: string }>(db.url, `select id from countries where code = 'EG'`);
    const ins = (effect: string, perm: string) =>
      query(
        db.url,
        `insert into user_permission_overrides (user_id, country_id, permission, effect)
         values ('${u!.id}', '${c!.id}', '${perm}', '${effect}')`,
      );
    await expect(ins('grant', 'p.grant')).resolves.toEqual([]);
    await expect(ins('revoke', 'p.revoke')).resolves.toEqual([]);
    await expect(ins('allow', 'p.bad')).rejects.toThrow(/check constraint|user_permission_overrides_effect_check/);
  });

  it('seeds countries with expected values', async () => {
    await migrate(db.url);
    const rows = await query(
      db.url,
      `select code, time_zone, currency, phone_code from countries order by code`,
    );
    expect(rows).toEqual([
      { code: 'EG', time_zone: 'Africa/Cairo', currency: 'EGP', phone_code: '+20' },
      { code: 'GZ', time_zone: 'Asia/Gaza', currency: 'ILS', phone_code: '+970' },
      { code: 'WB', time_zone: 'Asia/Hebron', currency: 'ILS', phone_code: '+970' },
    ]);
  });

  it('0088 adds the program fit settings off by default and switches them on once for orphan sponsorship and general cash', async () => {
    const fresh = await startTestDb();
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    try {
      await bootstrapMasterRoles(fresh.url);
      cpSync(join(here, 'migrations'), dir, { recursive: true, filter: (f) => !/[\\/]0(08[8-9]|09\d|1\d\d)_/.test(f) });
      await migrate(fresh.url, dir);
      await query(fresh.url, `insert into programs (code, name_ar, name_en) values
        ('orph', 'x', 'Orphans'), ('kafala', 'كفالة الأيتام', 'Kafala'), ('os_gz', 'ب', 'Orphan Sponsorship · Gaza'),
        ('cash', 'x', 'Cash'), ('gc_gz', 'ب', 'General Cash Assistance · Gaza'), ('nq', 'مساعدة نقدية طارئة', 'Emergency'),
        ('food', 'طرود غذائية', 'Food parcels'), ('orphanage', 'ترميم', 'Orphanage repairs')`);
      await migrate(fresh.url);
      const rows = await query<{ code: string; choose_children: boolean; extra_cash_details: boolean }>(fresh.url,
        `select code, choose_children, extra_cash_details from programs
         where code in ('orph', 'kafala', 'os_gz', 'cash', 'gc_gz', 'nq', 'food', 'orphanage') order by code`); // not the ones 0123 adds
      expect(rows).toEqual([
        { code: 'cash', choose_children: false, extra_cash_details: true },
        { code: 'food', choose_children: false, extra_cash_details: false },
        { code: 'gc_gz', choose_children: false, extra_cash_details: true },
        { code: 'kafala', choose_children: true, extra_cash_details: false },
        { code: 'nq', choose_children: false, extra_cash_details: true },
        { code: 'orph', choose_children: true, extra_cash_details: false },
        { code: 'orphanage', choose_children: false, extra_cash_details: false },
        { code: 'os_gz', choose_children: true, extra_cash_details: false },
      ]);
      await query(fresh.url, `insert into programs (code, name_ar, name_en) values ('orphan', 'x', 'Orphan Sponsorship')`);
      expect(await query(fresh.url, `select choose_children from programs where code = 'orphan'`)).toEqual([{ choose_children: false }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await fresh.stop();
    }
  });

  it('Phase 3a money tables force RLS and carry the audit trigger', async () => {
    await migrate(db.url);
    const tables = ['assistance_events', 'event_resolutions', 'ledger_accounts', 'ledger_entries', 'ledger_journals', 'reversal_requests'];
    const rows = await query<{ relname: string; rls: boolean; force: boolean; audited: boolean }>(
      db.url,
      `select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
              exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in (${tables.map((t) => `'${t}'`).join(',')}) order by c.relname`,
    );
    expect(rows).toEqual(tables.map((relname) => ({ relname, rls: true, force: true, audited: true })));
  });

  it('Phase 3b locations and partners force RLS and carry the audit trigger', async () => {
    await migrate(db.url);
    const tables = ['locations', 'partner_documents', 'partners', 'program_partners'];
    const rows = await query<{ relname: string; rls: boolean; force: boolean; audited: boolean }>(
      db.url,
      `select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
              exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in (${tables.map((t) => `'${t}'`).join(',')}) order by c.relname`,
    );
    expect(rows).toEqual(tables.map((relname) => ({ relname, rls: true, force: true, audited: true })));
  });

  it('Phase 3b distributions force RLS and carry the audit trigger', async () => {
    await migrate(db.url);
    const tables = ['distribution_allocations', 'distribution_funding', 'distribution_items', 'distribution_recipients', 'distribution_staff', 'distribution_stations', 'distributions', 'signed_sheets'];
    const rows = await query<{ relname: string; rls: boolean; force: boolean; audited: boolean }>(
      db.url,
      `select c.relname, c.relrowsecurity rls, c.relforcerowsecurity force,
              exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'audit_row') audited
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in (${tables.map((t) => `'${t}'`).join(',')}) order by c.relname`,
    );
    expect(rows).toEqual(tables.map((relname) => ({ relname, rls: true, force: true, audited: true })));
  });

  it('migrates a database where the app_* roles already exist', async () => {
    const other = await startTestDb();
    try {
      for (const r of ['app_owner', 'app_migrator', 'app_api', 'app_worker', 'app_hooks', 'app_public']) {
        await query(other.url, `create role ${r} nologin`);
      }
      await bootstrapMasterRoles(other.url);
      await expect(migrate(other.url)).resolves.toBeUndefined();
      const bypass = await query(other.url, `select rolname from pg_roles where rolname like 'app\\_%' and rolbypassrls`);
      expect(bypass).toEqual([]);
    } finally {
      await other.stop();
    }
  });
});
