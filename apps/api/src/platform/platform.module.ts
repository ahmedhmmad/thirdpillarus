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
import { FILE_STORE, fileStoreFromEnv, type FileStore } from '../modules/families/file-store';

export interface PlatformOptions {
  db: DbOptions;
  secrets: SecretSource;
  /** Defaults to idNumbersFromEnv(): KMS when ID_NUMBER_KEY_ID is set, the fake only under NODE_ENV=test, else boot fails. */
  idNumbers?: IdNumbers;
  /** Defaults to fileStoreFromEnv(): S3 when FILES_BUCKET is set, the in-memory store only under NODE_ENV=test, else boot fails. */
  fileStore?: FileStore;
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
        { provide: FILE_STORE, useFactory: () => opts.fileStore ?? fileStoreFromEnv() },
        { provide: APP_GUARD, useClass: OriginGuard },
        DbLifecycle,
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_FILTER, useClass: AppExceptionFilter },
      ],
      exports: [DB_TOKEN, SECRET_SOURCE, ID_NUMBERS, FILE_STORE],
    };
  }
}
