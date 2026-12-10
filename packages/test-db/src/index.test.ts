import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { startTestDb, type DbRole } from './index';

describe('startTestDb', () => {
  let db: Awaited<ReturnType<typeof startTestDb>>;
  beforeAll(async () => {
    db = await startTestDb();
  });
  afterAll(async () => {
    await db.stop();
  });

  it('runs migrations and connects as app_api', async () => {
    await db.migrate();
    const k = db.asRole('app_api', ['11111111-1111-1111-1111-111111111111'], '22222222-2222-2222-2222-222222222222');
    try {
      const who = await sql<{ current_user: string; c: string; u: string }>`
        select current_user, current_setting('app.country_ids') as c, current_setting('app.user_id') as u`.execute(k);
      expect(who.rows[0]?.current_user).toBe('app_api');
      expect(who.rows[0]?.c).toBe('11111111-1111-1111-1111-111111111111');
      expect(who.rows[0]?.u).toBe('22222222-2222-2222-2222-222222222222');
    } finally {
      await k.destroy();
    }
  });

  it.each(['app_api', 'app_worker', 'app_hooks', 'app_public', 'app_migrator'] as DbRole[])(
    'asRole works for %s',
    async (role) => {
      await db.migrate();
      const k = db.asRole(role, [], '');
      try {
        const who = await sql<{ current_user: string }>`select current_user`.execute(k);
        expect(who.rows[0]?.current_user).toBe(role);
      } finally {
        await k.destroy();
      }
    },
  );
});
