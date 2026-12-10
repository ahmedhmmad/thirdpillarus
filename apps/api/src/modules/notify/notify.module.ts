import { Global, Module, type DynamicModule } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { DB_TOKEN, type DB } from '../../platform/db';
import type { Kysely } from 'kysely';
import { kyselyBossDb, NotifyService, PG_BOSS } from './notify.service';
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
      providers: [
        // Never started in the API: it only enqueues, on the API's own pool or transaction.
        { provide: PG_BOSS, inject: [DB_TOKEN], useFactory: (db: Kysely<DB>) => new PgBoss({ db: kyselyBossDb(db) }) },
        { provide: APP_BASE_URL, useValue: opts.baseUrl },
        NotifyService,
        OutboxInviteMailer,
        FinanceRateAlerts,
      ],
      exports: [NotifyService, OutboxInviteMailer, FinanceRateAlerts, APP_BASE_URL],
    };
  }
}
