import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  CURRENCY_CODES, JOURNAL_KINDS, PAYOUT_METHODS, WAKALAH_SCOPES, ConversionSchema, OpeningBalanceSchema, PageQuerySchema, PayoutDueSchema,
  ReceiptSchema, RevokePayoutSchema, uuidSchema,
  type ConversionInput, type OpeningBalanceInput, type PageQuery, type PayoutDueInput, type ReceiptInput, type RevokePayoutInput,
} from '@bms/shared';
import { z } from 'zod';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { LedgerService } from './ledger.service';
import { MoneyReadService, type StatementLang } from './money-read.service';
import { PayoutService } from './payout.service';

const obj = (properties: Record<string, SchemaObject>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', example: '2026-12-01' };
const currency = { type: 'string', enum: [...CURRENCY_CODES] };
const money = obj({ amount: { type: 'string', example: '500.500' }, currency }, ['amount', 'currency']);

const receiptBody = obj(
  {
    personId: uuid, money, donorRef: { ...str, example: 'D-2214', description: 'Donor code, never a name' }, receivedOn: date,
    scope: { type: 'string', enum: [...WAKALAH_SCOPES] }, note: str,
  },
  ['personId', 'money', 'donorRef', 'receivedOn', 'scope'],
);
const openingBody = obj({ personId: uuid, money, sourceRef: { ...str, maxLength: 100 }, asOf: date }, ['personId', 'money', 'sourceRef', 'asOf']);
const conversionBody = obj({ personId: uuid, from: money, toCurrency: currency, reason: str }, ['personId', 'from', 'toCurrency', 'reason']);
const payoutMethod = { type: 'string', enum: [...PAYOUT_METHODS], description: 'How the money leaves; never in_kind' };
const reason = { ...str, minLength: 1, maxLength: 1000 };
const reference = { ...str, maxLength: 100 };
const revokePayoutBody = obj({ wakalahId: uuid, reason, method: payoutMethod, reference }, ['wakalahId', 'reason', 'method']);
const payoutDueBody = obj({ personId: uuid, currency, method: payoutMethod, reference, reason }, ['personId', 'currency', 'method', 'reason']);

const nullable = (s: SchemaObject): SchemaObject => ({ ...s, nullable: true });
const ts = { type: 'string', format: 'date-time' };
const decimal = (example: string, description = 'Decimal string in the currency\'s digits') => ({ ...str, example, description });
export const balanceView = obj(
  { currency, held: decimal('576.00'), payoutDue: decimal('0.00'), closed: { type: 'boolean', description: 'The held account is closed (plan call 11)' } },
  ['currency', 'held', 'payoutDue', 'closed'],
);
const journalView = obj(
  {
    id: uuid, kind: { type: 'string', enum: [...JOURNAL_KINDS] }, personId: uuid, eventId: nullable(uuid), reversesJournalId: nullable(uuid),
    donorRef: nullable(str), sourceRef: nullable(str), scope: nullable({ type: 'string', enum: [...WAKALAH_SCOPES] }), rateId: nullable(uuid),
    memo: nullable({ ...str, description: 'JSON text; a payout carries reason, method, reference and (revoke-payout) wakalahId' }),
    createdBy: uuid, createdAt: ts,
    lines: {
      type: 'array',
      items: obj(
        { account: { type: 'string', enum: ['held', 'payout_due', 'zakat_received', 'zakat_paid_out', 'fx'] }, currency, amount: decimal('-324.00') },
        ['account', 'currency', 'amount'],
      ),
    },
    balances: { type: 'array', items: balanceView, description: "The person's balances after the posting" },
  },
  ['id', 'kind', 'personId', 'eventId', 'reversesJournalId', 'donorRef', 'sourceRef', 'scope', 'rateId', 'memo', 'createdBy', 'createdAt', 'lines', 'balances'],
);
const wakalahRow = obj(
  {
    id: uuid, personId: uuid, signedByPersonId: uuid, onBehalfOfMinor: { type: 'boolean' },
    scopes: { type: 'array', items: { type: 'string', enum: [...WAKALAH_SCOPES] } }, otherProject: nullable(str), wordingVersion: str,
    consentMethod: str, witnessName: nullable(str), witnessName2: nullable(str), staffUserId: uuid, validFrom: date, validUntil: nullable(date),
    revokedAt: nullable(ts), revokedBy: nullable(uuid), revokeReason: nullable(str), createdAt: ts,
  },
  ['id', 'personId', 'signedByPersonId', 'onBehalfOfMinor', 'scopes', 'otherProject', 'wordingVersion', 'consentMethod', 'witnessName', 'witnessName2',
    'staffUserId', 'validFrom', 'validUntil', 'revokedAt', 'revokedBy', 'revokeReason', 'createdAt'],
);
const revokePayoutView = obj(
  {
    wakalah: wakalahRow,
    payouts: { type: 'array', items: journalView, description: 'One payout journal per currency that had a held balance; empty when another wakalah stays active' },
    closed: { type: 'boolean', description: "True when this was the person's last active wakalah: every held account is now closed" },
    balances: { type: 'array', items: balanceView },
  },
  ['wakalah', 'payouts', 'closed', 'balances'],
);
/** Every refusal: a stable code, an English message saying why and what is needed, and fields for the translated text. */
const refusal = (extra: Record<string, SchemaObject> = {}) => ({ schema: obj({ error: str, message: str, ...extra }, ['error', 'message']) });

// ---- read views (MoneyReadService)
const scopeEnum = { type: 'string', enum: [...WAKALAH_SCOPES] };
const wakalahStatus = { type: 'string', enum: ['active', 'future', 'expired', 'revoked'] };
const holderView = obj(
  {
    personId: uuid, nameAr: nullable(str), nameEn: nullable(str), householdId: uuid, householdRefCode: nullable(str),
    status: nullable({ ...wakalahStatus, description: 'The best status among the wakalahs: active, then future, expired, revoked; null with none' }),
    scopes: { type: 'array', items: scopeEnum, description: 'Scopes of the wakalahs with that status' },
    validUntil: nullable({ ...date, description: 'Latest end of the wakalahs with that status; null if open-ended' }),
    wakalahs: {
      type: 'array',
      items: obj({ id: uuid, scopes: { type: 'array', items: scopeEnum }, validFrom: date, validUntil: nullable(date), status: wakalahStatus, revokedAt: nullable(ts) },
        ['id', 'scopes', 'validFrom', 'validUntil', 'status', 'revokedAt']),
    },
    held: { type: 'array', items: balanceView },
  },
  ['personId', 'nameAr', 'nameEn', 'householdId', 'householdRefCode', 'status', 'scopes', 'validUntil', 'wakalahs', 'held'],
);
const memoView = obj(
  {
    receivedOn: date, note: str, asOf: date, reason: str, method: { type: 'string', enum: [...PAYOUT_METHODS] }, reference: str, wakalahId: uuid,
    reversalRequestId: uuid, rateDate: date, fromRateId: nullable(uuid), fromUsdPerUnit: str, toRateId: nullable(uuid), toUsdPerUnit: str,
  },
  [],
);
const journalEntryView = obj(
  {
    entryId: uuid, journalId: uuid, kind: { type: 'string', enum: [...JOURNAL_KINDS] }, createdAt: ts, createdBy: uuid,
    account: { type: 'string', enum: ['held', 'payout_due'] }, currency, amount: decimal('-26.00'),
    heldBalance: decimal('374.00', 'Held balance of this currency after the entry'),
    payoutDueBalance: decimal('0.00', 'Payout-due balance of this currency after the entry'),
    eventId: nullable(uuid), reversesJournalId: nullable(uuid), donorRef: nullable(str), sourceRef: nullable(str), scope: nullable(scopeEnum),
    memo: nullable({ ...memoView, description: 'The journal memo, parsed: only these known fields' }),
  },
  ['entryId', 'journalId', 'kind', 'createdAt', 'createdBy', 'account', 'currency', 'amount', 'heldBalance', 'payoutDueBalance', 'eventId',
    'reversesJournalId', 'donorRef', 'sourceRef', 'scope', 'memo'],
);
const pageOf = (item: SchemaObject) => obj({ items: { type: 'array', items: item }, nextCursor: nullable(str) }, ['items', 'nextCursor']);
const countersView = obj(
  {
    activeWakalahs: { type: 'integer', description: 'Not revoked, in force today' },
    expiringIn30Days: { type: 'integer', description: 'Active wakalahs ending within 30 days' },
    missingNeeded: { type: 'integer', description: 'Eligible persons of active households with no wakalah in force' },
    held: { type: 'array', items: obj({ currency, amount: decimal('1250.500') }, ['currency', 'amount']), description: 'Open held balances per currency' },
    heldUsdApprox: nullable(decimal('2100.00', 'Held in USD at the latest confirmed rates (≈); null when a currency has no confirmed rate')),
    computedAt: { ...ts, description: 'Cached per country for 5 minutes' },
  },
  ['activeWakalahs', 'expiringIn30Days', 'missingNeeded', 'held', 'heldUsdApprox', 'computedAt'],
);
const invalidCursorRefusal = {
  status: 422,
  description: 'validation_failed with issues[0].code invalid_cursor: the cursor was not issued by this list; reload from the first page',
  ...refusal({ issues: { type: 'array', items: obj({ code: str, path: { type: 'array', items: str }, message: str }, ['code', 'path', 'message']) } }),
};
const personNotFound = { status: 404, description: 'person_not_found (personId)', ...refusal({ personId: uuid }) };

const LEDGER_ANY = ['ledger_record_spend', 'ledger_payout_revoke'] as ['ledger_record_spend', 'ledger_payout_revoke'];
const cursor = z.string().min(1).max(2048).optional();
const HoldersQuerySchema = PageQuerySchema.extend({ cursor, q: z.string().trim().min(1).max(200).optional(), personId: uuidSchema.optional() });
type HoldersQuery = PageQuery & { cursor?: string; q?: string; personId?: string };
const JournalQuerySchema = PageQuerySchema.extend({ cursor });
type JournalQuery = PageQuery & { cursor?: string };
const uuidParam = new ZodPipe(uuidSchema);

/** The statement language: the first of ar or en in Accept-Language by quality (ties keep their order); English by default. */
export function statementLang(header: string | undefined): StatementLang {
  const tags = (header ?? '').split(',').map((part, i) => {
    const [tag = '', ...params] = part.trim().split(';');
    const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/.exec(p)?.[1]).find((x) => x !== undefined);
    return { lang: tag.trim().toLowerCase().split('-')[0], q: q === undefined ? 1 : Number(q), i };
  });
  const best = tags.filter((t) => (t.lang === 'ar' || t.lang === 'en') && t.q > 0).sort((a, b) => b.q - a.q || a.i - b.i)[0];
  return best?.lang === 'ar' ? 'ar' : 'en';
}

