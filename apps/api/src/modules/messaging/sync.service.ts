import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { syncTwilio, type SyncResult, type TwilioPort } from '@bms/messaging';
import { DB_TOKEN, type DB } from '../../platform/db';
import { logWarn } from '../../platform/log';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ConfigService, TWILIO_PORT } from './config.service';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

/** Reads Twilio's senders and templates into the database (never the mappings). The daily run is the worker's (apps/worker messaging-sync). */
@Injectable()
export class SyncService {
  constructor(
    @Inject(DB_TOKEN) private readonly db: Kysely<DB>,
    @Inject(TWILIO_PORT) private readonly twilio: TwilioPort,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  /** "Sync now": a refusal from Twilio is reported as `sync_failed`, and the stored senders and templates stay as they were. */
  async run(actor: RequestCtx): Promise<SyncResult> {
    await requireMessagingSettings(this.db, actor);
    const creds = await this.config.activeApiCredentials(actor);
    if (!creds) throw new MessagingError('credentials_incomplete', 'No credentials are saved yet.', { fields: 'accountSid, apiKeySid, apiKeySecret, authToken' });
    const result = await withTx(actor, (tx) => syncTwilio(tx, this.twilio, creds));
    if (!result.ok) throw new MessagingError('sync_failed', result.error ?? 'Sync failed.', { detail: result.error ?? '' });
    return result;
  }

  /** After a credential save: a failed sync must not undo or hide the save, so it is only logged (the page shows last_error). */
  async runQuietly(actor: RequestCtx): Promise<void> {
    try {
      await this.run(actor);
    } catch (e) {
      logWarn('messaging_sync_after_save_failed', { kind: e instanceof MessagingError ? e.code : 'unexpected' });
    }
  }
}
