import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { runOutsideAidReviewNightly } from './outside-aid-review-nightly';

describe('outside aid review nightly', () => {
  let tdb: TestDb;
  let gz: string;
  const admin = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  const household = async (o: { approvedAt?: string | null; reviewedOn?: string | null; status?: string; createdAt?: string }) =>
    (await admin(
      `insert into households (country_id, status, intake_source, preferred_language, approved_at, outside_aid_reviewed_on, created_at) values ($1,$2,'staff','ar',$3,$4,coalesce($5::timestamptz, now())) returning id`,
      [gz, o.status ?? 'active', o.approvedAt ?? null, o.reviewedOn ?? null, o.createdAt ?? null]))[0].id as string;
  const open = async (id: string) => (await admin(`select count(*)::int as n from review_items where household_id = $1 and kind = 'outside_aid' and status = 'open'`, [id]))[0].n as number;
  const run = (at: string) => runOutsideAidReviewNightly(tdb.asRole('app_worker'), () => undefined, new Date(at));

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    gz = (await admin(`select id from countries where code = 'GZ'`))[0].id;
  });
  afterAll(() => tdb?.stop());

  it('opens one item 30 days before the 12 months are over, counted from the last review, then from approval, then from the import', async () => {
    const byReview = await household({ approvedAt: '2020-01-01T10:00:00Z', reviewedOn: '2026-06-15' });
    const byApproval = await household({ approvedAt: '2026-06-15T10:00:00Z' });
    const imported = await household({ status: 'active_imported', createdAt: '2026-06-15T10:00:00Z' });
    const pending = await household({ status: 'pending_review', createdAt: '2020-01-01T10:00:00Z' });
    // due 15 Jun 2027, so it opens on 16 May 2027
    expect(await run('2027-05-15T10:00:00Z')).toEqual({ opened: 0 });
    expect(await run('2027-05-16T10:00:00Z')).toEqual({ opened: 3 });
    expect(await run('2027-05-17T10:00:00Z')).toEqual({ opened: 0 });
    expect(await Promise.all([byReview, byApproval, imported, pending].map(open))).toEqual([1, 1, 1, 0]);
  });

  it('the country decides the day: late evening in UTC is already tomorrow in Gaza', async () => {
    const id = await household({ reviewedOn: '2026-08-15' }); // opens on 16 Jul 2027
    await run('2027-07-15T20:00:00Z');
    expect(await open(id)).toBe(0);
    await run('2027-07-15T22:30:00Z');
    expect(await open(id)).toBe(1);
  });

  it('after a review the next item is 12 months later', async () => {
    const id = await household({ reviewedOn: '2025-01-10' });
    await run('2027-08-01T10:00:00Z');
    await admin(`update review_items set status = 'done', decided_at = now() where household_id = $1`, [id]);
    await admin(`update households set outside_aid_reviewed_on = '2027-08-01' where id = $1`, [id]);
    await run('2028-07-01T10:00:00Z');
    expect(await open(id)).toBe(0);
    await run('2028-07-02T10:00:00Z');
    expect(await open(id)).toBe(1);
  });

  it('the worker reads no table', async () => {
    await expect(sql`select * from households`.execute(tdb.asRole('app_worker'))).rejects.toThrow(/permission denied/i);
  });
});
