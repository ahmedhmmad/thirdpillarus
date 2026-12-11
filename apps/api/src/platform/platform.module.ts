import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, DiscoveryModule } from '@nestjs/core';
import { bindDb } from './tx';
import { createDb, DbLifecycle, DB_TOKEN, type DbOptions } from './db';
import { AppExceptionFilter } from './errors';
import { HealthController } from './health.controller';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { OriginGuard, SECRET_SOURCE, type SecretSource } from './origin.guard';
import { ID_NUMBERS, type IdNumbers } from './id-number';
import { idNumbersFromEnv } from './id-number.env';

export interface PlatformOptions {
  db: DbOptions;
  secrets: SecretSource;
  /** Defaults to idNumbersFromEnv(): KMS when ID_NUMBER_KEY_ID is set, the fake only under NODE_ENV=test, else boot fails. */
  idNumbers?: IdNumbers;
}

@Module({})
export class PlatformModule {
  static register(opts: PlatformOptions): DynamicModule {
    return {
      module: PlatformModule,
      global: true,
      imports: [DiscoveryModule],
      controllers: [HealthController],
      providers: [
        { provide: DB_TOKEN, useFactory: () => { const db = createDb(opts.db); bindDb(db); return db; } },
        { provide: SECRET_SOURCE, useValue: opts.secrets },
        { provide: ID_NUMBERS, useFactory: () => opts.idNumbers ?? idNumbersFromEnv() },
        { provide: APP_GUARD, useClass: OriginGuard },
        DbLifecycle,
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_FILTER, useClass: AppExceptionFilter },
      ],
      exports: [DB_TOKEN, SECRET_SOURCE, ID_NUMBERS],
    };
  }
}
