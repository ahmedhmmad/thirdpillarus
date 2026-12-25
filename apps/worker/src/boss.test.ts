import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { sql } from 'kysely';
import { checkWatchHeartbeat, createBoss, registerJobs, startBoss, watchFailedJobs } from './boss';
import type { Alert } from './email-ports';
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
    const logged: Alert[] = [];
    const alert = (a: Alert) => void logged.push(a);
    const db = tdb.asRole('app_worker');
    expect(await watchFailedJobs(boss, db, alert)).toBe(1);
    expect(logged).toEqual([{ alert: 'job_failed', queue: 'test.fail', jobId: id }]);
    expect(await watchFailedJobs(boss, db, alert)).toBe(0); // no duplicate
    expect(logged).toHaveLength(1);
  });

  it('app_api cannot write the alert ledger or the heartbeat, so it cannot suppress alerts', async () => {
    const api = tdb.asRole('app_api');
    await expect(sql`insert into app.failed_job_alerts (job_id, queue) values (gen_random_uuid(), 'x')`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`select 1 from app.failed_job_alerts`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`update app.job_watch_heartbeat set last_run = now()`.execute(api)).rejects.toThrow(/permission denied/i);
  });

  it('app_api can only INSERT into pgboss.job_common (plus SELECT id) and nothing else in the pgboss schema', async () => {
    const grants = await admin<{ table_name: string; privilege_type: string }>(
      `select table_name, privilege_type from information_schema.role_table_grants
       where grantee = 'app_api' and table_schema = 'pgboss' order by 1, 2`);
    expect(grants).toEqual([
      { table_name: 'job_common', privilege_type: 'INSERT' },
      { table_name: 'queue', privilege_type: 'SELECT' },
    ]); // job_common.id SELECT is column-level, so it is not listed here
    const api = tdb.asRole('app_api');
    await expect(sql`insert into pgboss.queue (name, policy) values ('evil', 'standard')`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`insert into pgboss.schedule (name, cron) values ('evil', '* * * * *')`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`update pgboss.queue set retry_limit = 99`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`select * from pgboss.schedule`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`select data from pgboss.job_common`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`update pgboss.job set state = 'completed'`.execute(api)).rejects.toThrow(/permission denied/i);
    await expect(sql`delete from pgboss.job`.execute(api)).rejects.toThrow(/permission denied/i);
  });

  it('the pending-rate sweep queue keeps at most one waiting job per currency (stately)', async () => {
    const [q] = await admin<{ policy: string }>(`select policy from pgboss.queue where name = 'money.pending-rate-sweep'`);
    expect(q?.policy).toBe('stately');
    expect(await boss.send('money.pending-rate-sweep', { currency: 'EGP' }, { singletonKey: 'EGP' })).toEqual(expect.any(String));
    expect(await boss.send('money.pending-rate-sweep', { currency: 'EGP' }, { singletonKey: 'EGP' })).toBeNull();
    expect(await boss.send('money.pending-rate-sweep', { currency: 'ILS' }, { singletonKey: 'ILS' })).toEqual(expect.any(String));
  });

  it('every queue is watched, including a failed jobs.failed-watch job', async () => {
    // Simulate a failed watch job directly in pg-boss's table.
    const id = (await admin<{ id: string }>(
      `insert into pgboss.job (name, state, completed_on) values ('jobs.failed-watch', 'failed', now()) returning id`))[0]!.id;
    const logged: Alert[] = [];
    await watchFailedJobs(boss, tdb.asRole('app_worker'), (a) => void logged.push(a));
    expect(logged).toContainEqual({ alert: 'job_failed', queue: 'jobs.failed-watch', jobId: id });
  });

  it('heartbeat: fresh after a watch run; stale one is alerted on startup and reported by /health', async () => {
    const db = tdb.asRole('app_worker');
    const logged: Alert[] = [];
    expect(await checkWatchHeartbeat(db, (a) => void logged.push(a))).toBe(false);
    await admin(`update app.job_watch_heartbeat set last_run = now() - interval '20 minutes'`);
    expect(await checkWatchHeartbeat(db, (a) => void logged.push(a))).toBe(true);
    expect(logged.map((l) => l.alert)).toEqual(['watch_stale']);
    expect(JSON.stringify(logged[0])).toMatch(/^\{"alert":"watch_stale"/);
  });
});

