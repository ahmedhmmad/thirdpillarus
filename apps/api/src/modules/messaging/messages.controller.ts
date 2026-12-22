import { Body, Controller, ForbiddenException, Get, Headers, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { MessagePurposeSchema, PageQuerySchema, uuidSchema, type Page } from '@bms/shared';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { PermissionsService } from '../identity/permissions.service';
import { MESSAGE_STATUSES, MESSAGE_TABS, MessagesService, type MessageDetail, type MessageRow, type MessagesSummary, type ReplyRow, type TemplateRow } from './messages.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s)), 'not a date');
const ListQuery = PageQuerySchema.extend({
  tab: z.enum(MESSAGE_TABS).optional(),
  status: z.enum(MESSAGE_STATUSES).optional(),
  purpose: MessagePurposeSchema.optional(),
  channel: z.enum(['whatsapp', 'sms', 'email']).optional(),
  countryId: uuidSchema.optional(),
  from: day.optional(),
  to: day.optional(),
});
const uuidParam = new ZodPipe(uuidSchema);
const inboundId = z.string().regex(/^\d{1,18}$/, 'not an inbound id');
const AssignBody = z.object({
  countryId: uuidSchema,
  householdId: uuidSchema,
  /** Left out: the household's living head. */
  personId: uuidSchema.nullish(),
  /** Earlier replies of the same number, still not linked, to link too (plan call 8). */
  alsoInboundIds: z.array(inboundId).max(50).optional(),
}).strict();

/**
 * The Messages page's reads (messages permission, one country: x-country-id). Messages to families only: staff email is not listed.
 * Rows carry a masked phone and no body. Replies from numbers that belong to no family are for System Admins only.
 */
@Controller('api')
export class MessagesController {
  constructor(
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get('messages')
  @Permission('messages', 'country')
  @ApiQuery({ name: 'tab', required: false, enum: [...MESSAGE_TABS], description: 'sent: accepted to read; queued: queued and processing; attention: failed, undelivered, suppressed, awaiting_investigation' })
  @ApiQuery({ name: 'status', required: false, enum: [...MESSAGE_STATUSES] })
  @ApiQuery({ name: 'purpose', required: false })
  @ApiQuery({ name: 'channel', required: false, enum: ['whatsapp', 'sms', 'email'] })
  @ApiQuery({ name: 'countryId', required: false, description: 'Must be the x-country-id country, when sent' })
  @ApiQuery({ name: 'from', required: false, description: 'YYYY-MM-DD, UTC, inclusive' })
  @ApiQuery({ name: 'to', required: false, description: 'YYYY-MM-DD, UTC, inclusive' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<Page<MessageRow>> {
    const country = c.toLowerCase();
    if (q.countryId && q.countryId.toLowerCase() !== country) {
      throw new ForbiddenException({ error: 'country_mismatch', message: 'The countryId filter and the x-country-id header differ. Send the same country id in both.', params: {} });
    }
    const { tab, status, purpose, channel, from, to } = q;
    return this.messages.list(req.ctx, country, { tab, status, purpose, channel, from, to }, { limit: q.limit, cursor: q.cursor });
  }

  /** This month's totals, the quiet hours and the senders, for the top of the page. Declared before `messages/:id`, like "replies". */
  @Get('messages/summary')
  @Permission('messages', 'country')
  summary(@Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<MessagesSummary> {
    return this.messages.summary(req.ctx, c.toLowerCase());
  }

  /** Replies that are not STOP or START. Declared before `messages/:id` so "replies" is never read as an id. */
  @Get('messages/replies')
  @Permission('messages', 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  async replies(@Query(new ZodPipe(PageQuerySchema)) q: z.output<typeof PageQuerySchema>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<Page<ReplyRow>> {
    const admin = await this.perms.isSystemAdmin(req.ctx.userId);
    return this.messages.replies(req.ctx, c.toLowerCase(), admin, { limit: q.limit, cursor: q.cursor });
  }

  /** One message and its timeline (queued, handed over, each Twilio status, confirmed, fallback). Another country's message answers 404. */
  @Get('messages/:id')
  @Permission('messages', 'country')
  detail(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<MessageDetail> {
    return this.messages.detail(req.ctx, c.toLowerCase(), id);
  }

  /**
   * Links a reply from a shared or unknown number (and the earlier ones named) to a household of the x-country-id country: Country Managers
   * and System Admins (`messages`). A reply with no country only for a System Admin (checked in the database, 0078).
   */
  @Put('messaging/inbound/:id/household')
  @Permission('messages', 'country')
  @ApiBody({ schema: toSchema(AssignBody) })
  assign(@Param('id', new ZodPipe(inboundId)) id: string, @Body(new ZodPipe(AssignBody)) body: z.output<typeof AssignBody>, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ linked: number }> {
    const country = c.toLowerCase();
    if (body.countryId.toLowerCase() !== country) {
      throw new ForbiddenException({ error: 'country_mismatch', message: 'The countryId and the x-country-id header differ. Send the same country id in both.', params: {} });
    }
    return this.messages.assign(req.ctx, country, id, { householdId: body.householdId, personId: body.personId ?? null, alsoInboundIds: body.alsoInboundIds ?? [] });
  }

  /** The synced Twilio templates, read-only: they are edited in Twilio. */
  @Get('messaging/templates')
  @Permission('messages', 'country')
  templates(@Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<TemplateRow[]> {
    return this.messages.templates(req.ctx, c.toLowerCase());
  }
}
