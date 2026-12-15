import { Body, Controller, ForbiddenException, Get, Headers, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  ASSISTANCE_METHODS, ASSISTANCE_TYPES, CURRENCY_CODES, FUNDING_SOURCES, FUNDS, AssistanceCheckQuerySchema, LogAssistanceSchema, PageQuerySchema,
  uuidSchema,
  type AssistanceCheckQuery, type LogAssistanceInput, type PageQuery,
} from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { AssistanceService } from './assistance.service';
import { eventViewProps } from './flags.controller';
import { balanceView } from './ledger.controller';
import { MoneyReadService } from './money-read.service';

const obj = (properties: Record<string, SchemaObject>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', example: '2026-12-01' };
const currency = { type: 'string', enum: [...CURRENCY_CODES] };
const money = obj({ amount: { type: 'string', example: '500.500' }, currency }, ['amount', 'currency']);

const logBody = obj(
  {
    personId: { ...uuid, description: 'The person the aid is for' },
    collectedByPersonId: { ...uuid, description: 'The household member who received it' },
    programId: uuid,
    type: { type: 'string', enum: [...ASSISTANCE_TYPES] },
    typeOther: { ...str, description: 'Required when type is other' },
    method: { type: 'string', enum: [...ASSISTANCE_METHODS] },
    item: { ...str, description: 'Required when method is in_kind' },
    quantity: { type: 'integer', minimum: 1, description: 'Required when method is in_kind' },
    money,
    fund: { type: 'string', enum: [...FUNDS] },
    fundingSource: { type: 'string', enum: [...FUNDING_SOURCES], description: 'held_trust requires fund zakat' },
    eventDate: date,
    reference: str,
    notes: str,
    proofDocumentId: uuid,
    duplicateReason: { ...str, description: 'Required to save over a duplicate warning' },
  },
  ['personId', 'collectedByPersonId', 'programId', 'type', 'method', 'money', 'fund', 'fundingSource', 'eventDate'],
);

// ---- read views (MoneyReadService)
const nullable = (s: SchemaObject): SchemaObject => ({ ...s, nullable: true });
const decimal = (example: string, description = "Decimal string in the currency's digits") => ({ ...str, example, description });
const nameRef = obj({ id: uuid, nameAr: nullable(str), nameEn: nullable(str) }, ['id', 'nameAr', 'nameEn']);
const householdEventView = obj(
  {
    ...eventViewProps,
    program: obj({ id: uuid, nameAr: str, nameEn: str }, ['id', 'nameAr', 'nameEn']),
    person: { ...nameRef, description: 'The person the aid is for' },
    collectedBy: { ...nameRef, description: 'The household member who collected it' },
    loggedBy: nullable({ ...obj({ id: uuid, nameAr: nullable(str), nameEn: str }, ['id', 'nameAr', 'nameEn']), description: 'The user who logged it' }),
    hasJournal: { type: 'boolean', description: 'A held-trust spend journal exists' },
    distributionId: { ...uuid, nullable: true, description: 'The distribution the aid was collected at; null for a manual entry' },
    distributionTitle: { ...str, nullable: true },
  },
  [...Object.keys(eventViewProps), 'program', 'person', 'collectedBy', 'loggedBy', 'hasJournal', 'distributionId', 'distributionTitle'],
);
const personMoneyView = obj(
  {
    householdId: { ...uuid, description: "The person's household" },
    enrolledProgramIds: { type: 'array', items: uuid, description: 'Programs with an active enrollment of the household or of this person' },
    totals: obj(
      {
        usd: decimal('150.00', 'Stored USD of the events for this person plus their reversals (a reversed pair nets to 0); pending_rate events excluded'),
        byCurrency: { type: 'array', items: obj({ currency, amount: decimal('500.00') }, ['currency', 'amount']), description: 'The same sum per event currency; zero sums left out' },
        events: { type: 'integer', description: 'Recorded events, not reversed and not reversal rows' },
        lastEventDate: nullable(date),
        pendingRateCount: { type: 'integer', description: 'Of those, the ones waiting for a rate (not in usd)' },
      },
      ['usd', 'byCurrency', 'events', 'lastEventDate', 'pendingRateCount'],
    ),
    held: { type: 'array', items: balanceView },
    heldUsdApprox: nullable(decimal('465.00', 'Held balances in USD at the latest confirmed rates (≈); null when a currency has no confirmed rate')),
    year: { type: 'integer', example: 2026, description: "The calendar year (country time zone) byProgram covers" },
    byProgram: {
      type: 'array',
      description: 'This year per program by event date: stored USD (reversals net it, pending_rate excluded), events and pending_rate as in totals',
      items: obj(
        { program: obj({ id: uuid, nameAr: str, nameEn: str }, ['id', 'nameAr', 'nameEn']), usd: decimal('150.00'), events: { type: 'integer' }, pendingRateCount: { type: 'integer' } },
        ['program', 'usd', 'events', 'pendingRateCount'],
      ),
    },
    recent: { type: 'array', items: householdEventView, description: 'The last 4 events of the person (newest first), reversal rows left out' },
  },
  ['householdId', 'enrolledProgramIds', 'totals', 'held', 'heldUsdApprox', 'year', 'byProgram', 'recent'],
);
const householdPage = obj({ items: { type: 'array', items: householdEventView }, nextCursor: nullable(str) }, ['items', 'nextCursor']);
/** Every refusal: a stable code, an English message saying why and what is needed, and fields for the translated text. */
const refusal = (extra: Record<string, SchemaObject> = {}) => ({ schema: obj({ error: str, message: str, ...extra }, ['error', 'message']) });
const invalidCursorRefusal = {
  status: 422,
  description: 'validation_failed with issues[0].code invalid_cursor: the cursor was not issued by this list; reload from the first page',
  ...refusal({ issues: { type: 'array', items: obj({ code: str, path: { type: 'array', items: str }, message: str }) } }),
};

const HistoryQuerySchema = PageQuerySchema.extend({ cursor: z.string().min(1).max(2048).optional() });
type HistoryQuery = PageQuery & { cursor?: string };
const uuidParam = new ZodPipe(uuidSchema);

/**
 * Logging assistance. The country comes from x-country-id; a person of another country is 404. Pool events need
 * `assistance_log`, held-trust spends `ledger_record_spend` (403 forbidden_fund otherwise).
 */
@Controller('api')
export class AssistanceController {
  constructor(
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
    @Inject(MoneyReadService) private readonly reads: MoneyReadService,
  ) {}

  @Get('persons/:id/money')
  @Permission('records', 'country')
  @ApiOkResponse({ schema: personMoneyView })
  @ApiResponse({ status: 404, description: 'person_not_found (personId)', ...refusal({ personId: uuid }) })
  personMoney(@Param('id', uuidParam) id: string, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.reads.personMoney(req.ctx, countryId.toLowerCase(), id);
  }

  @Get('households/:id/assistance')
  @Permission('records', 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ schema: householdPage, description: 'Newest first (event date, then id), reversal rows included' })
  @ApiResponse({ status: 404, description: 'household_not_found (householdId)', ...refusal({ householdId: uuid }) })
  @ApiResponse(invalidCursorRefusal)
  householdAssistance(
    @Param('id', uuidParam) id: string,
    @Query(new ZodPipe(HistoryQuerySchema)) q: HistoryQuery,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.reads.householdAssistance(req.ctx, countryId.toLowerCase(), id, q);
  }

  @Post('assistance-events')
  @AnyPermission(['assistance_log', 'ledger_record_spend'], 'country')
  @Idempotent()
  @ApiBody({ schema: logBody })
  async log(@Body(new ZodPipe(LogAssistanceSchema)) body: LogAssistanceInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    const country = countryId.toLowerCase();
    const needs = body.fundingSource === 'held_trust' ? 'ledger_record_spend' : 'assistance_log';
    if (!(await this.perms.can(req.ctx.userId, country, needs))) {
      throw new ForbiddenException({ error: 'forbidden_fund', message: `this funding source needs ${needs}` });
    }
    return this.assistance.log(req.ctx, country, body);
  }

  @Get('assistance-events/check')
  @AnyPermission(['assistance_log', 'ledger_record_spend'], 'country')
  @ApiQuery({ name: 'personId', required: true, schema: uuid })
  @ApiQuery({ name: 'programId', required: true, schema: uuid })
  @ApiQuery({ name: 'type', required: true, enum: [...ASSISTANCE_TYPES] })
  @ApiQuery({ name: 'method', required: false, enum: [...ASSISTANCE_METHODS], description: 'Absent: any method of the type counts for the wakalah scope' })
  @ApiQuery({ name: 'fund', required: false, enum: [...FUNDS] })
  @ApiQuery({ name: 'fundingSource', required: false, enum: [...FUNDING_SOURCES] })
  @ApiQuery({ name: 'eventDate', required: false, schema: date, description: 'Default: today in the country' })
  @ApiQuery({ name: 'currency', required: false, enum: [...CURRENCY_CODES] })
  check(@Query(new ZodPipe(AssistanceCheckQuerySchema)) q: AssistanceCheckQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.assistance.check(req.ctx, countryId.toLowerCase(), q);
  }
}
