import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigCache, type SecretStore } from '@bms/messaging';
import { ConsentService } from '../messaging/consent.service';
import { secretStoreFromEnv } from '../messaging/messaging.module';
import { FamiliesModule } from '../families/families.module';
import { createDb, DB_TOKEN, type DB, type DbOptions } from '../../platform/db';
import type { Kysely } from 'kysely';
import { FormController } from './form.controller';
import { ApplyController } from './apply.controller';
import { InvitationOpenController } from './invitation-open.controller';
import { DigitalIdController } from './digital-id.controller';
import { DraftsService } from './drafts.service';
import { EmailStopController } from './email-stop.controller';
import { UploadLinkController } from './upload-link.controller';
import { UploadsService } from './uploads.service';
import { PUBLIC_APP_ORIGIN } from './public.tokens';
import { FakeTurnstile, LiveTurnstile, TURNSTILE_PORT, turnstileMode, type TurnstilePort } from './turnstile';
import { PUBLIC_DB, PublicDb } from './public-db';
import { PUBLIC_RATE_KEY, RateLimitService } from './rate-limit.service';
import { publicRateKeyFromEnv } from '../../config';

export interface PublicOptions {
  /** The connection of the anonymous pool; `role` is forced to `app_public`. */
  db: DbOptions;
  /** The HMAC key of the rate counters; defaults to PUBLIC_RATE_KEY from the environment (a fixed key only under NODE_ENV=test). */
  rateKey?: string;
  /** The origin of the application page (APP_BASE_URL); defaults to the environment. */
  appOrigin?: string;
  /** The human check; defaults by NODE_ENV (live everywhere except test and development). */
  turnstile?: TurnstilePort;
  /** Where the Turnstile secret is read from in live mode (the same store the messaging settings write to); defaults to the environment's. */
  secretStore?: SecretStore;
}

/** Fails closed: the fake only in test and development (see turnstileMode); everywhere else Cloudflare's siteverify with the secret from the messaging config. */
function turnstileFromEnv(db: Kysely<DB>, store: SecretStore | undefined, listenUrl: string): TurnstilePort {
  if (turnstileMode() === 'live') {
    const cache = new ConfigCache(db, store ?? secretStoreFromEnv(), listenUrl);
    cache.start().catch(() => console.warn(JSON.stringify({ level: 'warn', event: 'turnstile_config_start_failed' })));
    return new LiveTurnstile(cache);
  }
  return new FakeTurnstile();
}

const originOf = (v: string): string => new URL(v).origin;

/** Pages that need no sign-in (the digital family ID and the application form). Its own small pool, as `app_public`. */
@Module({})
export class PublicModule {
  static register(opts: PublicOptions): DynamicModule {
    return {
      module: PublicModule,
      imports: [FamiliesModule],
      controllers: [DigitalIdController, UploadLinkController, EmailStopController, ApplyController, InvitationOpenController, FormController],
      providers: [
        { provide: PUBLIC_DB, useFactory: () => createDb({ ...opts.db, role: 'app_public', max: opts.db.max ?? 4 }) },
        { provide: PUBLIC_RATE_KEY, useFactory: () => opts.rateKey ?? publicRateKeyFromEnv() },
        { provide: PUBLIC_APP_ORIGIN, useFactory: () => originOf(opts.appOrigin ?? process.env.APP_BASE_URL ?? 'http://localhost:5173') },
        { provide: TURNSTILE_PORT, inject: [DB_TOKEN], useFactory: (db: Kysely<DB>) => opts.turnstile ?? turnstileFromEnv(db, opts.secretStore, opts.db.url) },
        PublicDb,
        DraftsService,
        UploadsService,
        ConsentService,
        RateLimitService,
      ],
    };
  }
}
