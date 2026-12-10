import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { createBoss, startBoss, watchFailedJobs } from './boss';
import type { PgBoss } from 'pg-boss';

describe('jobs.failed-watch', () => {
  let tdb: TestDb;
  let boss: PgBoss;
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    boss = createBoss(tdb.url);
    await startBoss(boss, tdb.url);
  });
  afterAll(async () => {
    await boss.stop({ graceful: false });
    await tdb.stop();
  });

  it('a job that fails after its last retry alerts exactly once', async () => {
    await boss.createQueue('test.fail', { retryLimit: 0 });
    await boss.work('test.fail', { pollingIntervalSeconds: 0.5 }, async () => {
      throw new Error('boom');
    });
    const id = await boss.send('test.fail', {});
    for (let i = 0; i < 60; i++) {
      const r = await admin<{ state: string }>(`select state from pgboss.job where id = $1`, [id]);
      if (r[0]?.state === 'failed') break;
      await new Promise((res) => setTimeout(res, 500));
    }
    const logged: Record<string, unknown>[] = [];
    const logger = { error: (e: Record<string, unknown>) => void logged.push(e) };
    expect(await watchFailedJobs(boss, ['test.fail'], logger)).toBe(1);
    expect(logged).toEqual([{ alert: 'job_failed', queue: 'test.fail', jobId: id }]);
    expect(await watchFailedJobs(boss, ['test.fail'], logger)).toBe(0); // no duplicate
    expect(logged).toHaveLength(1);
  });
});
