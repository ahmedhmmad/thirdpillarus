import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { startTestDb, type TestDb } from '@bms/test-db';

describe('app.normalize_name', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
  });
  afterAll(async () => {
    await db.stop();
  });

  const norm = async (t: string) => {
    const api = db.asRole('app_api');
    const r = await sql<{ n: string }>`select app.normalize_name(${t}) as n`.execute(api);
    return r.rows[0]!.n;
  };

  const pairs: [string, string][] = [
    ['أحمد', 'احمد'],
    ['عبد الله', 'عبدالله'],
    ['فاطمة', 'فاطمه'],
    ['مصطفى', 'مصطفي'],
    ['سُعَاد', 'سعاد'],
    ['محـــمد', 'محمد'],
    ['علی', 'علي'],
    ['الحسن', 'حسن'],
    ['Ahmad  ALI', 'ahmad ali'],
    ['أحمد عبدالله', 'احمد عبد  الله'],
    [' احمد  ', 'احمد'],
    [' الحسن ', 'حسن'],
  ];
  it.each(pairs)('%s equals %s', async (a, b) => {
    expect(await norm(a)).toBe(await norm(b));
  });

  it('different names stay different', async () => {
    expect(await norm('علي')).not.toBe(await norm('عل'));
  });

  it('keeps ال inside عبدالله', async () => {
    expect(await norm('عبد الله')).toBe('عبدالله');
  });

  it('is immutable and executable by app roles', async () => {
    const r = await sql<{ v: string }>`select provolatile as v from pg_proc where proname = 'normalize_name'`.execute(
      db.asRole('app_api'),
    );
    expect(r.rows[0]!.v).toBe('i');
    for (const role of ['app_worker', 'app_hooks', 'app_public', 'app_migrator'] as const) {
      const x = await sql<{ n: string }>`select app.normalize_name('أحمد') as n`.execute(db.asRole(role));
      expect(x.rows[0]!.n).toBe('احمد');
    }
  });
});
