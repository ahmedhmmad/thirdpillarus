import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runMisuseCheck } from './misuse-check';

/** The counting itself is tested in db/misuse-alerts.test.ts. */
describe('misuse check job', () => {
  let tdb: TestDb;
  const NOW = new Date('2026-11-10T12:30:00Z');
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  beforeAll(async () => { tdb = await startTestDb(); await tdb.migrate(); });
  afterAll(() => tdb?.stop());

  it('queues one email per other System Admin with the staff name and a link, no family; deletes old openings; logs counts only', async () => {
    const gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
    const user = async (name: string, role: string) => {
      const id = (await admin(`insert into users (email, name_en) values ($1, $2) returning id`, [`${name}@example.org`, name]))[0].id as string;
      await admin(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, $3)`, [id, gz, role]);
      return id;
    };
    const busy = await user('Busy', 'system_admin');
    const others = [await user('First', 'system_admin'), await user('Second', 'system_admin')];
    const fams = (await admin(`insert into households (country_id, status, intake_source, preferred_language, ref_code) select $1, 'active', 'staff', 'ar', 'TP-GZ-J' || g from generate_series(1, 62) g returning id`, [gz])).map((r) => r.id);
    const open = (ids: string[], at: string) => admin(
      `insert into record_opens (user_id, household_id, country_id, hour, opened_at) select $1, f, $2, date_trunc('hour', $3::timestamptz, 'UTC'), $3 from unnest($4::uuid[]) f`, [busy, gz, at, ids]);
    await open(fams.slice(0, 61), NOW.toISOString());
    await open(fams.slice(61), '2026-01-01T10:00:00Z');

    const logs: Record<string, unknown>[] = [];
    const sent: string[] = [];
    const deps = { db: tdb.asRole('app_worker'), now: () => NOW, baseUrl: 'https://app.example', log: (l: Record<string, unknown>) => void logs.push(l), enqueueEmail: async (id: string) => void sent.push(id) };
    expect(await runMisuseCheck(deps)).toEqual({ alerts: 1, emails: 2, purged: 1 });
    expect(logs).toEqual([{ event: 'audit.misuse_check', alerts: 1, emails: 2, purged: 1 }]);
    const alert = (await admin(`select id from misuse_alerts`))[0].id;
    const mails = await admin(`select id, recipient_user_id, vars from outbox_messages`);
    expect(mails.map((m) => m.id).sort()).toEqual([...sent].sort());
    expect(mails.map((m) => m.recipient_user_id).sort()).toEqual([...others].sort());
    for (const m of mails) expect(m.vars).toEqual({ actorName: 'Busy', link: `https://app.example/audit?tab=alerts&alert=${alert}` });

    expect(await runMisuseCheck(deps)).toEqual({ alerts: 0, emails: 0, purged: 0 });
    expect(sent).toHaveLength(2);
  });
});
