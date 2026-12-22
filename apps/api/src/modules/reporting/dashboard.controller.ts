import { Controller, Get, Headers, Inject, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { DashboardResponse, InsightsDashboard, ReachDashboard, Recent } from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { DashboardService, type Lang } from './dashboard.service';

const lang = (accept: string | undefined): Lang => (/^\s*ar/i.test(accept ?? '') ? 'ar' : 'en');

const countryIds = { name: 'countryIds', required: true, description: 'One or more country ids: repeat the parameter or separate them with commas. Each must be one the user holds the permission in.' } as const;
const refusal = { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' }, params: { type: 'object', additionalProperties: true } } } as const;

/**
 * The dashboard's reads. The route guard checks the permission in the country of the `x-country-id` header (send one of the chosen
 * countries); these handlers then check it again for every id in `countryIds`, so a missing country is 403 naming it.
 */
@Controller('api')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly service: DashboardService) {}

  @Get('dashboard')
  @Permission('dashboard', 'country')
  @ApiQuery(countryIds)
  @ApiQuery({ name: 'period', required: true, enum: ['month', 'd30', 'quarter', 'year', 'custom'] })
  @ApiQuery({ name: 'from', required: false, description: 'YYYY-MM-DD, with period=custom' })
  @ApiQuery({ name: 'to', required: false, description: 'YYYY-MM-DD, with period=custom; not after the country\'s today' })
  @ApiOkResponse({ description: 'DashboardResponseSchema: per-country and combined figures, as-of times and the stale flag.' })
  @ApiResponse({ status: 403, description: 'permission_needed (needsPermission, countryName)', schema: refusal })
  @ApiResponse({ status: 422, description: 'period_invalid (maxDays) or countries_duplicate', schema: refusal })
  dashboard(@Query() q: Record<string, unknown>, @Headers('accept-language') accept: string | undefined, @Req() req: { ctx: RequestCtx }): Promise<DashboardResponse> {
    return this.service.dashboard(req.ctx, q, lang(accept));
  }

  @Get('dashboard/messaging')
  @Permission('dashboard', 'country')
  @ApiQuery(countryIds)
  @ApiOkResponse({ description: 'ReachDashboardSchema: this month\'s messages sent and failed, spend (USD), invitations sent and submitted, and public applications awaiting review, per country and combined.' })
  @ApiResponse({ status: 403, description: 'permission_needed (needsPermission, countryName)', schema: refusal })
  @ApiResponse({ status: 422, description: 'countries_duplicate', schema: refusal })
  messaging(@Query() q: Record<string, unknown>, @Headers('accept-language') accept: string | undefined, @Req() req: { ctx: RequestCtx }): Promise<ReachDashboard> {
    return this.service.reach(req.ctx, q, lang(accept));
  }

  @Get('dashboard/insights')
  @Permission('dashboard', 'country')
  @ApiQuery(countryIds)
  @ApiOkResponse({ description: 'InsightsDashboardSchema: people per tag, families with outside aid running today, and open possible-same-home pairs, per country and combined. Never any medical answer.' })
  @ApiResponse({ status: 403, description: 'permission_needed (needsPermission, countryName)', schema: refusal })
  @ApiResponse({ status: 422, description: 'countries_duplicate', schema: refusal })
  insights(@Query() q: Record<string, unknown>, @Headers('accept-language') accept: string | undefined, @Req() req: { ctx: RequestCtx }): Promise<InsightsDashboard> {
    return this.service.insights(req.ctx, q, lang(accept));
  }

  @Get('dashboard/recent')
  @AnyPermission(['records', 'approve_applications'], 'country')
  @ApiQuery(countryIds)
  @ApiOkResponse({ description: 'RecentSchema: `events` with the records permission, `pendingApplications` with approve_applications.' })
  @ApiResponse({ status: 403, description: 'permission_needed (needsPermission, countryName)', schema: refusal })
  @ApiResponse({ status: 422, description: 'countries_duplicate', schema: refusal })
  recent(@Query() q: Record<string, unknown>, @Headers('accept-language') accept: string | undefined, @Req() req: { ctx: RequestCtx }): Promise<Recent> {
    return this.service.recent(req.ctx, q, lang(accept));
  }
}
