import { Body, Controller, Headers, Inject, Post, Req } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  CURRENCY_CODES, JOURNAL_KINDS, PAYOUT_METHODS, WAKALAH_SCOPES, ConversionSchema, OpeningBalanceSchema, PayoutDueSchema, ReceiptSchema,
  RevokePayoutSchema,
  type ConversionInput, type OpeningBalanceInput, type PayoutDueInput, type ReceiptInput, type RevokePayoutInput,
} from '@bms/shared';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { LedgerService } from './ledger.service';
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
const balanceView = obj(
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

/** Held-zakat ledger writes (Finance only). The country comes from x-country-id; a person of another country is 404. */
@Controller('api')
export class LedgerController {
  constructor(
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PayoutService) private readonly payouts: PayoutService,
  ) {}

  @Post('ledger/revoke-payout')
  @Permission('ledger_payout_revoke', 'country')
  @Idempotent()
  @ApiBody({ schema: revokePayoutBody })
  @ApiCreatedResponse({ schema: revokePayoutView })
  @ApiResponse({ status: 404, description: 'wakalah_not_found', ...refusal() })
  @ApiResponse({ status: 409, description: 'wakalah_revoked (with revokedAt)', ...refusal({ revokedAt: ts }) })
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
  conversion(@Body(new ZodPipe(ConversionSchema)) body: ConversionInput, @Headers('x-country-id') countryId: string, @Req() req: { ctx: RequestCtx }) {
    return this.ledger.convert(req.ctx, countryId.toLowerCase(), body);
  }
}
