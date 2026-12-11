import { Body, Controller, ForbiddenException, Get, Inject, Post, Query, Req } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { ZakatSettingsInputSchema, uuidSchema, type ZakatSettingsInput } from '@bms/shared';
import { z } from 'zod';
import { PermissionsService } from '../identity/permissions.service';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { AssessmentsService } from './assessments.service';
import { SettingsService } from './settings.service';

const settingsBody = {
  type: 'object' as const,
  required: ['countryId', 'goldNisabGrams', 'silverNisabGrams', 'thresholdMetal', 'priceSource', 'banuHashimMayReceive', 'reassessMonths', 'childRule', 'reason', 'reference'],
  properties: {
    countryId: { type: 'string', format: 'uuid', nullable: true, description: 'null = global' },
    goldNisabGrams: { type: 'string' },
    silverNisabGrams: { type: 'string' },
    thresholdMetal: { type: 'string', enum: ['gold', 'silver'] },
    priceSource: { type: 'string', enum: ['global', 'local'] },
    banuHashimMayReceive: { type: 'boolean' },
    reassessMonths: { type: 'integer', enum: [6, 12, 24], nullable: true, description: 'null = ad hoc; the key is required' },
    childRule: { type: 'string', enum: ['follow_guardian', 'own_wealth_only'] },
    reason: { type: 'string' },
    reference: { type: 'string' },
  },
};

const PreviewSchema = z.object({ preview: z.enum(['true', 'false']).optional() });
const CountryQuerySchema = z.object({ countryId: uuidSchema.optional() });

@Controller('api')
export class SettingsController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AssessmentsService) private readonly assessments: AssessmentsService,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  /** `zakat_settings` is a locked permission (Sharia Reviewer and System Admin only; no override can grant it). A country version also needs it in that country. */
  @Post('zakat/settings')
  @Permission('zakat_settings', 'global')
  @ApiQuery({ name: 'preview', required: false, description: 'true = counts only, nothing is written' })
  @ApiBody({ schema: settingsBody })
  async post(
    @Body(new ZodPipe(ZakatSettingsInputSchema)) body: ZakatSettingsInput,
    @Query(new ZodPipe(PreviewSchema)) q: { preview?: 'true' | 'false' },
    @Req() req: { ctx: RequestCtx },
  ) {
    if (body.countryId) {
      const perms = await this.moduleRef.resolve(PermissionsService, ContextIdFactory.getByRequest(req), { strict: false });
      if (!req.ctx.countryIds.includes(body.countryId) || !(await perms.can(req.ctx.userId, body.countryId, 'zakat_settings'))) throw new ForbiddenException();
    }
    if (q.preview === 'true') return this.assessments.preview(req.ctx, body);
    return this.settings.create(req.ctx, body);
  }

  @Get('zakat/settings')
  @AnyPermission(['zakat_settings', 'zakat_assessment', 'zakat_review'], 'global')
  @ApiQuery({ name: 'countryId', required: false, description: 'Omit for the global version history' })
  get(@Query(new ZodPipe(CountryQuerySchema)) q: { countryId?: string }, @Req() req: { ctx: RequestCtx }) {
    return this.settings.get(req.ctx, q.countryId ?? null);
  }
}
