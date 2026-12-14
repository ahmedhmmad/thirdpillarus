import { Controller, Get, Inject, Req } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Authenticated } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { UsersService } from '../identity/users.service';

/** Two-step sign-in (TOTP) status of the signed-in person. Registered by IdentityModule, which owns the identity provider. */
@Controller('api/me/mfa')
export class MfaController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  /** `applicable` is false for people who sign in with Google or Microsoft: their provider manages two-step sign-in. */
  @Get()
  @Authenticated()
  @ApiOkResponse({
    schema: {
      type: 'object',
      required: ['applicable', 'enabled'],
      properties: { applicable: { type: 'boolean' }, enabled: { type: 'boolean' } },
    },
  })
  status(@Req() req: { ctx: RequestCtx }): Promise<{ applicable: boolean; enabled: boolean }> {
    return this.users.mfaStatus(req.ctx);
  }
}
