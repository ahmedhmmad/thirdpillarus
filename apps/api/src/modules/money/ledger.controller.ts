import { Body, Controller, Headers, Inject, Post, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  CURRENCY_CODES, WAKALAH_SCOPES, ConversionSchema, OpeningBalanceSchema, ReceiptSchema,
  type ConversionInput, type OpeningBalanceInput, type ReceiptInput,
} from '@bms/shared';
import { Idempotent, Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { LedgerService } from './ledger.service';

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

/** Held-zakat ledger writes (Finance only). The country comes from x-country-id; a person of another country is 404. */
@Controller('api')
export class LedgerController {
  constructor(@Inject(LedgerService) private readonly ledger: LedgerService) {}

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
