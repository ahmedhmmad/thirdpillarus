import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { ReviewAlertSchema, uuidSchema, type Page, type PageQuery, type ReviewAlertInput } from '@bms/shared';
import { pageQueryPipe } from '../../platform/pagination';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { AlertsService, type AlertDetail, type AlertView } from './alerts.service';

const uuidParam = new ZodPipe(uuidSchema);

/** Misuse alerts. `users` is held only by System Admins; the database checks it again (policies of 0116). */
@Controller('api/alerts')
export class AlertsController {
  constructor(@Inject(AlertsService) private readonly alerts: AlertsService) {}

  @Get()
  @Permission('users', 'global')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(pageQueryPipe) q: PageQuery & { cursor?: string }, @Req() req: { ctx: RequestCtx }): Promise<Page<AlertView>> {
    return this.alerts.list(req.ctx, q);
  }

  /** The alert and what is behind it, newest first. */
  @Get(':id')
  @Permission('users', 'global')
  @ApiResponse({ status: 404, description: 'alert_not_found' })
  get(@Param('id', uuidParam) id: string, @Req() req: { ctx: RequestCtx }): Promise<AlertDetail> {
    return this.alerts.get(req.ctx, id);
  }

  /** Marks the alert reviewed. Reviewed before: the first review stays, and is returned. */
  @Post(':id/review')
  @HttpCode(200)
  @Permission('users', 'global')
  @ApiBody({ schema: { type: 'object', properties: { note: { type: 'string', maxLength: 1000 } } } })
  @ApiResponse({ status: 403, description: 'alert_about_you: another System Admin must review it' })
  @ApiResponse({ status: 404, description: 'alert_not_found' })
  review(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ReviewAlertSchema)) body: ReviewAlertInput, @Req() req: { ctx: RequestCtx }): Promise<AlertView> {
    return this.alerts.review(req.ctx, id, body);
  }
}
