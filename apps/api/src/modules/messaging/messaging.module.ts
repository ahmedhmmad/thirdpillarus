import { Module, type DynamicModule } from '@nestjs/common';
import { SSMClient } from '@aws-sdk/client-ssm';
import { FakeSecretStore, FakeTwilio, FetchTwilio, SsmSecretStore, type SecretStore, type TwilioPort } from '@bms/messaging';
import { ConsentController } from './consent.controller';
import { ConsentService } from './consent.service';
import { BudgetService } from './budget.service';
import { ConfigService, SECRET_STORE, TWILIO_PORT } from './config.service';
import { MappingsService } from './mappings.service';
import { OutboxService } from './outbox.service';
import { SettingsController } from './settings.controller';
import { SyncService } from './sync.service';

export interface MessagingOptions {
  /** Defaults to secretStoreFromEnv(): SSM when MESSAGING_KEY_ALIAS is set, the fake only under NODE_ENV=test. */
  secretStore?: SecretStore;
  /** Defaults to the fetch client against Twilio; the fake only under NODE_ENV=test. */
  twilio?: TwilioPort;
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
      controllers: [SettingsController, ConsentController],
      providers: [
        { provide: SECRET_STORE, useFactory: () => opts.secretStore ?? secretStoreFromEnv() },
        { provide: TWILIO_PORT, useFactory: () => opts.twilio ?? (process.env.NODE_ENV === 'test' ? new FakeTwilio() : new FetchTwilio()) },
        ConfigService,
        SyncService,
        MappingsService,
        ConsentService,
        BudgetService,
        OutboxService,
      ],
      exports: [ConfigService, SyncService, MappingsService, ConsentService, BudgetService, OutboxService, SECRET_STORE, TWILIO_PORT],
    };
  }
}
