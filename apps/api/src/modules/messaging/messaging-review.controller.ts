import { Controller, Get, Headers, Inject, Req } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { MessagingReviewService, type MessagingReviewItem } from './messaging-review.service';

/** The messaging items of Needs review for the working country (`x-country-id`, the `messages` permission). */
@Controller('api/review/messaging')
export class MessagingReviewController {
  constructor(@Inject(MessagingReviewService) private readonly review: MessagingReviewService) {}

  @Get()
  @Permission('messages', 'country')
  @ApiOkResponse({ description: '`items`: kind (template_not_approved, sender_missing, awaiting_investigation, consent_exception, budget_warning), key, action, actionAllowed, params. `moreMessages`: more awaiting-investigation messages exist than listed.' })
  list(@Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<{ items: MessagingReviewItem[]; moreMessages: boolean }> {
    return this.review.list(req.ctx, countryId.toLowerCase());
  }
}
