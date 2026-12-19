import { Body, Controller, Headers, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { MessageOtherChannelSchema, MessageResendSchema, uuidSchema, type MessageOtherChannelInput, type MessageResendInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { MessageActionsService } from './message-actions.service';
import type { QueueResult } from './outbox.service';

const uuidParam = new ZodPipe(uuidSchema);

/** The Messages page's two actions on a family message that is final. The country comes from x-country-id; another country's message answers 404. */
@Controller('api/messages')
export class MessageActionsController {
  constructor(@Inject(MessageActionsService) private readonly actions: MessageActionsService) {}

  /** Sends it again, to the same person and channel. The same `actionId` twice makes one message. */
  @Post(':id/resend')
  @Permission('messages', 'country')
  @ApiBody({ schema: toSchema(MessageResendSchema) })
  resend(@Param('id', uuidParam) id: string, @Body(new ZodPipe(MessageResendSchema)) body: MessageResendInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<QueueResult> {
    return this.actions.resend(req.ctx, countryId.toLowerCase(), id, body.actionId);
  }

  /** Sends the same message on the other phone channel, once per message and channel. */
  @Post(':id/send-other-channel')
  @Permission('messages', 'country')
  @ApiBody({ schema: toSchema(MessageOtherChannelSchema) })
  sendOtherChannel(@Param('id', uuidParam) id: string, @Body(new ZodPipe(MessageOtherChannelSchema)) body: MessageOtherChannelInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<QueueResult> {
    return this.actions.sendOtherChannel(req.ctx, countryId.toLowerCase(), id, body.channel);
  }
}
