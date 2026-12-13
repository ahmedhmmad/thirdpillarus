/* eslint-disable @typescript-eslint/no-unused-vars -- stub handlers only declare params so pipes and OpenAPI see them */
import { Body, Controller, Get, NotImplementedException, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import {
  ASSISTANCE_METHODS, ASSISTANCE_TYPES, CURRENCY_CODES, EVENT_FLAGS, FUNDING_SOURCES, FUNDS, REVERSAL_TARGETS, WAKALAH_SCOPES,
  ConversionSchema, LogAssistanceSchema, OpeningBalanceSchema, ReceiptSchema, ResolveFlagSchema, ReversalDecisionSchema,
  ReversalRequestSchema, RevokePayoutSchema, uuidSchema,
  type ConversionInput, type LogAssistanceInput, type OpeningBalanceInput, type ReceiptInput, type ResolveFlagInput,
  type ReversalDecisionInput, type ReversalRequestInput, type RevokePayoutInput,
} from '@bms/shared';
import { z } from 'zod';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';

/**
 * TEMPORARY (Task 1, deleted in Task 9): publishes every Phase 3a route (Tasks 4 to 9) in OpenAPI with its real
 * permission and request schema so web work can start. Each handler answers 501 until its task lands.
 */
const todo = (): never => {
  throw new NotImplementedException('not implemented yet');
};
const uuidParam = new ZodPipe(uuidSchema);
const looseBody = new ZodPipe(z.record(z.unknown()));
const obj = (properties: Record<string, SchemaObject>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', example: '2026-12-01' };
const money = obj({ amount: { type: 'string', example: '500.500' }, currency: { type: 'string', enum: [...CURRENCY_CODES] } }, ['amount', 'currency']);
const currency = { type: 'string', enum: [...CURRENCY_CODES] };
const method = { type: 'string', enum: [...ASSISTANCE_METHODS] };

const logBody = obj(
  {
    personId: { ...uuid, description: 'The person the aid is for' },
    collectedByPersonId: { ...uuid, description: 'The household member who received it' },
    programId: uuid,
    type: { type: 'string', enum: [...ASSISTANCE_TYPES] },
    typeOther: { ...str, description: 'Required when type is other' },
    method,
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
const receiptBody = obj(
  {
    personId: uuid, money, donorRef: { ...str, example: 'D-2214', description: 'Donor code, never a name' }, receivedOn: date,
    scope: { type: 'string', enum: [...WAKALAH_SCOPES] }, note: str,
  },
  ['personId', 'money', 'donorRef', 'receivedOn', 'scope'],
);
const openingBody = obj({ personId: uuid, money, sourceRef: { ...str, maxLength: 100 }, asOf: date }, ['personId', 'money', 'sourceRef', 'asOf']);
const conversionBody = obj({ personId: uuid, from: money, toCurrency: currency, reason: str }, ['personId', 'from', 'toCurrency', 'reason']);
const revokePayoutBody = obj({ wakalahId: uuid, reason: str, method, reference: str }, ['wakalahId', 'reason', 'method']);
const payoutDueBody = obj({ personId: uuid, currency, method, reference: str, reason: str }, ['personId', 'currency', 'method', 'reason']);
const reversalBody = obj(
  { target: { type: 'string', enum: [...REVERSAL_TARGETS] }, targetId: uuid, reason: { ...str, minLength: 10 } },
  ['target', 'targetId', 'reason'],
);
const decisionBody = obj(
  { decision: { type: 'string', enum: ['approve', 'reject'] }, comment: { ...str, description: 'Required on reject' } },
  ['decision'],
);
const resolveBody = obj({ flag: { type: 'string', enum: [...EVENT_FLAGS] }, reason: { ...str, minLength: 5 } }, ['flag', 'reason']);

const LEDGER_ANY = ['ledger_record_spend', 'ledger_payout_revoke'] as ['ledger_record_spend', 'ledger_payout_revoke'];

@Controller('api')
export class MoneyStubsController {
  // ---- ledger writes (Task 4)
  @Post('ledger/receipts')
  @Permission('ledger_record_spend', 'country')
  @Idempotent()
  @ApiBody({ schema: receiptBody })
  receipt(@Body(new ZodPipe(ReceiptSchema)) _body: ReceiptInput): never {
    return todo();
  }

  @Post('ledger/opening-balances')
  @Permission('ledger_record_spend', 'country')
  @Idempotent()
  @ApiBody({ schema: openingBody })
  openingBalance(@Body(new ZodPipe(OpeningBalanceSchema)) _body: OpeningBalanceInput): never {
    return todo();
  }

  @Post('ledger/conversions')
  @Permission('ledger_record_spend', 'country')
  @Idempotent()
  @ApiBody({ schema: conversionBody })
  conversion(@Body(new ZodPipe(ConversionSchema)) _body: ConversionInput): never {
    return todo();
  }

  // ---- assistance events (Tasks 5 and 6)
  @Post('assistance-events')
  @AnyPermission(['assistance_log', 'ledger_record_spend'], 'country')
  @Idempotent()
  @ApiBody({ schema: logBody })
  logAssistance(@Body(new ZodPipe(LogAssistanceSchema)) _body: LogAssistanceInput): never {
    return todo();
  }

  @Get('assistance-events/check')
  @AnyPermission(['assistance_log', 'ledger_record_spend'], 'country')
  @ApiQuery({ name: 'personId', required: true })
  @ApiQuery({ name: 'programId', required: true })
  @ApiQuery({ name: 'type', required: true })
  @ApiQuery({ name: 'method', required: false })
  @ApiQuery({ name: 'fund', required: false })
  @ApiQuery({ name: 'fundingSource', required: false })
  @ApiQuery({ name: 'eventDate', required: false })
  @ApiQuery({ name: 'currency', required: false })
  checkAssistance(@Query() _q: Record<string, string>): never {
    return todo();
  }

  @Post('assistance-events/:id/resolve')
  @Permission('approve_overrides', 'country')
  @ApiBody({ schema: resolveBody })
  resolveFlag(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(ResolveFlagSchema)) _body: ResolveFlagInput): never {
    return todo();
  }

  // ---- reversals (Task 7)
  @Post('reversals')
  @AnyPermission(['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'], 'country')
  @Idempotent()
  @ApiBody({ schema: reversalBody })
  requestReversal(@Body(new ZodPipe(ReversalRequestSchema)) _body: ReversalRequestInput): never {
    return todo();
  }

  @Post('reversals/:id/decision')
  @AnyPermission(['approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'], 'country')
  @Idempotent()
  @ApiBody({ schema: decisionBody })
  decideReversal(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(ReversalDecisionSchema)) _body: ReversalDecisionInput): never {
    return todo();
  }

  @Get('reversals')
  @AnyPermission(['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'], 'country')
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  listReversals(@Query() _q: Record<string, string>): never {
    return todo();
  }

  // ---- payouts (Task 8)
  @Post('ledger/revoke-payout')
  @Permission('ledger_payout_revoke', 'country')
  @Idempotent()
  @ApiBody({ schema: revokePayoutBody })
  revokePayout(@Body(new ZodPipe(RevokePayoutSchema)) _body: RevokePayoutInput): never {
    return todo();
  }

  @Post('ledger/payout-due')
  @Permission('ledger_payout_revoke', 'country')
  @Idempotent()
  @ApiBody({ schema: payoutDueBody })
  payoutDue(@Body(looseBody) _body: Record<string, unknown>): never {
    return todo();
  }

  // ---- reads (Task 9)
  @Get('money/flagged')
  @AnyPermission(['approve_overrides', 'ledger_record_spend'], 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  flagged(@Query() _q: Record<string, string>): never {
    return todo();
  }

  @Get('persons/:id/money')
  @Permission('records', 'country')
  personMoney(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Get('households/:id/assistance')
  @Permission('records', 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  householdAssistance(@Param('id', uuidParam) _id: string, @Query() _q: Record<string, string>): never {
    return todo();
  }

  @Get('ledger/holders')
  @AnyPermission(LEDGER_ANY, 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  holders(@Query() _q: Record<string, string>): never {
    return todo();
  }

  @Get('ledger/persons/:id/journal')
  @AnyPermission(LEDGER_ANY, 'country')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 50, max 200' })
  journal(@Param('id', uuidParam) _id: string, @Query() _q: Record<string, string>): never {
    return todo();
  }

  @Get('ledger/persons/:id/statement.csv')
  @AnyPermission(LEDGER_ANY, 'country')
  statement(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Get('ledger/counters')
  @AnyPermission(LEDGER_ANY, 'country')
  counters(): never {
    return todo();
  }
}
