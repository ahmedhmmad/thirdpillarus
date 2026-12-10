import { Logger, Module, type DynamicModule } from '@nestjs/common';
import type { AuthOptions } from '../auth/auth.config';
import { CognitoIdentityProvider } from './cognito.identity-provider';
import { IDENTITY_PROVIDER, INVITE_MAILER, type IdentityProvider, type InviteMailer } from './identity.ports';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/** Placeholder until Task 11 supplies the real invite mailer. */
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
      controllers: [UsersController],
      providers: [
        UsersService,
        { provide: IDENTITY_PROVIDER, useFactory: () => opts.identityProvider ?? new CognitoIdentityProvider(opts.auth.userPoolId, opts.auth.region) },
        {
          provide: INVITE_MAILER,
          useFactory: () => {
            if (!opts.inviteMailer) new Logger('IdentityModule').warn('No InviteMailer configured: invitation emails are NOT sent');
            return opts.inviteMailer ?? noopMailer;
          },
        },
      ],
    };
  }
}
