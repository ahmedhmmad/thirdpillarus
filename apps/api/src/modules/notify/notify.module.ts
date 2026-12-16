import { Global, Module, type DynamicModule } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import type { PendingRateSweepJob, ZakatRecheckJob } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import type { Kysely } from 'kysely';
import { kyselyBossDb, NotifyService, PG_BOSS } from './notify.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { RECHECK_ENQUEUE } from './recheck.port';
import { SWEEP_ENQUEUE } from './sweep.port';
import { APP_BASE_URL, FinanceRateAlerts, OutboxInviteMailer } from './notify.adapters';

export interface NotifyOptions {
  /** Public URL of the web app, used for links in emails. */
  baseUrl: string;
}

@Global()
@Module({})
export class NotifyModule {
  static register(opts: NotifyOptions): DynamicModule {
    return {
      module: NotifyModule,
      controllers: [NotificationsController],
      providers: [
        // Never started in the API: it only enqueues, on the API's own pool or transaction.
        { provide: PG_BOSS, inject: [DB_TOKEN], useFactory: (db: Kysely<DB>) => new PgBoss({ db: kyselyBossDb(db) }) },
        { provide: APP_BASE_URL, useValue: opts.baseUrl },
        NotifyService,
        NotificationsService,
        OutboxInviteMailer,
        FinanceRateAlerts,
        { provide: RECHECK_ENQUEUE, inject: [NotifyService], useFactory: (n: NotifyService) => ({ enqueue: (tx: Kysely<DB>, job: ZakatRecheckJob) => n.queueZakatRecheck(tx, job) }) },
        { provide: SWEEP_ENQUEUE, inject: [NotifyService], useFactory: (n: NotifyService) => ({ enqueue: (tx: Kysely<DB>, job: PendingRateSweepJob) => n.queuePendingRateSweep(tx, job) }) },
      ],
      exports: [PG_BOSS, NotifyService, OutboxInviteMailer, FinanceRateAlerts, APP_BASE_URL, RECHECK_ENQUEUE, SWEEP_ENQUEUE],
    };
  }
}
