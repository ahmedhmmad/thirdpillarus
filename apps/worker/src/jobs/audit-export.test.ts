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
    expect(l1[0]).toMatchObject({ prev_sha256: null }); // genesis
    // the first file also holds what the migrations logged
    expect(l1.slice(1).filter((r) => r.kind === 'business').map((r) => r.reason)).toEqual(['d1a', 'd1b']);
    expect(l2[0]).toMatchObject({ prev_sha256: createHash('sha256').update(f1).digest('hex') });
    expect(BigInt(l2[0].max_id)).toBeGreaterThan(BigInt(l1[0].max_id));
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
    expect(first(f2!)).toMatchObject({ prev_sha256: d1.sha256 });
    expect(first((await s3.get(d3.key))!)).toMatchObject({ prev_sha256: createHash('sha256').update(f2!).digest('hex') });
  });

  it('a row stamped with day D but committed after the D export is exported with D+1, not lost', async () => {
    const s3 = new MemoryObjectStore();
    const db = tdb.asRole('app_worker');
    const reasons = async (key: string) =>
      gunzipSync((await s3.get(key))!).toString('utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l).reason);
    await admin(tdb.url, `insert into audit_log (at, action, kind, reason) values ('2026-04-10T12:00:00Z', 'business', 'business', 'before-export')`);
    const d1 = await exportAuditDay({ db, s3, date: '2026-04-10' });
    // Transaction began on the 10th, committed only after that day's export ran.
    await admin(tdb.url, `insert into audit_log (at, action, kind, reason) values ('2026-04-10T23:59:59Z', 'business', 'business', 'straddler')`);
    await admin(tdb.url, `insert into audit_log (at, action, kind, reason) values ('2026-04-11T01:00:00Z', 'business', 'business', 'next-day')`);
    const d2 = await exportAuditDay({ db, s3, date: '2026-04-11' });
    expect(await reasons(d1.key)).toContain('before-export');
    expect(await reasons(d1.key)).not.toContain('straddler');
    expect(await reasons(d2.key)).toEqual(['straddler', 'next-day']);
    // Nothing is exported twice either (by id: the rows the migrations logged have no reason).
    const ids = async (key: string) =>
      gunzipSync((await s3.get(key))!).toString('utf8').trim().split('\n').slice(1).map((l) => String(JSON.parse(l).id));
    const all = [...(await ids(d1.key)), ...(await ids(d2.key))];
    expect(all).not.toContain('undefined');
    expect(new Set(all).size).toBe(all.length);
  });

  it('app_worker cannot insert, update or delete audit_log', async () => {
    const db = tdb.asRole('app_worker');
    await expect(sql`insert into audit_log (action, kind) values ('x', 'row')`.execute(db)).rejects.toThrow(/permission denied/i);
    await expect(sql`update audit_log set reason = 'x'`.execute(db)).rejects.toThrow(/permission denied/i);
    await expect(sql`delete from audit_log`.execute(db)).rejects.toThrow(/permission denied/i);
  });
});
