import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  ApplicationNeededSchema,
  CallLogSchema,
  CountryIdsQuerySchema,
  PageQuerySchema,
  REVIEW_KINDS,
  ReviewDecisionSchema,
  ReviewListQuerySchema,
  NOT_NOW_REASONS,
  SafeguardingSchema,
  SuggestionDecisionSchema,
  ZakatReviewSchema,
  uuidSchema,
  type ApplicationNeededInput,
  type CallLogInput,
  type PageQuery,
  type ReviewCounts,
  type ReviewDecisionInput,
  type ReviewDoneCounts,
  type ReviewListQuery,
  type SafeguardingInput,
  type SuggestionDecisionInput,
  type ZakatReviewInput,
} from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Idempotent, Permission, requireBeneficiaries } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { readCountries } from '../../platform/country-ids';
import { ZodPipe } from '../../platform/zod.pipe';
import type { DuplicateHit } from './duplicates';
import { ReviewService } from './review.service';

const uuidParam = new ZodPipe(uuidSchema);
// Composite cursors carry a timestamp, so they can be longer than the 200 characters of the plain id cursor.
const ListQuerySchema = ReviewListQuerySchema.merge(PageQuerySchema.extend({ cursor: z.string().min(1).max(2048).optional() }));

const DoneCountsQuerySchema = ReviewListQuerySchema.pick({ since: true, until: true });
const CountsQuerySchema = z.object({ mine: z.enum(['true', 'false']).optional(), countryIds: CountryIdsQuerySchema });

