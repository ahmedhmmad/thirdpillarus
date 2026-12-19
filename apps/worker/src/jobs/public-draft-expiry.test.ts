import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runPublicDraftExpiry } from './public-draft-expiry';

describe('public draft expiry', () => {
  let tdb: TestDb;
  let gz: string;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
  });
  afterAll(() => tdb?.stop());

  const draft = async (ago: string, submitted = false) =>
    (await admin(
      `insert into public_drafts (country_id, payload, last_saved_at, submit_key, submitted_at) values ($1,'{"answers":{}}'::jsonb, now() - $2::interval, $3, $4) returning id`,
      [gz, ago, submitted ? randomKey() : null, submitted ? new Date() : null]))[0].id as string;
  const randomKey = () => Math.random().toString(36).slice(2);

  it('deletes drafts 7 days past their last save, submitted or not, keeps the rest, and logs a count only', async () => {
    const old = await draft('7 days 1 hour');
    const oldSubmitted = await draft('8 days', true);
    const fresh = await draft('6 days 23 hours');
    const today = await draft('1 minute');
    const logs: Record<string, unknown>[] = [];
    const r = await runPublicDraftExpiry(tdb.asRole('app_worker'), (l) => void logs.push(l));
    expect(r).toEqual({ drafts: 2 });
    expect(logs).toEqual([{ event: 'public.draft_expiry', drafts: 2 }]);
    const left = (await admin(`select id from public_drafts`)).map((x) => x.id);
    expect(left).toEqual(expect.arrayContaining([fresh, today]));
    expect(left).not.toContain(old);
    expect(left).not.toContain(oldSubmitted);
  });

  it('an invitation that pointed at an expired draft stays valid: only the pointer is cleared', async () => {
    const d = await draft('9 days');
    const phone = (await admin(`insert into phone_numbers (e164) values ('+970599000111') returning id`))[0].id;
    const inv = (await admin(
      `insert into invitations (country_id, name, phone_number_id, language, token_hash, status, expires_at, draft_id, sent_by)
       values ($1,'Guest',$2,'ar', decode(repeat('ab', 32), 'hex'), 'started', now() + interval '20 days', $3, (select id from users where is_system)) returning id`,
      [gz, phone, d]))[0].id;
    await runPublicDraftExpiry(tdb.asRole('app_worker'), () => undefined);
    const row = (await admin(`select status, draft_id from invitations where id = $1`, [inv]))[0];
    expect(row).toEqual({ status: 'started', draft_id: null });
    expect((await admin(`select 1 from public_drafts where id = $1`, [d])).length).toBe(0);
  });

  it('the worker has no other way to touch drafts than the function (it can delete directly, never insert or update)', async () => {
    const w = tdb.asRole('app_worker');
    const { sql } = await import('kysely');
    await expect(sql`insert into public_drafts (country_id) values (${gz}::uuid)`.execute(w)).rejects.toThrow(/permission denied/i);
    await expect(sql`update public_drafts set payload = '{}'::jsonb`.execute(w)).rejects.toThrow(/permission denied/i);
  });
});
