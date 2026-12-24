import { Controller, Get, Header, Headers, Inject, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ChangesSchema, uuidSchema, type Changes } from '@bms/shared';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { FieldClientGuard, type FieldRequest } from './field-client.guard';
import { field } from './field.openapi';
import { ChangesService } from './changes.service';

const uuidParam = new ZodPipe(uuidSchema);
const sinceParam = new ZodPipe(z.string().max(512).optional());

/** What changed in a downloaded distribution since the phone's cursor. The country is the x-country-id header, as for the package. */
@Controller('api')
@UseGuards(FieldClientGuard)
export class ChangesController {
  constructor(
    @Inject(ChangesService) private readonly changes: ChangesService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get('field/distributions/:id/changes') @Permission('distributions', 'country', { whileLocked: true }) @Header('Cache-Control', 'no-store')
  @field({
    implemented: true, ok: ChangesSchema,
    refusals: {
      400: 'invalid_cursor', 403: 'device_not_registered, device_revoked (the state of the X-Device-Id phone)', 404: 'distribution_not_found',
      410: 'device_wipe', 423: 'country_locked (a sign-in that is over, asked without a country)', 426: 'app_update_required',
    },
  })
  async get(
    @Param('id', uuidParam) id: string, @Query('since', sinceParam) since: string | undefined, @Headers('x-country-id') c: string,
    @Req() req: FieldRequest & { ctx: RequestCtx },
  ): Promise<Changes> {
    const country = c.toLowerCase();
    const lead = await this.perms.can(req.ctx.userId, country, 'approve_overrides');
    return this.changes.changes(req.ctx, country, id, req.device!.id, since, lead);
  }
}
