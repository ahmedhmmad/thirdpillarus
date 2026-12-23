import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  ASSISTANCE_METHODS, ASSISTANCE_TYPES, CURRENCY_CODES, EVENT_FLAGS, FUNDING_SOURCES, FUNDS, HELD_DECISIONS, HeldReviewSchema, PageQuerySchema, ResolveFlagSchema,
  REVIEW_REASONS, uuidSchema, type EventFlag, type HeldReviewInput, type PageQuery, type ResolveFlagInput,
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
const named: Record<string, SchemaObject> = { id: uuid, nameAr: nullable(str), nameEn: nullable(str) };
const flaggedProps: Record<string, SchemaObject> = {
  ...eventViewProps,
  person: obj(named),
  householdRefCode: nullable(str),
  program: obj({ id: uuid, nameAr: str, nameEn: str }),
  reviewReasons: {
    type: 'array', items: { type: 'string', enum: [...REVIEW_REASONS] },
    description: 'Why it needs review: the codes of the checks that failed when a phone sent it (texts review.money.reason.<code>); empty for held zakat that passed them all',
  },
  recordedBy: nullable({ ...obj(named), description: 'The staff member who gave the aid; on a handover sent by a hub this is not createdBy' }),
  clockGap: { type: 'boolean', description: 'The phone clock was over 72 hours behind or 10 minutes ahead of the server' },
};
const flaggedView = obj({
  ...flaggedProps,
  heldState: {
    type: 'string', enum: ['held', 'approved', 'rejected'],
    description: 'Only for held zakat handed over offline whose spend is not in the ledger. held: waits for a Country Manager; approved: waits for Finance; '
      + 'rejected: Finance rejected it, and a Country Manager must reverse the aid or move it to sadaqah. With the duplicate flag, the collected-twice decision comes first',
  },
  approvedBy: nullable({ ...obj({ ...named, reason: str }), description: 'With heldState: the Country Manager who approved it for Finance, and why' }),
  approvedByMe: { type: 'boolean', description: 'With heldState: the caller approved it, so another person must post it' },
}, Object.keys(flaggedProps));
const page = obj({ items: { type: 'array', items: flaggedView }, nextCursor: nullable(str) });
const resolveBody = obj({ flag: flagEnum, reason: { ...str, minLength: 5, maxLength: 1000 } });
const heldBody = obj({
  decision: {
    type: 'string', enum: [...HELD_DECISIONS],
    description: 'approve: Country Manager, from held. post: Finance, from approved, not the person who approved; the spend is posted and the event leaves Needs review. '
      + 'reject: either; nothing is posted. By a Country Manager the event is reversed at once; by Finance a reversal request is opened for a Country Manager. '
      + 'move_to_sadaqah: Country Manager; the event is reversed, the same aid is recorded as sadaqah, and the family stays collected. '
      + 'A Country Manager may still reject or move what Finance rejected',
  },
  reason: { ...str, minLength: 5, maxLength: 1000 },
});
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

  /** Held zakat handed over offline: one decision of a Country Manager or Finance. */
  @Post('assistance-events/:id/held-review')
  @AnyPermission(['approve_overrides', 'ledger_record_spend'], 'country')
  @Idempotent()
  @ApiBody({ schema: heldBody })
  @ApiCreatedResponse({ schema: eventView, description: 'The event after the decision. status reversed after a move to sadaqah or a rejection by a Country Manager; journalId set after post' })
  @ApiResponse({
    status: 403,
    description: 'permission_denied (missingPermission, params.needsRole): this decision belongs to the other side; '
      + 'own_entry (createdKind event, approverRole): you recorded the handover; held_same_approver: you approved it, so another person with Finance access must post it',
    ...refusal({ missingPermission: str, params: { type: 'object' }, approverRole: { type: 'string', enum: ['country_manager', 'finance'] }, createdKind: { type: 'string', enum: ['event'] } }),
  })
  @ApiResponse({ status: 404, description: 'event_not_found: no such handover of held zakat in this country', ...refusal() })
  @ApiResponse({
    status: 409,
    description: 'held_review_state (state): the decision does not fit where the handover stands (held: a Country Manager approves first; approved: Finance posts or rejects; '
      + 'posted, reversed: nothing left to decide; rejected: a Country Manager reverses it or moves it to sadaqah; reversal_open: decide the open reversal request first); '
      + 'held_duplicate_open: a second collection first needs its collected-twice decision by a Country Manager; '
      + 'held_not_eligible, held_no_wakalah (approve, post): held zakat cannot pay for it, a Country Manager moves it to sadaqah or rejects it; '
      + 'insufficient_balance (post): Finance records a receipt first, or a Country Manager moves it to sadaqah; account_closed (post): the balance was paid out, a Country Manager moves or rejects it; '
      + 'distribution_closed (params.needsPermission; reject, move_to_sadaqah): a Country Manager reopens the distribution first',
    ...refusal({ state: { type: 'string', enum: ['held', 'approved', 'posted', 'rejected', 'reversed', 'reversal_open'] }, params: { type: 'object' } }),
  })
  async heldReview(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(HeldReviewSchema)) body: HeldReviewInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    const country = countryId.toLowerCase();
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
  @ApiResponse({ status: 409, description: 'held_duplicate_open: a second collection of held zakat is decided in the collected-twice review, not here', ...refusal() })
  @ApiResponse({
    status: 422,
    description: 'use_rates (flag, currency, eventDate): pending_rate is resolved when Finance confirms a rate; flag_not_set (flag); '
      + 'held_review_not_available (flag, fundingSource): the needs_review of held zakat ends with its decision (POST assistance-events/:id/held-review); '
      + 'zakat_needs_eligibility (flag): zakat for a person who was not eligible cannot stay as it is, so it is reversed',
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
