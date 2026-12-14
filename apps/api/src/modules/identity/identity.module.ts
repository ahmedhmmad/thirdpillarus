import { Logger, Module, type DynamicModule } from '@nestjs/common';
import type { AuthOptions } from '../auth/auth.config';
import { OutboxInviteMailer } from '../notify/notify.adapters';
import { CognitoIdentityProvider } from './cognito.identity-provider';
import { IDENTITY_PROVIDER, INVITE_MAILER, type IdentityProvider, type InviteMailer } from './identity.ports';
import { MfaController } from '../auth/mfa.controller';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/** Fallback when neither an override nor NotifyModule supplies a mailer. */
const noopMailer: InviteMailer = { sendInvite: () => Promise.resolve() };

export interface IdentityOptions {
  auth: AuthOptions;
  identityProvider?: IdentityProvider;
  inviteMailer?: InviteMailer;
}

@Module({})
export class IdentityModule {
  static register(opts: IdentityOptions): DynamicModule {
    return {
      module: IdentityModule,
      controllers: [UsersController, MfaController],
      providers: [
        UsersService,
        { provide: IDENTITY_PROVIDER, useFactory: () => opts.identityProvider ?? new CognitoIdentityProvider(opts.auth.userPoolId, opts.auth.region) },
        {
          provide: INVITE_MAILER,
          inject: [{ token: OutboxInviteMailer, optional: true }],
          useFactory: (outbox?: OutboxInviteMailer) => {
            const mailer = opts.inviteMailer ?? outbox;
            if (!mailer) new Logger('IdentityModule').warn('No InviteMailer configured: invitation emails are NOT sent');
            return mailer ?? noopMailer;
          },
        },
      ],
    };
  }
}
