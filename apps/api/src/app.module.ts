import { Module, type DynamicModule } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import type { AuthOptions } from './modules/auth/auth.config';
import { IdentityModule } from './modules/identity/identity.module';
import type { IdentityProvider, InviteMailer } from './modules/identity/identity.ports';
import { RatesModule } from './modules/rates/rates.module';
import { NotifyModule } from './modules/notify/notify.module';
import { AuditModule } from './modules/audit/audit.module';
import { ReferenceModule } from './modules/reference/reference.module';
import { ZakatModule } from './modules/zakat/zakat.module';
import { FamiliesModule } from './modules/families/families.module';
import { DistributionsModule } from './modules/distributions/distributions.module';
import { FieldModule } from './modules/field/field.module';
import { MoneyModule } from './modules/money/money.module';
import { ReportingModule } from './modules/reporting/reporting.module';
import { InvitationsModule } from './modules/invitations/invitations.module';
import { PublicModule } from './modules/public/public.module';
import { MessagingModule, type MessagingOptions } from './modules/messaging/messaging.module';
import type { DbOptions } from './platform/db';
import type { TurnstilePort } from './modules/public/turnstile';
import { PlatformModule, type PlatformOptions } from './platform/platform.module';

export type AppOptions = PlatformOptions & {
  auth: AuthOptions;
  /** Defaults to Cognito AdminCreateUser; tests pass a fake. */
  identityProvider?: IdentityProvider;
  /** Defaults to the outbox mailer (queues the invite staff email). */
  inviteMailer?: InviteMailer;
  /** Public web URL for links in emails. */
  appBaseUrl?: string;
  /** Secret store and Twilio client; default to SSM and the fetch client (the fakes only under NODE_ENV=test). */
  messaging?: MessagingOptions;
  /** The anonymous pool of the public pages (role app_public); defaults to the API's own connection. */
  publicDb?: DbOptions;
  /** The human check of the public form; tests pass a fake; by default it is live except in test and development (see turnstileMode). */
  turnstile?: TurnstilePort;
};

@Module({})
export class AppModule {
  static register(opts: AppOptions): DynamicModule {
    const messaging = MessagingModule.register({ appBaseUrl: opts.appBaseUrl, ...opts.messaging });
    // PlatformModule first: its OriginGuard must run before the session/CSRF/permission guards.
    return {
      module: AppModule,
      imports: [
        PlatformModule.register(opts),
        AuthModule.register(opts.auth),
        NotifyModule.register({ baseUrl: opts.appBaseUrl ?? process.env.APP_BASE_URL ?? 'http://localhost:5173' }),
        RatesModule,
        IdentityModule.register({ auth: opts.auth, identityProvider: opts.identityProvider, inviteMailer: opts.inviteMailer }),
        ReferenceModule,
        AuditModule,
        ZakatModule,
        FamiliesModule,
        MoneyModule,
        DistributionsModule,
        ReportingModule,
        FieldModule,
        messaging,
        InvitationsModule.register({ messaging, appBaseUrl: opts.appBaseUrl ?? process.env.APP_BASE_URL ?? 'http://localhost:5173' }),
        PublicModule.register({ db: opts.publicDb ?? opts.db, appOrigin: opts.appBaseUrl, ...(opts.messaging?.secretStore ? { secretStore: opts.messaging.secretStore } : {}), ...(opts.turnstile ? { turnstile: opts.turnstile } : {}) }),
      ],
    };
  }
}
