import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { PgBoss } from 'pg-boss';
import { REPORT_PDF_QUEUE, REPORT_PDF_QUEUE_OPTIONS, REPORT_REFRESH_QUEUE, REPORT_REFRESH_QUEUE_OPTIONS } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { logWarn } from '../../platform/log';
import { kyselyBossDb } from '../notify/notify.service';

/**
 * Creates a queue (idempotent; the worker creates it too, with the same shared options) so a send that arrives before the
 * worker has ever started finds it. pg-boss runs its statements, transactions included, on one reserved connection (a pool
 * would split them). The API's database role may lack schema rights: then it returns false.
 */
async function ensureQueue(db: Kysely<DB>, name: string, options: Record<string, unknown>): Promise<boolean> {
  try {
    await db.connection().execute(async (conn) => {
      try {
        await new PgBoss({ db: kyselyBossDb(conn) }).createQueue(name, options);
      } catch (e) {
        await sql`rollback`.execute(conn).catch(() => undefined); // never hand a half-open transaction back to the pool
        throw e;
      }
    });
    return true;
  } catch {
    return false;
  }
}

/** A send before the worker starts is 503 pdf_unavailable when this returns false. */
export const ensurePdfQueue = (db: Kysely<DB>): Promise<boolean> => ensureQueue(db, REPORT_PDF_QUEUE, { ...REPORT_PDF_QUEUE_OPTIONS });
/** Closing a distribution queues a refresh; the send is non-fatal, but with the queue present the refresh runs at once. */
export const ensureRefreshQueue = (db: Kysely<DB>): Promise<boolean> => ensureQueue(db, REPORT_REFRESH_QUEUE, { ...REPORT_REFRESH_QUEUE_OPTIONS });

@Injectable()
export class PdfQueueBootstrap implements OnApplicationBootstrap {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}
  async onApplicationBootstrap(): Promise<void> {
    if (!(await ensurePdfQueue(this.db))) logWarn('reporting.queue_not_created', { queue: REPORT_PDF_QUEUE, note: 'the worker creates it when it starts' });
    if (!(await ensureRefreshQueue(this.db))) logWarn('reporting.queue_not_created', { queue: REPORT_REFRESH_QUEUE, note: 'the worker creates it when it starts' });
  }
}