const obj = (properties: Record<string, SchemaObject>, required: string[] = []): SchemaObject => ({ type: 'object', properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const meeting = obj({ date: { type: 'string', example: '2026-12-11' }, method: { type: 'string', enum: ['in_person', 'video'] } }, ['date', 'method']);
const decisionBody = {
  oneOf: [
    obj({ decision: { type: 'string', enum: ['approve', 'waiting_list'] }, programIds: { type: 'array', items: uuid, minItems: 1 }, meeting, comment: str }, ['decision', 'programIds', 'meeting']),
    obj({ decision: { type: 'string', enum: ['deny'] }, reason: { type: 'string', enum: ['criteria', 'duplicate', 'unverified', 'moved', 'other'] }, comment: { ...str, description: 'Required when reason is other' } }, ['decision', 'reason']),
  ],
};

const suggestionBody = {
  oneOf: [
    obj({ decision: { type: 'string', enum: ['approve', 'waiting_list'] } }, ['decision']),
    obj({ decision: { type: 'string', enum: ['deny'] }, reason: { type: 'string', enum: [...NOT_NOW_REASONS] }, comment: { ...str, description: 'Required when reason is other' } }, ['decision', 'reason']),
  ],
};

const duplicateHit = obj({
  householdId: uuid, countryId: uuid, refCode: { ...str, nullable: true }, status: str, personName: str, matchedOn: { type: 'string', enum: ['id', 'phone', 'name_dob'] },
}, ['householdId', 'countryId', 'refCode', 'status', 'personName', 'matchedOn']);

/** The country comes from x-country-id (checked by the permission guard); an item of another country answers 404. */
@Controller('api')
export class ReviewController {
  constructor(@Inject(ReviewService) private readonly review: ReviewService) {}

  /** Household kinds need `beneficiaries`, zakat_review items `zakat_review`: a caller sees only the kinds they hold. */
  @Get('review')
  @AnyPermission(['beneficiaries', 'zakat_review'], 'country')
  @ApiQuery({ name: 'view', required: false, enum: ['open', 'done'], description: 'open (default): oldest first; done: newest first' })
  @ApiQuery({ name: 'kind', required: false, enum: REVIEW_KINDS })
  @ApiQuery({ name: 'mine', required: false, description: "'true': assigned to me or on a household I am case worker of" })
  @ApiQuery({ name: 'since', required: false, description: 'ISO timestamp' })
  @ApiQuery({ name: 'until', required: false, description: 'ISO timestamp, exclusive' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  list(@Query(new ZodPipe(ListQuerySchema)) q: ReviewListQuery & PageQuery & { cursor?: string }, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.list(req.ctx, countryId.toLowerCase(), q, q);
  }

  /** Open items per kind, for the tab badge and the filter pills; only the kinds the caller may see. */
  @Get('review/counts')
  @AnyPermission(['beneficiaries', 'zakat_review'], 'country')
  @ApiQuery({ name: 'mine', required: false, description: "'true': assigned to me or on a household I am case worker of" })
  @ApiQuery({ name: 'countryIds', required: false, type: String, description: 'Comma separated; left out: the x-country-id country. 403 country_not_allowed for one the caller cannot read' })
  @ApiOkResponse({ schema: obj({ total: { type: 'integer' }, kinds: { type: 'object', additionalProperties: { type: 'integer' } } }, ['total', 'kinds']) })
  counts(@Query(new ZodPipe(CountsQuerySchema)) q: { mine?: 'true' | 'false'; countryIds?: string[] }, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<ReviewCounts> {
    const allowed = [...(req.ctx.beneficiariesCountryIds ?? []), ...(req.ctx.zakatReviewCountryIds ?? [])];
    return this.review.counts(req.ctx, readCountries(req.ctx, q.countryIds, countryId, 'beneficiaries', allowed), q.mine === 'true');
  }

  /** The summary line of Completed reviews: what was decided in the period, only the kinds the caller may see. */
  @Get('review/done-counts')
  @AnyPermission(['beneficiaries', 'zakat_review'], 'country')
  @ApiQuery({ name: 'since', required: false, description: 'ISO timestamp' })
  @ApiQuery({ name: 'until', required: false, description: 'ISO timestamp, exclusive' })
  @ApiOkResponse({ schema: obj({ total: { type: 'integer' }, approve: { type: 'integer' }, waiting_list: { type: 'integer' }, deny: { type: 'integer' } }, ['total', 'approve', 'waiting_list', 'deny']) })
  doneCounts(@Query(new ZodPipe(DoneCountsQuerySchema)) q: { since?: string; until?: string }, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<ReviewDoneCounts> {
    return this.review.doneCounts(req.ctx, countryId.toLowerCase(), q);
  }

  /** Registered families an application may duplicate. Never the ID number, phone or hash that matched, and the caller sends none, so it cannot be used to test numbers. */
  @Get('review/:id/duplicates')
  @Permission('beneficiaries', 'country')
  @ApiOkResponse({ schema: obj({ items: { type: 'array', items: duplicateHit } }, ['items']) })
  duplicates(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }): Promise<{ items: DuplicateHit[] }> {
    return this.review.duplicates(req.ctx, countryId.toLowerCase(), id);
  }

  @Post('review/:id/decision')
  @Permission('approve_applications', 'country')
  @Idempotent()
  @ApiBody({ schema: decisionBody })
  decide(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ReviewDecisionSchema)) body: ReviewDecisionInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.decide(req.ctx, countryId.toLowerCase(), id, body);
  }

  @Post('review/:id/safeguarding')
  @Permission('approve_applications', 'country')
  @ApiBody({ schema: obj({ visitedOn: str, outcome: { type: 'string', enum: ['no_concerns', 'concerns'] }, comment: str }, ['visitedOn', 'outcome']) })
  safeguarding(@Param('id', uuidParam) id: string, @Body(new ZodPipe(SafeguardingSchema)) body: SafeguardingInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.safeguarding(req.ctx, countryId.toLowerCase(), id, body);
  }

  /** A message problem (a message that cannot go out) dealt with. Needs `messages`: the fix is made on the Messages page. */
  @Post('review/:id/message-problem/handled')
  @Permission('messages', 'country')
  @Idempotent()
  @ApiBody({ schema: obj({ note: str }) })
  messageProblemHandled(@Param('id', uuidParam) id: string, @Body(new ZodPipe(z.object({ note: z.string().trim().max(500).optional() }))) body: { note?: string }, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.messageProblemHandled(req.ctx, countryId.toLowerCase(), id, body.note);
  }

  /** A call to the family of a "Call needed" item: reached closes the item, not reached keeps it open. Needs `records_edit`: the call is part of the family's record. */
  @Post('review/:id/calls')
  @Permission('records_edit', 'country')
  @Idempotent()
  @ApiBody({ schema: obj({ reached: { type: 'boolean' }, note: str }, ['reached']) })
  logCall(@Param('id', uuidParam) id: string, @Body(new ZodPipe(CallLogSchema)) body: CallLogInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.logCall(req.ctx, countryId.toLowerCase(), id, body);
  }

  /** A family's reply read and dealt with. Needs `beneficiaries` (the reply is read on the household profile) and `records_edit` or `messages`, like answering it. */
  @Post('review/:id/reply/handled')
  @AnyPermission(['records_edit', 'messages'], 'country')
  @Idempotent()
  @ApiBody({ schema: obj({ note: str }) })
  replyHandled(@Param('id', uuidParam) id: string, @Body(new ZodPipe(z.object({ note: z.string().trim().max(500).optional() }))) body: { note?: string }, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    requireBeneficiaries(req.ctx, countryId.toLowerCase());
    return this.review.replyHandled(req.ctx, countryId.toLowerCase(), id, body.note);
  }

  /** "Reviewed": the family's outside aid is up to date as of today; the next review is due in 12 months. Needs `records_edit`, like outside aid itself. */
  @Post('review/:id/outside-aid')
  @Permission('records_edit', 'country')
  @Idempotent()
  outsideAidReviewed(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.outsideAidReviewed(req.ctx, countryId.toLowerCase(), id);
  }

  /** An approved family into the suggested program, on its waiting list, or no. 409 suggestion_needs_details: the program asks for more at program fit first. */
  @Post('review/:id/suggestion')
  @Permission('approve_applications', 'country')
  @Idempotent()
  @ApiBody({ schema: suggestionBody })
  decideSuggestion(@Param('id', uuidParam) id: string, @Body(new ZodPipe(SuggestionDecisionSchema)) body: SuggestionDecisionInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.decideSuggestion(req.ctx, countryId.toLowerCase(), id, body);
  }

  /** A family on the waiting list back into Needs review. 409 not_on_waiting_list when it is not waiting (any more). */
  @Post('households/:id/application/reopen')
  @Permission('approve_applications', 'country')
  @Idempotent()
  reopenApplication(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.reopenApplication(req.ctx, countryId.toLowerCase(), id);
  }

  /** Ends the family's place in the program. 409 not_in_program when it has none (any more). */
  @Post('households/:id/programs/:programId/end')
  @Permission('approve_applications', 'country')
  @Idempotent()
  endPlace(@Param('id', uuidParam) id: string, @Param('programId', uuidParam) programId: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.endPlace(req.ctx, countryId.toLowerCase(), id, programId);
  }

  /** An approved family from the program's waiting list, or after its place ended, into it. 409 already_enrolled when it is in. 409 suggestion_needs_details: the program asks for more at program fit first. */
  @Post('households/:id/programs/:programId/enrol')
  @Permission('approve_applications', 'country')
  @Idempotent()
  enrolFromWaitingList(@Param('id', uuidParam) id: string, @Param('programId', uuidParam) programId: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.enrolFromWaitingList(req.ctx, countryId.toLowerCase(), id, programId);
  }

  /** "This person needs their own application", from the family profile. 409 application_needed_open while one is open for the person. */
  @Post('households/:id/application-needed')
  @Permission('records_edit', 'country')
  @ApiBody({ schema: obj({ personId: uuid, note: str }, ['personId']) })
  applicationNeeded(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ApplicationNeededSchema)) body: ApplicationNeededInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.applicationNeeded(req.ctx, countryId.toLowerCase(), id, body);
  }

  @Post('review/:id/application-needed/done')
  @Permission('records_edit', 'country')
  @Idempotent()
  applicationNeededDone(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.applicationNeededDone(req.ctx, countryId.toLowerCase(), id);
  }

  @Post('review/:id/zakat')
  @Permission('zakat_review', 'country')
  @ApiBody({ schema: obj({ outcome: { type: 'string', enum: ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim'] }, reason: str }, ['outcome', 'reason']) })
  zakatReview(@Param('id', uuidParam) id: string, @Body(new ZodPipe(ZakatReviewSchema)) body: ZakatReviewInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.zakatReview(req.ctx, countryId.toLowerCase(), id, body);
  }

  @Post('review/:id/undo')
  @Permission('approve_applications', 'country')
  undo(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.undo(req.ctx, countryId.toLowerCase(), id);
  }
}