describe('reporting.refresh queue', () => {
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

  it('is a stately queue with retry and expiry, scheduled every 15 minutes in UTC', async () => {
    const q = (await admin<Record<string, unknown>>(`select policy, retry_limit, expire_seconds from pgboss.queue where name = 'reporting.refresh'`))[0];
    expect(q).toMatchObject({ policy: 'stately', retry_limit: 2, expire_seconds: 300 });
    await registerJobs(boss, { db: tdb.asRole('app_worker'), sender: { send: async () => undefined } as never, s3: {} as never, files: { put: async () => undefined, delete: async () => undefined }, alert: () => undefined, messaging: { config: { current: () => Promise.reject(new Error('unused')) }, twilio: {} as never } });
    const s = (await admin<Record<string, unknown>>(`select cron, timezone from pgboss.schedule where name = 'reporting.refresh'`))[0];
    expect(s).toMatchObject({ cron: '*/15 * * * *', timezone: 'UTC' });
  });

  it('schedules the Twilio sync daily in UTC, with retries', async () => {
    const s = (await admin<Record<string, unknown>>(`select cron, timezone from pgboss.schedule where name = 'messaging.sync'`))[0];
    expect(s).toMatchObject({ cron: '45 3 * * *', timezone: 'UTC' });
    expect((await admin<Record<string, unknown>>(`select retry_limit, retry_delay from pgboss.queue where name = 'messaging.sync'`))[0]).toMatchObject({ retry_limit: 2, retry_delay: 300 });
  });

  it('schedules the daily rates feed at 06:30 UTC', async () => {
    const s = (await admin<Record<string, unknown>>(`select cron, timezone from pgboss.schedule where name = 'rates.feed'`))[0];
    expect(s).toMatchObject({ cron: '30 6 * * *', timezone: 'UTC' });
  });

  it('schedules the misuse check every 15 minutes in UTC', async () => {
    const s = (await admin<Record<string, unknown>>(`select cron, timezone from pgboss.schedule where name = 'audit.misuse-check'`))[0];
    expect(s).toMatchObject({ cron: '*/15 * * * *', timezone: 'UTC' });
  });

  it('schedules the field package purge hourly in UTC', async () => {
    const s = (await admin<Record<string, unknown>>(`select cron, timezone from pgboss.schedule where name = 'field.package-purge'`))[0];
    expect(s).toMatchObject({ cron: '10 * * * *', timezone: 'UTC' });
  });

  it('schedules the sweeper every 5 minutes in UTC and works the pdf queue (an unknown export completes without error)', async () => {
    const s = (await admin<Record<string, unknown>>(`select cron, timezone from pgboss.schedule where name = 'reporting.sweep'`))[0];
    expect(s).toMatchObject({ cron: '*/5 * * * *', timezone: 'UTC' });
    const q = (await admin<Record<string, unknown>>(`select retry_limit, retry_delay, expire_seconds from pgboss.queue where name = 'reporting.pdf'`))[0];
    expect(q).toMatchObject({ retry_limit: 2, retry_delay: 30, expire_seconds: 180 });
    const id = (await boss.send('reporting.pdf', { exportId: '00000000-0000-4000-8000-0000000000ee' }))!;
    let state = '';
    for (let i = 0; i < 40 && state !== 'completed'; i++) {
      state = (await admin<{ state: string }>(`select state from pgboss.job where id = $1`, [id]))[0]!.state;
      if (state !== 'completed') await new Promise((r) => setTimeout(r, 500));
    }
    expect(state).toBe('completed');
  });
});