/** Held-zakat ledger writes (Finance only). The country comes from x-country-id; a person of another country is 404. */
@Controller('api')
export class LedgerController {
  constructor(
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PayoutService) private readonly payouts: PayoutService,
    @Inject(MoneyReadService) private readonly reads: MoneyReadService,
  ) {}

  // ---- reads: Finance (either ledger permission). Names but never ID numbers, dates of birth or medical detail.

  @Get('ledger/holders')
  @AnyPermission(LEDGER_ANY, 'country')
  @ApiQuery({ name: 'q', required: false, description: 'Name search: every word matches a name word (Arabic letter variants folded)' })
  @ApiQuery({ name: 'personId', required: false, description: 'Only this person (the ledger page of one person reads its own row)' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ schema: pageOf(holderView), description: 'Persons with any wakalah or held/payout-due account, in name order' })
  @ApiResponse(invalidCursorRefusal)
  holders(@Query(new ZodPipe(HoldersQuerySchema)) q: HoldersQuery, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.reads.holders(req.ctx, countryId.toLowerCase(), q);
  }

  @Get('ledger/persons/:id/journal')
  @AnyPermission(LEDGER_ANY, 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  @ApiOkResponse({ schema: pageOf(journalEntryView), description: "The person's held and payout-due entries, oldest first, with running balances" })
  @ApiResponse(personNotFound)
  @ApiResponse(invalidCursorRefusal)
  journal(
    @Param('id', uuidParam) id: string,
    @Query(new ZodPipe(JournalQuerySchema)) q: JournalQuery,
    @Headers('x-country-id') countryId: string,
    @Req() req: { ctx: RequestCtx },
  ) {
    return this.reads.journal(req.ctx, countryId.toLowerCase(), id, q);
  }

  @Get('ledger/persons/:id/statement.csv')
  @AnyPermission(LEDGER_ANY, 'country')
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'ar for Arabic headers and labels; English otherwise' })
  @ApiOkResponse({
    description: 'The journal rows as CSV: UTF-8 with a BOM, CRLF lines, amounts as decimal strings; sent as an attachment',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  @ApiResponse(personNotFound)
  async statement(
    @Param('id', uuidParam) id: string,
    @Headers('x-country-id') countryId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Req() req: { ctx: RequestCtx },
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): unknown },
  ): Promise<string> {
    const body = await this.reads.statementCsv(req.ctx, countryId.toLowerCase(), id, statementLang(acceptLanguage));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="statement-${id}.csv"`);
    return body;
  }

  @Get('ledger/counters')
  @AnyPermission(LEDGER_ANY, 'country')
  @ApiOkResponse({ schema: countersView, description: 'Plan call 14: country-level counts, cached per country for 5 minutes' })
  counters(@Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.reads.counters(req.ctx, countryId.toLowerCase());
  }

  @Post('ledger/revoke-payout')
  @Permission('ledger_payout_revoke', 'country')
  @Idempotent()
  @ApiBody({ schema: revokePayoutBody })
  @ApiCreatedResponse({ schema: revokePayoutView })
  @ApiResponse({ status: 404, description: 'wakalah_not_found', ...refusal() })
  @ApiResponse({
    status: 409,
    description: 'wakalah_revoked (with revokedAt); held_handovers_waiting (params.count): offline handovers paid from this balance wait in Needs review; '
      + 'a Country Manager and Finance decide them first',
    ...refusal({ revokedAt: ts, params: obj({ count: { type: 'integer' } }, ['count']) }),
  })
  revokePayout(@Body(new ZodPipe(RevokePayoutSchema)) body: RevokePayoutInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.payouts.revokeAndPayOut(req.ctx, countryId.toLowerCase(), body);
  }

  @Post('ledger/payout-due')
  @Permission('ledger_payout_revoke', 'country')
  @Idempotent()
  @ApiBody({ schema: payoutDueBody })
  @ApiCreatedResponse({ schema: journalView })
  @ApiResponse({ status: 404, description: 'person_not_found', ...refusal() })
  @ApiResponse({ status: 409, description: 'nothing_due (with currency)', ...refusal({ currency }) })
  payoutDue(@Body(new ZodPipe(PayoutDueSchema)) body: PayoutDueInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.payouts.payOutDue(req.ctx, countryId.toLowerCase(), body);
  }

  @Post('ledger/receipts')
  @Permission('ledger_record_spend', 'country')
  @Idempotent()
  @ApiBody({ schema: receiptBody })
  receipt(@Body(new ZodPipe(ReceiptSchema)) body: ReceiptInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.ledger.recordReceipt(req.ctx, countryId.toLowerCase(), body);
  }

  @Post('ledger/opening-balances')
  @Permission('ledger_record_spend', 'country')
  @Idempotent()
  @ApiBody({ schema: openingBody })
  openingBalance(@Body(new ZodPipe(OpeningBalanceSchema)) body: OpeningBalanceInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.ledger.recordOpeningBalance(req.ctx, countryId.toLowerCase(), body);
  }

  @Post('ledger/conversions')
  @Permission('ledger_record_spend', 'country')
  @Idempotent()
  @ApiBody({ schema: conversionBody })
  @ApiResponse({
    status: 409,
    description: 'insufficient_balance; account_closed; held_handovers_waiting (params.count): the rest of the balance would not cover the offline handovers that wait in Needs review',
    ...refusal({ params: obj({ count: { type: 'integer' } }, ['count']) }),
  })
  conversion(@Body(new ZodPipe(ConversionSchema)) body: ConversionInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.ledger.convert(req.ctx, countryId.toLowerCase(), body);
  }
}
