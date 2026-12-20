import { Inject, Injectable } from '@nestjs/common';
import { CompiledQuery, sql, type Kysely } from 'kysely';
import { PgBoss } from 'pg-boss';
import {
  CONSENT_MIGRATION_QUEUE, EMAIL_SEND_QUEUE, IMPORT_COMMIT_QUEUE, INBOUND_MEDIA_QUEUE, JOB_RETENTION_SECONDS, PENDING_RATE_SWEEP_QUEUE, SEND_HOUSEHOLD_QUEUE, STAFF_EMAIL_TEMPLATES, STAFF_EMAIL_VARS, ZAKAT_RECHECK_QUEUE,
  pendingRateSweepKey, type ConsentMigrationJob, type ImportCommitJob, type InboundMediaJob, type PendingRateSweepJob, type StaffEmailTemplate, type StaffEmailVars, type ZakatRecheckJob,
} from '@bms/shared';
import type { DB } from '../../platform/db';

export const PG_BOSS = Symbol('BMS_PG_BOSS');

export interface QueueStaffEmail {
  userId: string;
  template: StaffEmailTemplate;
  vars: StaffEmailVars;
  idempotencyKey: string;
}

/** Lets pg-boss run its statements on a Kysely connection (a pool or an open transaction). */
export interface BossDb {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: any[] }>; // eslint-disable-line @typescript-eslint/no-explicit-any
}
export function kyselyBossDb(k: Kysely<DB>): BossDb {
  return {
    async executeSql(text: string, values: unknown[] = []) {
      const r = await k.executeQuery<Record<string, unknown>>(CompiledQuery.raw(text, values));
      return { rows: r.rows };
    },
  };
}

export class EmailPolicyError extends Error {}

@Injectable()
export class NotifyService {
  constructor(@Inject(PG_BOSS) private readonly boss: PgBoss) {}

  /**
   * Inserts the outbox row AND the pg-boss job in `tx`, so both commit or neither does.
   * The same idempotencyKey queued again is a no-op (one row, one job, one email).
   */
  async queueStaffEmail(tx: Kysely<DB>, input: QueueStaffEmail): Promise<void> {
    if (!(STAFF_EMAIL_TEMPLATES as readonly string[]).includes(input.template)) throw new EmailPolicyError(`unknown template '${input.template}'`);
    for (const [k, v] of Object.entries(input.vars)) {
      if (!(STAFF_EMAIL_VARS as readonly string[]).includes(k)) throw new EmailPolicyError(`variable '${k}' is not allowed in staff email`);
      if (typeof v !== 'string' && typeof v !== 'number') throw new EmailPolicyError(`variable '${k}' must be a string or number`);
    }
    if (input.vars.link !== undefined && !/^https?:\/\//i.test(String(input.vars.link))) throw new EmailPolicyError('link must be an http(s) URL');

    const ins = await sql<{ id: string }>`
      insert into outbox_messages (idempotency_key, channel, recipient_kind, recipient_user_id, template, vars)
      values (${input.idempotencyKey}, 'email', 'staff', ${input.userId}::uuid, ${input.template}, ${JSON.stringify(input.vars)}::jsonb)
      on conflict (idempotency_key) do nothing
      returning id`.execute(tx);
    const row = ins.rows[0];
    if (!row) return; // already queued under this key

    const jobId = await this.boss.send(EMAIL_SEND_QUEUE, { outboxId: row.id }, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the email job'); // rolls the outbox row back too
  }

  /** Queues a zakat recheck in the caller's transaction: it commits with the rate confirmation or settings version, or not at all. */
  async queueZakatRecheck(tx: Kysely<DB>, job: ZakatRecheckJob): Promise<void> {
    const jobId = await this.boss.send(ZAKAT_RECHECK_QUEUE, job, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the zakat recheck job');
  }

  /**
   * Queues a pending-rate sweep for one currency in the caller's transaction. The queue is `stately` and the singleton key
   * is the currency, so while a sweep for it is already waiting pg-boss inserts nothing (no job id): that one will do.
   */
  async queuePendingRateSweep(tx: Kysely<DB>, job: PendingRateSweepJob): Promise<void> {
    await this.boss.send(PENDING_RATE_SWEEP_QUEUE, job, {
      db: kyselyBossDb(tx), singletonKey: pendingRateSweepKey(job.currency), deleteAfterSeconds: JOB_RETENTION_SECONDS,
    });
  }

  /** Queues the commit of a validated import batch in the caller's transaction: the request flag and the job commit together, or neither does. */
  async queueImportCommit(tx: Kysely<DB>, job: ImportCommitJob): Promise<void> {
    const jobId = await this.boss.send(IMPORT_COMMIT_QUEUE, job, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the import commit job');
  }

  /** Queues the run of an authorized legacy consent migration batch in the caller's transaction: the authorization and the job commit together, or neither does. */
  async queueConsentMigration(tx: Kysely<DB>, job: ConsentMigrationJob): Promise<void> {
    const jobId = await this.boss.send(CONSENT_MIGRATION_QUEUE, job, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the consent migration job');
  }

  /** Queues the send of one family WhatsApp/SMS outbox row in the caller's transaction. The worker claims the row once, so a duplicate job does nothing. */
  async queueHouseholdSend(tx: Kysely<DB>, outboxId: string): Promise<void> {
    const jobId = await this.boss.send(SEND_HOUSEHOLD_QUEUE, { outboxId }, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the household message job');
  }

  /** Queues the copy of a reply's attachments to S3 in the caller's transaction, so the job exists exactly when the inbound row does. */
  async queueInboundMedia(tx: Kysely<DB>, job: InboundMediaJob): Promise<void> {
    const jobId = await this.boss.send(INBOUND_MEDIA_QUEUE, job, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the inbound media job');
  }

  /** Queues the send of one family email outbox row in the caller's transaction (the `email.send` job: the worker tells a family row from a staff one). */
  async queueFamilyEmail(tx: Kysely<DB>, outboxId: string): Promise<void> {
    const jobId = await this.boss.send(EMAIL_SEND_QUEUE, { outboxId }, { db: kyselyBossDb(tx), deleteAfterSeconds: JOB_RETENTION_SECONDS });
    if (!jobId) throw new Error('pg-boss did not accept the family email job');
  }

  /** Ids of active Finance users in a country (any country when none is given). */
  async financeUserIds(tx: Kysely<DB>, countryId?: string): Promise<string[]> {
    const r = await sql<{ id: string }>`select app.finance_user_ids(${countryId ?? null}::uuid) as id`.execute(tx);
    return r.rows.map((x) => x.id);
  }
}
