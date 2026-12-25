import { Controller, Get, Header, Headers, Inject, Req, UseGuards } from '@nestjs/common';
import { IntakeKitSchema, type IntakeKit } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { FieldClientGuard, type FieldRequest } from './field-client.guard';
import { field } from './field.openapi';
import { IntakeKitService } from './intake-kit.service';

/** What a phone needs to register families without internet. The country is the x-country-id header, as for the package. */
@Controller('api')
@UseGuards(FieldClientGuard)
export class IntakeKitController {
  constructor(@Inject(IntakeKitService) private readonly kits: IntakeKitService) {}

  @Get('field/intake/kit') @Permission('intake', 'country', { whileLocked: true }) @Header('Cache-Control', 'no-store')
  @field({
    implemented: true, ok: IntakeKitSchema,
    refusals: { 403: 'permission_denied, device_not_registered, device_revoked', 410: 'device_wipe', 426: 'app_update_required' },
  })
  get(@Headers('x-country-id') c: string, @Req() req: FieldRequest & { ctx: RequestCtx }): Promise<IntakeKit> {
    return this.kits.kit(req.ctx, c.toLowerCase(), req.device!.id);
  }
}
