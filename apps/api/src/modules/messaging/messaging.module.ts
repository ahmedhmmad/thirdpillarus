import { Module, type DynamicModule } from '@nestjs/common';
import { SSMClient } from '@aws-sdk/client-ssm';
import { FakeSecretStore, FakeTwilio, FetchTwilio, SsmSecretStore, type SecretStore, type TwilioPort } from '@bms/messaging';
import { ConsentController } from './consent.controller';
import { ConsentExceptionsController, ConsentMigrationController } from './consent-migration.controller';
import { CONSENT_MIGRATION_ENV, ConsentMigrationService, consentMigrationEnvFrom, type ConsentMigrationEnv } from './consent-migration.service';
import { SECRET_SOURCE, type SecretSource } from '../../platform/origin.guard';
import { ConsentService } from './consent.service';
import { BudgetService } from './budget.service';
import { ConfigService, SECRET_STORE, TWILIO_PORT } from './config.service';
import { EmailTemplatesController, EmailWordingController } from './email-wording.controller';
import { EmailWordingService } from './email-wording.service';
import { HooksController } from './hooks.controller';
import { InboundMediaController } from './inbound-media.controller';
import { HooksService, MESSAGING_BASE_URL } from './hooks.service';
import { MappingsService } from './mappings.service';
import { MessageActionsController } from './message-actions.controller';
import { MessageActionsService } from './message-actions.service';
import { MessagingReviewController } from './messaging-review.controller';
import { MessagingReviewService } from './messaging-review.service';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';
import { OutboxService } from './outbox.service';
import { PermissionsService } from '../identity/permissions.service';
import { SettingsController } from './settings.controller';
import { SyncService } from './sync.service';
import { TypeSettingsService } from './type-settings.service';
import { TypesController } from './types.controller';

export interface MessagingOptions {
  /** Defaults to secretStoreFromEnv(): SSM when MESSAGING_KEY_ALIAS is set, the fake only under NODE_ENV=test. */
  secretStore?: SecretStore;
  /** Defaults to the fetch client against Twilio; the fake only under NODE_ENV=test. */
  twilio?: TwilioPort;
  /** The public address Twilio calls; its signature covers `<this>/hooks/twilio/...`. Defaults to APP_BASE_URL. */
  appBaseUrl?: string;
  /** Whether the host is production and whether /bms/consent-migration-authorized is true. Defaults to NODE_ENV and SSM; tests pass a fake. */
  consentMigrationEnv?: ConsentMigrationEnv;
}

/** Refuses every call, so a host without MESSAGING_KEY_ALIAS still boots and saving settings says the store is unavailable. */
class UnconfiguredSecretStore implements SecretStore {
  put(): Promise<number> { return Promise.reject(new Error('MESSAGING_KEY_ALIAS is not set')); }
  get(): Promise<string> { return Promise.reject(new Error('MESSAGING_KEY_ALIAS is not set')); }
}

export function secretStoreFromEnv(env: NodeJS.ProcessEnv = process.env): SecretStore {
  const alias = env.MESSAGING_KEY_ALIAS;
  if (alias) return new SsmSecretStore(new SSMClient({ region: env.AWS_REGION }), alias);
  return env.NODE_ENV === 'test' ? new FakeSecretStore() : new UnconfiguredSecretStore();
}

@Module({})
export class MessagingModule {
  static register(opts: MessagingOptions = {}): DynamicModule {
    return {
      module: MessagingModule,
      controllers: [SettingsController, ConsentController, ConsentMigrationController, ConsentExceptionsController, EmailTemplatesController, EmailWordingController, HooksController, InboundMediaController, MessageActionsController, MessagesController, MessagingReviewController, TypesController],
      providers: [
        { provide: SECRET_STORE, useFactory: () => opts.secretStore ?? secretStoreFromEnv() },
        { provide: TWILIO_PORT, useFactory: () => opts.twilio ?? (process.env.NODE_ENV === 'test' ? new FakeTwilio() : new FetchTwilio()) },
        { provide: MESSAGING_BASE_URL, useFactory: () => opts.appBaseUrl ?? process.env.APP_BASE_URL ?? 'http://localhost:5173' },
        { provide: CONSENT_MIGRATION_ENV, inject: [SECRET_SOURCE], useFactory: (secrets: SecretSource) => opts.consentMigrationEnv ?? consentMigrationEnvFrom(secrets) },
        ConsentMigrationService,
        ConfigService,
        SyncService,
        MappingsService,
        TypeSettingsService,
        ConsentService,
        BudgetService,
        EmailWordingService,
        OutboxService,
        HooksService,
        MessageActionsService,
        MessagesService,
        MessagingReviewService,
        PermissionsService,
      ],
      exports: [ConfigService, SyncService, MappingsService, ConsentService, BudgetService, OutboxService, SECRET_STORE, TWILIO_PORT],
    };
  }
}
