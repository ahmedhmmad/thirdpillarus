import { Module, type DynamicModule } from '@nestjs/common';
import { createDb, type DbOptions } from '../../platform/db';
import { DigitalIdController } from './digital-id.controller';
import { PUBLIC_DB, PublicDb } from './public-db';
import { PUBLIC_RATE_KEY, RateLimitService } from './rate-limit.service';
import { publicRateKeyFromEnv } from '../../config';

export interface PublicOptions {
  /** The connection of the anonymous pool; `role` is forced to `app_public`. */
  db: DbOptions;
  /** The HMAC key of the rate counters; defaults to PUBLIC_RATE_KEY from the environment (a fixed key only under NODE_ENV=test). */
  rateKey?: string;
}

/** Pages that need no sign-in (the digital family ID). Its own small pool, as `app_public`. */
@Module({})
export class PublicModule {
  static register(opts: PublicOptions): DynamicModule {
    return {
      module: PublicModule,
      controllers: [DigitalIdController],
      providers: [
        { provide: PUBLIC_DB, useFactory: () => createDb({ ...opts.db, role: 'app_public', max: opts.db.max ?? 4 }) },
        { provide: PUBLIC_RATE_KEY, useFactory: () => opts.rateKey ?? publicRateKeyFromEnv() },
        PublicDb,
        RateLimitService,
      ],
    };
  }
}
