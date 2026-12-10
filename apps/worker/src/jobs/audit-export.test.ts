import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';
import { exportAuditDay, MemoryObjectStore } from './audit-export';

async function admin(url: string, text: string, params: unknown[] = []): Promise<void> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(text, params);
  } finally {
    await c.end();
  }
}

describe('audit export', () => {
  let tdb: TestDb;
  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    for (const [at, n] of [['2026-03-01T10:00:00Z', 'd1a'], ['2026-03-01T23:59:59Z', 'd1b'], ['2026-03-02T00:00:00Z', 'd2a']]) {
      await admin(tdb.url, `insert into audit_log (at, action, kind, reason) values ($1, 'business', 'business', $2)`, [at, n]);
    }
  });
  afterAll(async () => {
    await tdb.stop();
  });

  it('export chains hashes', async () => {
    const s3 = new MemoryObjectStore();
    const db = tdb.asRole('app_worker');
    const d1 = await exportAuditDay({ db, s3, date: '2026-03-01' });
    const d2 = await exportAuditDay({ db, s3, date: '2026-03-02' });

    expect(d1.key).toBe('audit/2026-03-01.jsonl.gz');
    const f1 = (await s3.get(d1.key))!;
    const f2 = (await s3.get(d2.key))!;
    expect(createHash('sha256').update(f1).digest('hex')).toBe(d1.sha256);

    const l1 = gunzipSync(f1).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    const l2 = gunzipSync(f2).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(l1[0]).toEqual({ prev_sha256: null }); // genesis
    expect(l1.slice(1).map((r) => r.reason)).toEqual(['d1a', 'd1b']);
    expect(l2[0]).toEqual({ prev_sha256: createHash('sha256').update(f1).digest('hex') });
    expect(l2.slice(1).map((r) => r.reason)).toEqual(['d2a']);
  });

  it('re-running a day does not overwrite the existing file', async () => {
    const s3 = new MemoryObjectStore();
    const db = tdb.asRole('app_worker');
    const a = await exportAuditDay({ db, s3, date: '2026-03-01' });
    const b = await exportAuditDay({ db, s3, date: '2026-03-01' });
    expect(b).toEqual(a);
    expect(s3.putCount).toBe(1);
  });

  it('backfills a skipped day so the chain stays continuous', async () => {
    const s3 = new MemoryObjectStore();
    const db = tdb.asRole('app_worker');
    const d1 = await exportAuditDay({ db, s3, date: '2026-03-01' });
    const d3 = await exportAuditDay({ db, s3, date: '2026-03-03' });
    const f2 = await s3.get('audit/2026-03-02.jsonl.gz');
    expect(f2).not.toBeNull();
    const first = (f: Buffer) => JSON.parse(gunzipSync(f).toString('utf8').split('\n')[0]!);
    expect(first(f2!)).toEqual({ prev_sha256: d1.sha256 });
    expect(first((await s3.get(d3.key))!)).toEqual({ prev_sha256: createHash('sha256').update(f2!).digest('hex') });
  });

  it('app_worker cannot insert, update or delete audit_log', async () => {
    const db = tdb.asRole('app_worker');
    await expect(sql`insert into audit_log (action, kind) values ('x', 'row')`.execute(db)).rejects.toThrow(/permission denied/i);
    await expect(sql`update audit_log set reason = 'x'`.execute(db)).rejects.toThrow(/permission denied/i);
    await expect(sql`delete from audit_log`.execute(db)).rejects.toThrow(/permission denied/i);
  });
});
