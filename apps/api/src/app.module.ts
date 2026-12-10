import { Module, type DynamicModule } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import type { AuthOptions } from './modules/auth/auth.config';
import { IdentityModule } from './modules/identity/identity.module';
import type { IdentityProvider, InviteMailer } from './modules/identity/identity.ports';
import { RatesModule } from './modules/rates/rates.module';
import { ReferenceModule } from './modules/reference/reference.module';
import { PlatformModule, type PlatformOptions } from './platform/platform.module';

export type AppOptions = PlatformOptions & {
  auth: AuthOptions;
  /** Defaults to Cognito AdminCreateUser; tests pass a fake. */
  identityProvider?: IdentityProvider;
  /** Defaults to a no-op until Task 11 provides the real mailer. */
  inviteMailer?: InviteMailer;
};

@Module({})
export class AppModule {
  static register(opts: AppOptions): DynamicModule {
    // PlatformModule first: its OriginGuard must run before the session/CSRF/permission guards.
    return {
      module: AppModule,
      imports: [
        PlatformModule.register(opts),
        AuthModule.register(opts.auth),
        RatesModule,
        IdentityModule.register({ auth: opts.auth, identityProvider: opts.identityProvider, inviteMailer: opts.inviteMailer }),
        ReferenceModule,
      ],
    };
  }
}
