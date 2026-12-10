import { Module, type DynamicModule } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import type { AuthOptions } from './modules/auth/auth.config';
import { RatesModule } from './modules/rates/rates.module';
import { PlatformModule, type PlatformOptions } from './platform/platform.module';

@Module({})
export class AppModule {
  static register(opts: PlatformOptions & { auth: AuthOptions }): DynamicModule {
    // PlatformModule first: its OriginGuard must run before the session/CSRF/permission guards.
    return { module: AppModule, imports: [PlatformModule.register(opts), AuthModule.register(opts.auth), RatesModule] };
  }
}
