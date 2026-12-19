import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runInvitationExpiry } from './invitation-expiry';

describe('invitation expiry', () => {
  let tdb: TestDb;
  let gz: string;
  let seq = 0;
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

  const invitation = async (status: string, expires: string): Promise<string> => {
    const n = ++seq;
    const phone = (await admin(`insert into phone_numbers (e164) values ($1) returning id`, [`+97059900${String(n).padStart(4, '0')}`]))[0].id;
    return (await admin(
      `insert into invitations (country_id, name, phone_number_id, language, token_hash, status, expires_at, cancel_reason, sent_by)
       values ($1, 'Guest', $2, 'ar', sha256($3::bytea), $4, now() + $5::interval, $6, (select id from users where is_system)) returning id`,
      [gz, phone, `tok-${n}`, status, expires, status === 'cancelled' ? 'test' : null]))[0].id;
  };
  const statusOf = async (id: string): Promise<string> => (await admin(`select status from invitations where id = $1`, [id]))[0].status;

  it('expires every invitation still waiting for the family past its date, and leaves finished, cancelled and valid ones', async () => {
    const waiting = await Promise.all(['queued', 'sent', 'delivered', 'failed', 'opened', 'started'].map((s) => invitation(s, '-1 minute')));
    const submitted = await invitation('submitted', '-5 days');
    const cancelled = await invitation('cancelled', '-5 days');
    const valid = await invitation('opened', '3 days');
    const logs: Record<string, unknown>[] = [];
    const r = await runInvitationExpiry(tdb.asRole('app_worker'), (l) => void logs.push(l));
    expect(r).toEqual({ invitations: 6 });
    expect(logs).toEqual([{ event: 'invitations.expiry', invitations: 6 }]);
    for (const id of waiting) expect(await statusOf(id)).toBe('expired');
    expect(await statusOf(submitted)).toBe('submitted');
    expect(await statusOf(cancelled)).toBe('cancelled');
    expect(await statusOf(valid)).toBe('opened');
    expect((await runInvitationExpiry(tdb.asRole('app_worker'), () => undefined)).invitations).toBe(0);
  });
});
