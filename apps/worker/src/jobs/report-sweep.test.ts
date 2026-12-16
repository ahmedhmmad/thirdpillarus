import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDb, type TestDb } from '@bms/test-db';
import { REPORT_PDF_QUEUE } from '@bms/shared';
import type { PgBoss } from 'pg-boss';
import { createBoss, startBoss } from '../boss';
import { runReportSweep } from './report-sweep';
import { exportRow, makeAdmin, seedExport, seedRequester, type Admin } from './report-export-fixtures';
import { dashboardData } from '../pdf/pdf-fixtures';

describe('report sweep', () => {
  let tdb: TestDb;
  let boss: PgBoss;
  let admin: Admin;
  let eg: string;
  const logs: Record<string, unknown>[] = [];
  const NOW = () => new Date();
  const sweep = () => runReportSweep({ db: tdb.asRole('app_worker'), boss, now: NOW, log: (l) => void logs.push(l) });
  const mk = (over: Record<string, unknown>) => seedExport(admin, eg, dashboardData(), over);
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const jobsFor = async (id: string) => (await admin(`select id, state from pgboss.job where name = $1 and data->>'exportId' = $2`, [REPORT_PDF_QUEUE, id]));

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    boss = createBoss(tdb.url);
    await startBoss(boss, tdb.url);
    admin = makeAdmin(tdb.url);
    eg = await seedRequester(admin);
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await tdb?.stop();
  });
  beforeEach(async () => {
    logs.length = 0;
    await admin(`delete from report_exports`);
    await admin(`delete from pgboss.job where name = $1`, [REPORT_PDF_QUEUE]);
  });

  it('puts a running export with a 4-minute-old heartbeat back in the queue with a new job', async () => {
    const id = await mk({ status: 'running', attempt_count: 1, heartbeat_at: minutesAgo(4), last_attempt_at: minutesAgo(5) });
    const r = await sweep();
    expect(r.requeued).toBe(1);
    const row = await exportRow(admin, id);
    expect(row).toMatchObject({ status: 'queued', heartbeat_at: null, attempt_count: 1 });
    expect(row.job_id).toBeTruthy();
    const jobs = await jobsFor(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(row.job_id);
    expect(jobs[0]!.state).toBe('created');
  });

  it('fails a running export that already used 3 attempts', async () => {
    const id = await mk({ status: 'running', attempt_count: 3, heartbeat_at: minutesAgo(4), last_attempt_at: minutesAgo(5) });
    const r = await sweep();
    expect(r.failed).toBe(1);
    expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'pdf_failed' });
    expect(await jobsFor(id)).toHaveLength(0);
  });

  it('leaves a running export with a fresh heartbeat alone', async () => {
    const id = await mk({ status: 'running', attempt_count: 1, heartbeat_at: minutesAgo(1), last_attempt_at: minutesAgo(1) });
    const r = await sweep();
    expect(r).toMatchObject({ requeued: 0, resent: 0, failed: 0 });
    expect(await exportRow(admin, id)).toMatchObject({ status: 'running', attempt_count: 1 });
  });

  it('leaves a queued export whose job is alive (created or retry) alone', async () => {
    const live = [];
    for (const state of ['created', 'retry']) {
      const jobId = (await boss.send(REPORT_PDF_QUEUE, { exportId: 'x' }))!;
      if (state === 'retry') await admin(`update pgboss.job set state = 'retry', start_after = now() + interval '1 hour' where id = $1`, [jobId]);
      live.push(await mk({ status: 'queued', job_id: jobId, last_attempt_at: minutesAgo(11) }));
    }
    const r = await sweep();
    expect(r).toMatchObject({ resent: 0, failed: 0 });
    for (const id of live) expect((await exportRow(admin, id)).status).toBe('queued');
  });

  it('sends one new job for a queued export whose job is missing or completed, and not again within 10 minutes', async () => {
    const done = (await boss.send(REPORT_PDF_QUEUE, { exportId: 'x' }))!;
    await admin(`update pgboss.job set state = 'completed', completed_on = now() where id = $1`, [done]);
    const a = await mk({ status: 'queued', job_id: done, last_attempt_at: minutesAgo(11) });
    const b = await mk({ status: 'queued', job_id: '00000000-0000-4000-8000-00000000dead', last_attempt_at: minutesAgo(11) });
    const c = await mk({ status: 'queued', job_id: null, last_attempt_at: minutesAgo(3) });
    const r = await sweep();
    expect(r.resent).toBe(3);
    for (const [id, old] of [[a, done], [b, '00000000-0000-4000-8000-00000000dead'], [c, null]] as const) {
      const row = await exportRow(admin, id);
      expect(row.job_id).toBeTruthy();
      expect(row.job_id).not.toBe(old);
      expect(await jobsFor(id)).toHaveLength(1);
    }
    const again = await sweep();
    expect(again.resent).toBe(0);
    for (const id of [a, b, c]) expect(await jobsFor(id)).toHaveLength(1);
  });

  it('fails a queued export after 60 minutes', async () => {
    const id = await mk({ status: 'queued', last_attempt_at: minutesAgo(1) });
    await admin(`update report_exports set created_at = now() - interval '61 minutes' where id = $1`, [id]);
    const r = await sweep();
    expect(r.failed).toBe(1);
    expect(await exportRow(admin, id)).toMatchObject({ status: 'failed', error: 'pdf_failed' });
  });

  it('empties report_data of an export older than 7 days and keeps its other columns', async () => {
    const old = await mk({ status: 'queued' });
    await admin(`update report_exports set status = 'running' where id = $1`, [old]);
    await admin(`update report_exports set status = 'done', s3_key = 'exports/x-1.pdf', size_bytes = 10, finished_at = now() - interval '8 days', expires_at = now() - interval '1 day', created_at = now() - interval '8 days' where id = $1`, [old]);
    const fresh = await mk({ status: 'queued', last_attempt_at: minutesAgo(1) });
    const r = await sweep();
    expect(r.purged).toBe(1);
    expect(await exportRow(admin, old)).toMatchObject({ status: 'done', s3_key: 'exports/x-1.pdf', size_bytes: 10, file_name: 'x.pdf', report_data: null });
    expect((await exportRow(admin, fresh)).report_data).not.toBeNull();
  });

  it('counts a row that errors, logs only the count, and still handles the others', async () => {
    const bad = await mk({ status: 'queued', job_id: null, last_attempt_at: minutesAgo(3) });
    const old = await mk({ status: 'queued', last_attempt_at: minutesAgo(1) });
    await admin(`update report_exports set created_at = now() - interval '61 minutes' where id = $1`, [old]);
    const failing = { send: async () => { throw new Error(`boom ${bad}`); }, getJobById: boss.getJobById.bind(boss) } as unknown as PgBoss;
    const r = await runReportSweep({ db: tdb.asRole('app_worker'), boss: failing, now: NOW, log: (l) => void logs.push(l) });
    expect(r).toMatchObject({ resent: 0, failed: 1, errors: 1 });
    expect(await exportRow(admin, old)).toMatchObject({ status: 'failed' });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 'reporting.sweep', errors: 1 });
    expect(JSON.stringify(logs)).not.toContain(bad);
    expect(logs[0]).not.toHaveProperty('alert');
  });

  it('logs one line with the counts and no data', async () => {
    await mk({ status: 'running', attempt_count: 1, heartbeat_at: minutesAgo(4), last_attempt_at: minutesAgo(5) });
    await sweep();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 'reporting.sweep', requeued: 1, resent: 0, failed: 0, purged: 0, pruned: 0, errors: 0 });
    expect(logs[0]).not.toHaveProperty('alert');
  });
});
