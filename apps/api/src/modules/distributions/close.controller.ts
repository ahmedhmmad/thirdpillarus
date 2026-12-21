import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { CloseSchema, ReopenSchema, uuidSchema, type CloseInput, type ReopenInput } from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { AllocationService, type FundingSummary } from './allocation.service';
import { toSchema } from './distributions.openapi';
import type { DistributionView } from './distributions.service';

const uuidParam = new ZodPipe(uuidSchema);

/**
 * The country is the x-country-id header, checked by the permission guard. Reopen is open to `distributions` holders so that a
 * Case Worker is told why they cannot (`reopen_needs_lead`); the service refuses unless the caller holds `approve_overrides`.
 */
@Controller('api')
export class CloseController {
  constructor(
    @Inject(AllocationService) private readonly allocation: AllocationService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Post('distributions/:id/close')
  @Permission('distributions', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(CloseSchema) })
  async close(@Param('id', uuidParam) id: string, @Body(new ZodPipe(CloseSchema)) body: CloseInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<DistributionView> {
    const country = c.toLowerCase();
    return this.allocation.close(req.ctx, country, id, body, await this.perms.can(req.ctx.userId, country, 'approve_overrides'));
  }

  @Post('distributions/:id/reopen')
  @Permission('distributions', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(ReopenSchema) })
  async reopen(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ReopenSchema)) body: ReopenInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<DistributionView> {
    const country = c.toLowerCase();
    return this.allocation.reopen(req.ctx, country, id, body, await this.perms.can(req.ctx.userId, country, 'approve_overrides'));
  }

  @Get('distributions/:id/funding-summary')
  @AnyPermission(['distributions', 'distributions_view'], 'country')
  fundingSummary(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<FundingSummary> {
    return this.allocation.summary(req.ctx, c.toLowerCase(), id);
  }
}
