import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  ASSISTANCE_METHODS, ASSISTANCE_TYPES, CURRENCY_CODES, EVENT_FLAGS, FUNDING_SOURCES, FUNDS, PageQuerySchema, ResolveFlagSchema, uuidSchema,
  type EventFlag, type PageQuery, type ResolveFlagInput,
} from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Idempotent } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { FlagsService, type FlagPowers } from './flags.service';

const obj = (properties: Record<string, SchemaObject>, required: string[] = Object.keys(properties)): SchemaObject => ({ type: 'object', properties, required });
const str: SchemaObject = { type: 'string' };
const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const nullable = (s: SchemaObject): SchemaObject => ({ ...s, nullable: true });
const flagEnum: SchemaObject = { type: 'string', enum: [...EVENT_FLAGS] };

/** AssistanceEventView (assistance.service.ts). */
export const eventViewProps: Record<string, SchemaObject> = {
  id: uuid,
  personId: { ...uuid, description: 'The person the aid is for' },
  collectedByPersonId: { ...uuid, description: 'The household member who received it' },
  programId: uuid,
  type: { type: 'string', enum: [...ASSISTANCE_TYPES] },
  typeOther: nullable(str),
  method: { type: 'string', enum: [...ASSISTANCE_METHODS] },
  item: nullable(str),
  quantity: nullable({ type: 'integer' }),
  amount: { ...str, example: '555.00', description: "Decimal string in the currency's digits; negative on a reversal" },
  currency: { type: 'string', enum: [...CURRENCY_CODES] },
  usdAmount: nullable({ ...str, example: '150.00', description: 'USD value; null while pending a rate' }),
  fund: { type: 'string', enum: [...FUNDS] },
  fundingSource: { type: 'string', enum: [...FUNDING_SOURCES] },
  eventDate: { ...str, example: '2026-12-01' },
  status: { type: 'string', enum: ['recorded', 'reversed'] },
  flags: { type: 'array', items: flagEnum },
  reversesEventId: nullable(uuid),
  journalId: nullable({ ...uuid, description: 'The held-trust spend journal; null for pool events' }),
  createdBy: uuid,
  createdAt: { type: 'string', format: 'date-time' },
};
const eventView = obj(eventViewProps);
const flaggedView = obj({
  ...eventViewProps,
  person: obj({ id: uuid, nameAr: nullable(str), nameEn: nullable(str) }),
  householdRefCode: nullable(str),
  program: obj({ id: uuid, nameAr: str, nameEn: str }),
  clockGap: { type: 'boolean' },
});
const page = obj({ items: { type: 'array', items: flaggedView }, nextCursor: nullable(str) });
const resolveBody = obj({ flag: flagEnum, reason: { ...str, minLength: 5, maxLength: 1000 } });
/** Every refusal: a stable code, an English message saying why and who can proceed, and fields for the translated text. */
const refusal = (extra: Record<string, SchemaObject> = {}) => ({ schema: obj({ error: str, message: str, ...extra }, ['error', 'message']) });

const FlaggedQuerySchema = PageQuerySchema.extend({
  cursor: z.string().min(1).max(2048).optional(),
  flag: z.enum(EVENT_FLAGS).optional(),
});
type FlaggedQuery = PageQuery & { cursor?: string; flag?: EventFlag };

/**
 * Flagged assistance events and their resolution. The country comes from x-country-id; an event of another country is 404.
 * Country Managers (approve_overrides) see and resolve every flag; Finance (ledger_record_spend) sees pending_rate and
 * held-trust rows. pending_rate is resolved only by the sweep after Finance confirms a rate.
 */
const heldDecision = z.object({
  decision: z.enum(['approve', 'post', 'reject']),
  reason: z.string().trim().min(1).max(1000),
}).strict();

@Controller('api')
export class FlagsController {
  constructor(
    @Inject(FlagsService) private readonly flags: FlagsService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get('money/flagged')
  @AnyPermission(['approve_overrides', 'ledger_record_spend'], 'country')
  @ApiQuery({ name: 'flag', required: false, enum: [...EVENT_FLAGS], description: 'Only events with this flag' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ schema: page, description: 'Oldest first. Country Managers: every flag; Finance: pending_rate and held-trust rows; both: the union.' })
  async list(@Query(new ZodPipe(FlaggedQuerySchema)) q: FlaggedQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    const country = countryId.toLowerCase();
    return this.flags.list(req.ctx, country, await this.powers(req.ctx.userId, country), q);
  }

  @Post('assistance-events/:id/held-review')
  @AnyPermission(['approve_overrides', 'ledger_record_spend'], 'country')
  @Idempotent()
  async heldReview(@Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(heldDecision)) body: z.output<typeof heldDecision>,
    @Headers('x-country-id') c: string, @Req() req: {ctx: RequestCtx}) {
    const country = c.toLowerCase();
    return this.flags.decideHeld(req.ctx, country, id, body, await this.powers(req.ctx.userId, country));
  }

  @Post('assistance-events/:id/resolve')
  @AnyPermission(['approve_overrides', 'ledger_record_spend'], 'country')
  @Idempotent()
  @ApiBody({ schema: resolveBody })
  @ApiCreatedResponse({ schema: eventView, description: 'The event after the flag is cleared' })
  @ApiResponse({
    status: 403,
    description: 'country_manager_required (flag, approverRole), own_entry (createdKind event, approverRole country_manager)',
    ...refusal({ flag: flagEnum, approverRole: { type: 'string', enum: ['country_manager'] }, createdKind: { type: 'string', enum: ['event'] } }),
  })
  @ApiResponse({ status: 404, description: 'event_not_found', ...refusal() })
  @ApiResponse({
    status: 422,
    description: 'use_rates (flag, currency, eventDate): pending_rate is resolved when Finance confirms a rate; flag_not_set (flag); '
      + 'held_review_not_available (flag, fundingSource): a held-trust needs_review is resolved in the field-app phase (plan call 12)',
    ...refusal({ flag: flagEnum, currency: str, eventDate: str, fundingSource: { type: 'string', enum: ['held_trust'] } }),
  })
  async resolve(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(ResolveFlagSchema)) body: ResolveFlagInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    const country = countryId.toLowerCase();
    return this.flags.resolve(req.ctx, country, id, body, await this.powers(req.ctx.userId, country));
  }

  private async powers(userId: string, country: string): Promise<FlagPowers> {
    const [manager, finance] = await Promise.all([
      this.perms.can(userId, country, 'approve_overrides'),
      this.perms.can(userId, country, 'ledger_record_spend'),
    ]);
    return { manager, finance };
  }
}
