import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { createBoss, startBoss } from '../../../../worker/src/boss';
import { bindDb, withTx, type RequestCtx } from '../../platform/tx';
import { createDb } from '../../platform/db';
import { EmailPolicyError, kyselyBossDb, NotifyService } from './notify.service';
import { PgBoss } from 'pg-boss';
import { HealthController } from '../../platform/health.controller';
import { RatesService } from '../rates/rates.service';
import { FinanceRateAlerts, OutboxInviteMailer } from './notify.adapters';

describe('NotifyService.queueStaffEmail', () => {
  let tdb: TestDb;
  let apiDb: ReturnType<typeof createDb>;
  let adminBoss: PgBoss;
  let svc: NotifyService;
  const U = 'cccccccc-0000-0000-0000-0000000000a1';
  const F1 = 'cccccccc-0000-0000-0000-0000000000f1';
  const F2 = 'cccccccc-0000-0000-0000-0000000000f2';
  const F3 = 'cccccccc-0000-0000-0000-0000000000f3';
  const INV1 = 'cccccccc-0000-0000-0000-0000000000b1';
  const INV2 = 'cccccccc-0000-0000-0000-0000000000b2';
  let eg: string, gz: string;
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
    const c = await admin<{ id: string; code: string }>(`select id, code from countries where code in ('EG','GZ')`);
    eg = c.find((r) => r.code === 'EG')!.id;
    gz = c.find((r) => r.code === 'GZ')!.id;
    for (const [id, country] of [[F1, eg], [F2, eg], [F3, gz]] as const) {
      await admin(`insert into users (id, email, name_en) values ($1, $2, 'Fin')`, [id, `${id}@example.org`]);
      await admin(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, 'finance')`, [id, country]);
    }
    await admin(`insert into users (id, email, name_en) values ($1, 'new@example.org', 'New'), ($2, 'new2@example.org', 'New2')`, [INV1, INV2]);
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

  describe('adapters (as app_api, acting user = caller)', () => {
    const base = 'https://app.example.org';
    it('invite email row and job exist iff the user-creation transaction commits', async () => {
      const mailer = new OutboxInviteMailer(svc, base);
      const before = await counts();
      await expect(
        withTx(ctx, async (tx) => {
          await mailer.sendInvite(tx, { userId: INV1, email: 'new@example.org', locale: 'en' });
          throw new Error('user insert failed');
        }),
      ).rejects.toThrow('user insert failed');
      expect(await counts()).toEqual(before);

      await withTx(ctx, (tx) => mailer.sendInvite(tx, { userId: INV1, email: 'new@example.org', locale: 'en' }));
      expect(await counts()).toEqual({ outbox: before.outbox + 1, jobs: before.jobs + 1 });
      const r = await admin<{ created_by: string; template: string }>(`select created_by, template from outbox_messages where idempotency_key = $1`, [`invite:${INV1}`]);
      expect(r[0]).toEqual({ created_by: U, template: 'invite' });
    });

    it('a stale rateFor queues one rate_stale email per Finance user, created_by = caller', async () => {
      const rates = new RatesService(new FinanceRateAlerts(svc, base));
      const ctxEg: RequestCtx = { userId: U, countryIds: [eg], requestId: 'r' };
      await rates.enter(ctxEg, { rateDate: '2032-01-01', currency: 'USD', usdPerUnit: '1', source: 'manual' });
      await rates.confirmDay(ctxEg, '2032-01-01', null, {});
      const before = await counts();
      expect((await rates.rateFor(ctxEg, 'USD', '2032-01-10'))?.stale).toBe(true);
      expect(await counts()).toEqual({ outbox: before.outbox + 3, jobs: before.jobs + 3 }); // global: every Finance user
      const rows = await admin<{ recipient_user_id: string; created_by: string; vars: object }>(
        `select recipient_user_id, created_by, vars from outbox_messages where template = 'rate_stale' and idempotency_key like '%:USD:2032-01-10' order by 1`);
      expect(rows.map((r) => r.recipient_user_id)).toEqual([F1, F2, F3]);
      expect(new Set(rows.map((r) => r.created_by))).toEqual(new Set([U]));
      expect(Object.keys(rows[0]!.vars).sort()).toEqual(['count', 'link']);
      await rates.rateFor(ctxEg, 'USD', '2032-01-10'); // same day again: still one email each
      expect(await counts()).toEqual({ outbox: before.outbox + 3, jobs: before.jobs + 3 });
    });

    it('a country-scoped alert goes only to that country\'s Finance users', async () => {
      const alerts = new FinanceRateAlerts(svc, base);
      const ctxEg: RequestCtx = { userId: U, countryIds: [eg], requestId: 'r' };
      await alerts.staleRate(ctxEg, { currency: 'XAU', date: '2032-02-10', rateDate: '2032-02-01', countryId: eg });
      const rows = await admin<{ recipient_user_id: string }>(`select recipient_user_id from outbox_messages where idempotency_key like '%:XAU:2032-02-10' order by 1`);
      expect(rows.map((r) => r.recipient_user_id)).toEqual([F1, F2]);
    });
  });

  it('/health reports a stale jobs.failed-watch heartbeat but stays 200-shaped otherwise', async () => {
    const health = new HealthController(apiDb);
    expect(await health.health()).toEqual({ status: 'ok' }); // no heartbeat yet
    await admin(`insert into app.job_watch_heartbeat (id, last_run) values (true, now() - interval '20 minutes') on conflict (id) do update set last_run = excluded.last_run`);
    expect(await health.health()).toEqual({ status: 'degraded', jobWatch: 'stale' });
    await admin(`update app.job_watch_heartbeat set last_run = now()`);
    expect(await health.health()).toEqual({ status: 'ok' });
  });
});
