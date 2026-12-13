import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  CURRENCY_CODES, FUNDING_SOURCES, JOURNAL_KINDS, PageQuerySchema, REVERSAL_TARGETS, ReversalDecisionSchema, ReversalRequestSchema, uuidSchema,
  type PageQuery, type ReversalDecisionInput, type ReversalRequestInput,
} from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Idempotent } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { ReversalService, type ReversalStatus } from './reversal.service';

const obj = (properties: Record<string, SchemaObject>, required: string[] = []): SchemaObject => ({ type: 'object', properties, required });
const str: SchemaObject = { type: 'string' };
const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const ts: SchemaObject = { type: 'string', format: 'date-time' };
const nullable = (s: SchemaObject): SchemaObject => ({ ...s, nullable: true });
const role: SchemaObject = { type: 'string', enum: ['country_manager', 'finance'] };
const side: SchemaObject = { type: 'string', enum: ['manager', 'finance'] };
const STATUSES = ['open', 'done', 'rejected'] as const;

const reversalBody = obj(
  { target: { type: 'string', enum: [...REVERSAL_TARGETS] }, targetId: uuid, reason: { ...str, minLength: 10, maxLength: 1000 } },
  ['target', 'targetId', 'reason'],
);
const decisionBody = obj(
  { decision: { type: 'string', enum: ['approve', 'reject'] }, comment: { ...str, description: 'Required on reject' } },
  ['decision'],
);
const approval = nullable(obj({ by: uuid, at: ts }, ['by', 'at']));
const reversalView = obj(
  {
    id: uuid,
    status: { type: 'string', enum: [...STATUSES] },
    target: { type: 'string', enum: [...REVERSAL_TARGETS] },
    targetId: uuid,
    reason: str,
    original: obj(
      {
        kind: { type: 'string', enum: ['event', ...JOURNAL_KINDS], description: "'event', or the journal kind" },
        fundingSource: nullable({ type: 'string', enum: [...FUNDING_SOURCES] }),
        amount: { ...str, example: '-555.00', description: "Decimal string. A journal's first person-account line (its effect on the person's balance)" },
        currency: { type: 'string', enum: [...CURRENCY_CODES] },
        usdAmount: nullable({ ...str, description: 'Events only; null while pending a rate' }),
        date: { ...str, example: '2026-12-01', description: 'Event date, or the journal date in the country' },
        person: obj({ id: uuid, nameAr: nullable(str), nameEn: nullable(str), householdRefCode: nullable(str) }, ['id', 'nameAr', 'nameEn', 'householdRefCode']),
      },
      ['kind', 'fundingSource', 'amount', 'currency', 'usdAmount', 'date', 'person'],
    ),
    needs: { type: 'array', items: role, description: 'Approvals this reversal needs (plan call 10)' },
    waitingFor: { type: 'array', items: role, description: 'Approvals still missing (empty once closed)' },
    approvals: obj({ manager: approval, finance: approval }, ['manager', 'finance']),
    rejected: nullable(obj({ by: uuid, at: ts, comment: str }, ['by', 'at', 'comment'])),
    requestedBy: uuid,
    reversalEventId: nullable(uuid),
    reversalJournalId: nullable(uuid),
    createdAt: ts,
    updatedAt: ts,
  },
  ['id', 'status', 'target', 'targetId', 'reason', 'original', 'needs', 'waitingFor', 'approvals', 'rejected', 'requestedBy', 'reversalEventId', 'reversalJournalId', 'createdAt', 'updatedAt'],
);
const page = obj({ items: { type: 'array', items: reversalView }, nextCursor: nullable(str) }, ['items', 'nextCursor']);
/** Every refusal: a stable code, an English message saying why and who can proceed, and fields for the translated text. */
const refusal = (extra: Record<string, SchemaObject> = {}) => ({ schema: obj({ error: str, message: str, ...extra }, ['error', 'message']) });

const ListQuerySchema = PageQuerySchema.extend({
  cursor: z.string().min(1).max(2048).optional(),
  status: z.enum(STATUSES).default('open'),
});
type ListQuery = PageQuery & { cursor?: string; status: ReversalStatus };

/**
 * Reversal requests and their approvals (plan call 10). The country comes from x-country-id; a target or request of
 * another country is 404. Requesting is open to anyone who logs aid or approves reversals; deciding needs
 * approve_overrides (Country Manager side) or a ledger permission (Finance side).
 */
@Controller('api')
export class ReversalController {
  constructor(
    @Inject(ReversalService) private readonly reversals: ReversalService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
  ) {}

  @Post('reversals')
  @AnyPermission(['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'], 'country')
  @Idempotent()
  @ApiBody({ schema: reversalBody })
  @ApiCreatedResponse({ schema: reversalView })
  @ApiResponse({ status: 404, description: 'event_not_found, journal_not_found', ...refusal() })
  @ApiResponse({ status: 409, description: 'reversal_open (with openRequestId)', ...refusal({ openRequestId: nullable(uuid) }) })
  @ApiResponse({ status: 422, description: 'not_reversible, already_reversed (with targetKind), use_event (with eventId)', ...refusal({ targetKind: str, eventId: nullable(uuid) }) })
  request(@Body(new ZodPipe(ReversalRequestSchema)) body: ReversalRequestInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.reversals.request(req.ctx, countryId.toLowerCase(), body);
  }

  @Post('reversals/:id/decision')
  @AnyPermission(['approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'], 'country')
  @Idempotent()
  @ApiBody({ schema: decisionBody })
  @ApiCreatedResponse({ schema: reversalView })
  @ApiResponse({
    status: 403,
    description: 'own_entry (createdKind, approverRole), same_approver (approvedSide, missingRole), waiting_for_other_side (missingRole, yourSide, yourSideState)',
    ...refusal({ createdKind: { type: 'string', enum: ['event', 'journal'] }, approverRole: role, approvedSide: side, missingRole: nullable(role), yourSide: side, yourSideState: { type: 'string', enum: ['not_needed', 'already_approved'] } }),
  })
  @ApiResponse({ status: 404, description: 'reversal_not_found', ...refusal() })
  @ApiResponse({
    status: 409,
    description: 'reversal_closed (status), receipt_spent (journalKind), account_closed (journalKind, reason held_account_closed for a receipt or opening balance), insufficient_balance',
    ...refusal({ status: nullable(str), journalKind: str, reason: str }),
  })
  async decide(
    @Param('id', new ZodPipe(uuidSchema)) id: string,
    @Body(new ZodPipe(ReversalDecisionSchema)) body: ReversalDecisionInput,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    const country = countryId.toLowerCase();
    const [manager, spend, payout] = await Promise.all([
      this.perms.can(req.ctx.userId, country, 'approve_overrides'),
      this.perms.can(req.ctx.userId, country, 'ledger_record_spend'),
      this.perms.can(req.ctx.userId, country, 'ledger_payout_revoke'),
    ]);
    return this.reversals.decide(req.ctx, country, id, body, { manager, finance: spend || payout });
  }

  @Get('reversals')
  @AnyPermission(['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'], 'country')
  @ApiQuery({ name: 'status', required: false, enum: [...STATUSES], description: 'open (default): oldest first; done and rejected: newest first' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ schema: page })
  list(@Query(new ZodPipe(ListQuerySchema)) q: ListQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.reversals.list(req.ctx, countryId.toLowerCase(), q.status, q);
  }
}
