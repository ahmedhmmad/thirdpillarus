import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { PgBoss } from 'pg-boss';
import { REPORT_PDF_QUEUE, REPORT_PDF_QUEUE_OPTIONS } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { kyselyBossDb } from '../notify/notify.service';

/**
 * Creates the `reporting.pdf` queue (idempotent; the worker creates it too) so a request that arrives before the worker has ever
 * started finds it. pg-boss runs its statements, transactions included, on one reserved connection (a pool would split them).
 * The API's database role may lack schema rights: then it returns false, and a send before the worker starts is 503 pdf_unavailable.
 */
export async function ensurePdfQueue(db: Kysely<DB>): Promise<boolean> {
  try {
    await db.connection().execute(async (conn) => {
      try {
        await new PgBoss({ db: kyselyBossDb(conn) }).createQueue(REPORT_PDF_QUEUE, { ...REPORT_PDF_QUEUE_OPTIONS });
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

@Injectable()
export class PdfQueueBootstrap implements OnApplicationBootstrap {
  private readonly log = new Logger(PdfQueueBootstrap.name);
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}
  async onApplicationBootstrap(): Promise<void> {
    if (!(await ensurePdfQueue(this.db))) this.log.warn('reporting.pdf queue could not be created by the API; the worker creates it when it starts');
  }
}
