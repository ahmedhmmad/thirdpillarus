import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { createBoss, startBoss } from '../../../../worker/src/boss';
import { bindDb, withTx, type RequestCtx } from '../../platform/tx';
import { createDb } from '../../platform/db';
import { EmailPolicyError, kyselyBossDb, NotifyService } from './notify.service';
import { PgBoss } from 'pg-boss';

describe('NotifyService.queueStaffEmail', () => {
  let tdb: TestDb;
  let apiDb: ReturnType<typeof createDb>;
  let adminBoss: PgBoss;
  let svc: NotifyService;
  const U = 'cccccccc-0000-0000-0000-0000000000a1';
  const ctx: RequestCtx = { userId: U, countryIds: [], requestId: 'r' };

  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const counts = async () => ({
    outbox: Number((await admin<{ n: string }>(`select count(*) n from outbox_messages`))[0]!.n),
    jobs: Number((await admin<{ n: string }>(`select count(*) n from pgboss.job where name = 'email.send'`))[0]!.n),
  });

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    await admin(`insert into users (id, email, name_en) values ($1, 'a@example.org', 'Alice')`, [U]);
    adminBoss = createBoss(tdb.url);
    await startBoss(adminBoss, tdb.url);
    apiDb = createDb({ url: tdb.url, role: 'app_api', max: 2 });
    bindDb(apiDb);
    svc = new NotifyService(new PgBoss({ db: kyselyBossDb(apiDb) }));
  });
  afterAll(async () => {
    await adminBoss.stop({ graceful: false });
    await apiDb.destroy();
    await tdb.stop();
  });

  const queue = (key: string, vars: object = { link: 'https://app.example.org/x' }) =>
    withTx(ctx, (tx) => svc.queueStaffEmail(tx, { userId: U, template: 'invite', vars, idempotencyKey: key }));

  it('queue + rollback leaves no row and no job', async () => {
    const before = await counts();
    await expect(
      withTx(ctx, async (tx) => {
        await svc.queueStaffEmail(tx, { userId: U, template: 'invite', vars: { link: 'https://a.example' }, idempotencyKey: 'rb-1' });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await counts()).toEqual(before);
  });

  it('commit leaves exactly one row and one job', async () => {
    const before = await counts();
    await queue('commit-1');
    expect(await counts()).toEqual({ outbox: before.outbox + 1, jobs: before.jobs + 1 });
  });

  it('same idempotency key queued twice sends once', async () => {
    const before = await counts();
    await queue('dup-1');
    await queue('dup-1');
    expect(await counts()).toEqual({ outbox: before.outbox + 1, jobs: before.jobs + 1 });
  });

  it('template with a non-allowlisted var is refused before inserting', async () => {
    const before = await counts();
    for (const bad of [{ beneficiaryName: 'X' }, { zakatStatus: 'eligible' }, { link: 'https://a.example', householdName: 'Y' }]) {
      await expect(queue(`bad-${Object.keys(bad)[0]}`, bad)).rejects.toThrow(EmailPolicyError);
    }
    await expect(queue('bad-link', { link: 'javascript:alert(1)' })).rejects.toThrow(/http/);
    expect(await counts()).toEqual(before);
  });

  it('the database also refuses non-allowlisted staff vars', async () => {
    await expect(
      admin(`insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars)
             values ('db-bad', 'email', 'staff', $1, 'invite', '{"beneficiaryName":"X"}')`, [U]),
    ).rejects.toThrow(/staff_vars_allowlist/);
  });
});
