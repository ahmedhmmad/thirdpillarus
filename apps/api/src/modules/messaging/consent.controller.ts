import { Body, Controller, Get, Headers, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { RecordMessagingConsentSchema, uuidSchema, type RecordMessagingConsentInput } from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { ConsentService, type CurrentConsent } from './consent.service';

const uuidParam = new ZodPipe(uuidSchema);

/** A person's messaging consent. The country comes from x-country-id (checked by the permission guard); a person of another country answers 404. */
@Controller('api/persons')
export class ConsentController {
  constructor(@Inject(ConsentService) private readonly consent: ConsentService) {}

  /** What is in force per (contact point, channel, purpose); an empty list means "No messaging consent". */
  @Get(':id/messaging-consent')
  @Permission('beneficiaries', 'country')
  get(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<CurrentConsent[]> {
    return this.consent.currentFor(req.ctx, countryId.toLowerCase(), id);
  }

  /** Records a grant (`staff_recorded`) or a withdrawal (`staff_withdrawal`, with a reason) for one of the person's contact points. */
  @Post(':id/messaging-consent')
  @Permission('records_edit', 'country')
  @ApiBody({ schema: toSchema(RecordMessagingConsentSchema) })
  record(
    @Param('id', uuidParam) id: string,
    @Body(new ZodPipe(RecordMessagingConsentSchema)) body: RecordMessagingConsentInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ): Promise<{ eventId: string }> {
    return this.consent.recordFor(req.ctx, countryId.toLowerCase(), id, body);
  }
}
