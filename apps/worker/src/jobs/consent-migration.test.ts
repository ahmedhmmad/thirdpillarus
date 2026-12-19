import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runConsentMigration } from './consent-migration';

describe('consent migration job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let user: string;
  let seq = 0;
  const logs: Array<Record<string, unknown>> = [];

  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  /** A GZ household with one person on an own number, registered before the cutoff. */
  async function beneficiary() {
    seq += 1;
    const hh = (await admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]))[0]!.id;
    const p = (await admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, created_at) values ($1,$2,'head',$3,'1985-01-01','2026-01-01') returning id`, [gz, hh, `W-${seq}`]))[0]!.id;
    const ph = (await admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97059900${String(seq).padStart(4, '0')}`]))[0]!.id;
    await admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role, created_at) values ($1,$2,$3,'own','2026-01-01')`, [gz, p, ph]);
    return p;
  }
  /** A dry-run batch whose hash is the plan's hash now; `authorized` sets the run request. */
  async function batch(authorized: boolean) {
    const id = (await admin<{ id: string }>(`insert into consent_migration_batches (country_id, label, cutoff_at, scope, evidence) values ($1,'t','2026-06-02T00:00:00Z','{}','{"date":"2026-05-01"}') returning id`, [gz]))[0]!.id;
    await admin(`update consent_migration_batches set dry_run_hash = app.consent_migration_hash(id) where id = $1`, [id]);
    if (authorized) await admin(`update consent_migration_batches set run_requested_at = now(), run_requested_by = $2 where id = $1`, [id, user]);
    return id;
  }
  const events = (batchId: string) => admin<{ n: string }>(`select count(*) n from messaging_consents where batch_id = $1`, [batchId]).then((r) => Number(r[0]!.n));

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker'); // no country session, as in production
    gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
    user = (await admin<{ id: string }>(`insert into users (email, name_en, cognito_sub) values ('cm@example.org', 'Admin', 'cm-sub') returning id`))[0]!.id;
  });
  afterAll(async () => {
    await tdb.stop();
  });

  it('refuses a batch nobody authorized, and a batch that does not exist', async () => {
    await beneficiary();
    const id = await batch(false);
    await expect(runConsentMigration({ db, log: () => undefined }, id)).rejects.toThrow(/consent_migration_not_authorized/);
    expect(await events(id)).toBe(0);
    await expect(runConsentMigration({ db, log: () => undefined }, '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/not found/);
  });

  it('applies an authorized batch once, logs counts only, and a retry adds nothing', async () => {
    const p = await beneficiary();
    const id = await batch(true);
    const first = await runConsentMigration({ db, log: (l) => logs.push(l) }, id);
    expect(first.events).toBeGreaterThanOrEqual(1);
    expect(await events(id)).toBe(first.events);
    expect(logs).toEqual([{ event: 'consent.migration', batchId: id, events: first.events, exceptions: 0 }]);
    const row = (await admin<{ status: string; applied_by: string; consented_on: string }>(
      `select b.status, b.applied_by, (select min(consented_on)::text from messaging_consents where batch_id = b.id) consented_on from consent_migration_batches b where id = $1`, [id]))[0]!;
    expect(row).toMatchObject({ status: 'applied', applied_by: user, consented_on: '2026-05-01' });
    expect(await runConsentMigration({ db, log: () => undefined }, id)).toEqual({ events: 0, exceptions: 0 });
    expect(await events(id)).toBe(first.events);
    expect((await admin(`select 1 from messaging_consents where person_id = $1 and source = 'legacy_consent'`, [p])).length).toBe(1);
  });

  it('refuses when the data changed since the dry run (dry_run_stale) and writes nothing', async () => {
    await beneficiary();
    const id = await batch(true);
    await beneficiary(); // someone else was registered before the cutoff after the dry run
    await expect(runConsentMigration({ db, log: () => undefined }, id)).rejects.toThrow(/dry_run_stale/);
    expect(await events(id)).toBe(0);
    expect((await admin<{ status: string }>(`select status from consent_migration_batches where id = $1`, [id]))[0]!.status).toBe('dry_run');
  });

  it('a second batch of the same cutoff grants nothing more (idempotent per person, contact and cutoff)', async () => {
    // two people are still ungranted: the two of the stale batch (the earlier ones were granted by the applied batch)
    const id = await batch(true);
    expect(await runConsentMigration({ db, log: () => undefined }, id)).toEqual({ events: 2, exceptions: 0 });
    const again = await batch(true);
    expect(await runConsentMigration({ db, log: () => undefined }, again)).toEqual({ events: 0, exceptions: 0 });
  });
});
