import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { DUPLICATE_OUTCOMES, DUPLICATE_REASONS, DuplicateDecisionSchema, PageQuerySchema, uuidSchema, type DuplicateDecisionInput, type PageQuery } from '@bms/shared';
import { z } from 'zod';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { toSchema } from './distributions.openapi';
import { ReviewService, type ReviewKind } from './review.service';

const obj = (properties: Record<string, SchemaObject>, required: string[] = Object.keys(properties)): SchemaObject => ({ type: 'object', properties, required });
const str: SchemaObject = { type: 'string' };
const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const ts: SchemaObject = { type: 'string', format: 'date-time' };
const nullable = (s: SchemaObject): SchemaObject => ({ ...s, nullable: true });
const KINDS = ['duplicate', 'override', 'missing_sheet'] as const;
/** Every refusal: a stable code, an English message, and the params the web fills into errors.<code>. */
const refusal = (description: string) => ({ description, schema: obj({ error: str, message: str, params: { type: 'object', additionalProperties: true } }) });

const itemView = obj({
  kind: { type: 'string', enum: [...KINDS] }, id: uuid, distributionId: uuid, distributionRef: str, distributionTitle: str,
  householdId: nullable(uuid), householdRef: nullable(str), headNameAr: nullable(str), headNameEn: nullable(str), at: ts, reason: nullable(str),
});
const page = obj({ items: { type: 'array', items: itemView }, nextCursor: nullable(str) });
const collectionDetail = obj({
  id: uuid, receivedAt: ts, deviceTime: ts, late: { type: 'boolean' }, mode: { type: 'string', enum: ['online', 'offline'] }, receipt: nullable({ type: 'string', enum: ['signature', 'thumbprint', 'paper'] }),
  clockGap: { type: 'boolean' }, duplicate: { type: 'boolean' }, reversed: { type: 'boolean' }, overrideReason: nullable(str),
  files: obj({ signature: str, thumbprint: str, attachments: { type: 'array', items: { type: 'string', enum: ['family_photo', 'document'] } } }, []),
  station: obj({ id: uuid, name: str }), staff: obj({ id: uuid, name: nullable(str) }),
  collectedBy: obj({ personId: uuid, nameAr: nullable(str), nameEn: nullable(str) }),
  items: {
    type: 'array',
    items: obj({
      eventId: uuid, type: str, method: str, amount: { ...str, example: '100.00' }, currency: str, fund: { type: 'string', enum: ['zakat', 'sadaqah'] },
      status: { type: 'string', enum: ['recorded', 'reversed'] }, item: nullable(str), quantity: nullable({ type: 'integer' }),
    }),
  },
});
const decisionView = obj({
  id: uuid, collectionId: uuid, outcome: { type: 'string', enum: [...DUPLICATE_OUTCOMES] }, reason: nullable({ type: 'string', enum: [...DUPLICATE_REASONS] }), note: nullable(str),
  decidedBy: uuid, decidedAt: ts, reversalRequestIds: { type: 'array', items: uuid }, sadaqahEventIds: { type: 'array', items: uuid }, flaggedFraud: { type: 'boolean' },
});
const pairView = obj({
  distribution: obj({ id: uuid, ref: str, title: str, status: str }),
  household: obj({ id: uuid, ref: nullable(str), headNameAr: nullable(str), headNameEn: nullable(str) }),
  first: nullable(collectionDetail), second: collectionDetail, decision: nullable(decisionView),
});
const ackView = obj({ recipientId: uuid, ackedBy: uuid, ackedAt: ts });

const ReviewQuerySchema = PageQuerySchema.extend({ kind: z.enum(KINDS).optional(), cursor: z.string().min(1).max(2048).optional() });
const uuidParam = new ZodPipe(uuidSchema);

/**
 * The distribution part of Needs review (Country Manager, `approve_overrides`): collected-twice items, families added at the
 * table, and distributions closed without a signed sheet. The country is the x-country-id header.
 */
@Controller('api')
export class ReviewController {
  constructor(
    @Inject(ReviewService) private readonly review: ReviewService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Get('distribution-review')
  @Permission('approve_overrides', 'country')
  @ApiQuery({ name: 'kind', required: false, enum: [...KINDS] })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ schema: page, description: 'Oldest first. Decided duplicates, acknowledged overrides and distributions with a sheet are not listed.' })
  list(@Query(new ZodPipe(ReviewQuerySchema)) q: PageQuery & { kind?: ReviewKind; cursor?: string }, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.listItems(req.ctx, c.toLowerCase(), q);
  }

  @Get('distribution-review/duplicates/:collectionId')
  @Permission('approve_overrides', 'country')
  @ApiOkResponse({ schema: pairView, description: 'The duplicate beside the handover it duplicates (first is null when that record is gone), and its decision once made. Each handover carries five-minute links to its signature and thumbprint photo (`files`, empty unless the caller holds `records`).' })
  @ApiResponse({ status: 404, ...refusal('collection_not_found') })
  @ApiResponse({ status: 409, ...refusal('not_a_duplicate') })
  async pair(@Param('collectionId', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }) {
    const country = c.toLowerCase();
    return this.review.pair(req.ctx, country, id, await this.perms.can(req.ctx.userId, country, 'records'));
  }

  @Post('distribution-review/duplicates/:collectionId/decision')
  @Permission('approve_overrides', 'country')
  @Idempotent()
  @HttpCode(201)
  @ApiBody({ schema: toSchema(DuplicateDecisionSchema) })
  @ApiResponse({ status: 201, description: 'The decision. move_to_sadaqah and reverse have opened and approved the 3a reversal requests and (move) added the sadaqah events.', schema: decisionView })
  @ApiResponse({ status: 403, ...refusal('own_entry (needsRole): the caller made the override') })
  @ApiResponse({ status: 404, ...refusal('collection_not_found') })
  @ApiResponse({ status: 409, ...refusal('already_decided (previousAt), not_a_duplicate, decision_needs_reopen (distributionRef, needsPermission), distribution_cancelled, reversal_open') })
  decide(@Param('collectionId', uuidParam) id: string, @Body(new ZodPipe(DuplicateDecisionSchema)) body: DuplicateDecisionInput, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.decide(req.ctx, c.toLowerCase(), id, body);
  }

  @Post('distribution-review/overrides/:recipientId/ack')
  @Permission('approve_overrides', 'country')
  @HttpCode(201)
  @ApiResponse({ status: 201, description: 'The acknowledgement (repeating it returns the first).', schema: ackView })
  @ApiResponse({ status: 403, ...refusal('own_entry (needsRole): the caller added this family') })
  @ApiResponse({ status: 404, ...refusal('recipient_not_found') })
  ack(@Param('recipientId', uuidParam) id: string, @Headers('x-country-id') c: string, @Req() req: { ctx: RequestCtx }) {
    return this.review.ackOverride(req.ctx, c.toLowerCase(), id);
  }
}
