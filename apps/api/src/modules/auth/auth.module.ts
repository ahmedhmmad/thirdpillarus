import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PermissionsService } from '../identity/permissions.service';
import { AUTH_OPTIONS, CLOCK, systemClock, type AuthOptions } from './auth.config';
import { AuthController } from './auth.controller';
import { MeController } from './me.controller';
import { CsrfGuard } from './csrf.guard';
import { PermissionGuard } from './permission.guard';
import { SessionGuard } from './session.guard';
import { SessionService } from './session.service';

/**
 * Registers the global guards after PlatformModule's OriginGuard, giving the order
 * Origin -> Session -> CSRF -> Permission (APP_GUARDs run in registration order).
 */
@Module({})
export class AuthModule {
  static register(opts: AuthOptions): DynamicModule {
    return {
      module: AuthModule,
      global: true, // SessionService: locking a country (reference module) makes every session's countries be read again
      controllers: [AuthController, MeController],
      providers: [
        { provide: AUTH_OPTIONS, useValue: opts },
        { provide: CLOCK, useValue: opts.clock ?? systemClock },
        SessionService,
        PermissionsService,
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
      ],
      exports: [SessionService, PermissionsService],
    };
  }
}
