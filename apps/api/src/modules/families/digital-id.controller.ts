import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { HouseholdReplySchema, reasonSchema, uuidSchema, type HouseholdReplyInput } from '@bms/shared';
import { SendFamilyEmailSchema, type FamilyEmailQueued, type SendFamilyEmailInput } from '@bms/shared/src/messaging/family-email-texts';
import { z } from 'zod';
import { AnyPermission, Idempotent, Permission, requireBeneficiaries } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { DigitalIdService, type DigitalSend, type HouseholdReach, type ThreadPage } from './digital-id.service';

const uuidParam = new ZodPipe(uuidSchema);
const HolderSchema = z.object({ holderPersonId: uuidSchema.optional() }).default({});
const RevokeSchema = z.object({ reason: reasonSchema, holderPersonId: uuidSchema.optional() });

/**
 * The household's digital IDs and what has been sent about them. The country is the x-country-id header (checked by the permission guard);
 * a household of another country answers 404. No response carries a token or a link: those go from the outbox to the worker.
 */
@Controller('api/households')
export class DigitalIdController {
  constructor(@Inject(DigitalIdService) private readonly service: DigitalIdService) {}

  /** The profile's messaging, consent and digital ID blocks in one read. */
  @Get(':id/reach')
  @Permission('beneficiaries', 'country')
  reach(@Param('id', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<HouseholdReach> {
    return this.service.profile(req.ctx, c.toLowerCase(), id);
  }

  /** The household thread after `cursor` (the profile read carries the first page): messages sent and replies received, newest first. */
  @Get(':id/thread')
  @Permission('beneficiaries', 'country')
  @ApiQuery({ name: 'cursor', required: false, type: String })
  thread(@Param('id', uuidParam) id: string, @Query('cursor') cursor: string | undefined, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<ThreadPage> {
    return this.service.thread(req.ctx, c.toLowerCase(), id, typeof cursor === 'string' ? cursor : undefined);
  }

  /**
   * Staff answer a family's reply in free text, inside 24 hours of the family's last message from that number. Needs `beneficiaries`
   * (the thread is read with it) and `records_edit` or `messages`, like marking a reply handled: View Only reads the reply but cannot answer it.
   * The country is the x-country-id header.
   */
  @Post(':id/replies')
  @AnyPermission(['records_edit', 'messages'], 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(HouseholdReplySchema) })
  reply(@Param('id', uuidParam) id: string, @Body(new ZodPipe(HouseholdReplySchema)) body: HouseholdReplyInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ outboxId: string; quietHoursWarning: boolean; segments: number }> {
    requireBeneficiaries(req.ctx, c.toLowerCase());
    return this.service.reply(req.ctx, c.toLowerCase(), id, body);
  }

  /** Staff send one of the emails a System Admin made to one person of this family, who agreed to it. Who may: the same as for a reply. */
  @Post(':id/emails')
  @AnyPermission(['records_edit', 'messages'], 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(SendFamilyEmailSchema) })
  @ApiResponse({ status: 201, description: 'Queued. `waits`: paused or quiet_hours when it does not go at once' })
  @ApiResponse({ status: 409, description: 'email_template_not_ready; family_email_off' })
  @ApiResponse({ status: 422, description: 'family_email_no_consent; person_not_in_household' })
  sendEmail(@Param('id', uuidParam) id: string, @Body(new ZodPipe(SendFamilyEmailSchema)) body: SendFamilyEmailInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<FamilyEmailQueued> {
    requireBeneficiaries(req.ctx, c.toLowerCase());
    return this.service.sendEmail(req.ctx, c.toLowerCase(), id, body);
  }

  /** Sends the existing digital ID again, on the same link (one holder, or every holder). */
  @Post(':id/digital-id/resend')
  @Permission('records_edit', 'country')
  @Idempotent()
  @HttpCode(200)
  @ApiBody({ schema: toSchema(HolderSchema) })
  resend(@Param('id', uuidParam) id: string, @Body(new ZodPipe(HolderSchema)) body: { holderPersonId?: string | undefined }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ sent: DigitalSend[] }> {
    return this.service.resend(req.ctx, c.toLowerCase(), id, body.holderPersonId);
  }

  @Post(':id/digital-id/revoke')
  @Permission('records_edit', 'country')
  @HttpCode(200)
  @ApiBody({ schema: toSchema(RevokeSchema) })
  revoke(@Param('id', uuidParam) id: string, @Body(new ZodPipe(RevokeSchema)) body: { reason: string; holderPersonId?: string | undefined }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ revoked: number }> {
    return this.service.revoke(req.ctx, c.toLowerCase(), id, body.holderPersonId, body.reason);
  }

  /** Revokes the holder's digital ID, issues a new one and sends its link. Without a holder: the head's (or `holder_needed` when there is none living). */
  @Post(':id/digital-id/reissue')
  @Permission('records_edit', 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(HolderSchema) })
  reissue(@Param('id', uuidParam) id: string, @Body(new ZodPipe(HolderSchema)) body: { holderPersonId?: string | undefined }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }): Promise<{ sent: DigitalSend }> {
    return this.service.reissue(req.ctx, c.toLowerCase(), id, body.holderPersonId);
  }
}
