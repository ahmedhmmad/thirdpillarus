/* eslint-disable @typescript-eslint/no-unused-vars -- stub handlers only declare params so pipes and OpenAPI see them */
import { Body, Controller, Get, NotImplementedException, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import {
  ASSISTANCE_METHODS, CURRENCY_CODES, EVENT_FLAGS,
  ResolveFlagSchema, RevokePayoutSchema, uuidSchema,
  type ResolveFlagInput, type RevokePayoutInput,
} from '@bms/shared';
import { z } from 'zod';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { AnyPermission, Idempotent, Permission } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';

/**
 * TEMPORARY (Task 1, deleted in Task 9): publishes every Phase 3a route (Tasks 4 to 9) in OpenAPI with its real
 * permission and request schema so web work can start. Each handler answers 501 until its task lands; each task moves
 * its routes out (Task 4: the ledger receipt, opening-balance and conversion writes are in LedgerController; Task 5:
 * logging and checking assistance events are in AssistanceController; Task 6: reversals are in ReversalController).
 */
const todo = (): never => {
  throw new NotImplementedException('not implemented yet');
};
const uuidParam = new ZodPipe(uuidSchema);
const looseBody = new ZodPipe(z.record(z.unknown()));
const obj = (properties: Record<string, SchemaObject>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const currency = { type: 'string', enum: [...CURRENCY_CODES] };
const method = { type: 'string', enum: [...ASSISTANCE_METHODS] };

const revokePayoutBody = obj({ wakalahId: uuid, reason: str, method, reference: str }, ['wakalahId', 'reason', 'method']);
const payoutDueBody = obj({ personId: uuid, currency, method, reference: str, reason: str }, ['personId', 'currency', 'method', 'reason']);
const resolveBody = obj({ flag: { type: 'string', enum: [...EVENT_FLAGS] }, reason: { ...str, minLength: 5 } }, ['flag', 'reason']);

const LEDGER_ANY = ['ledger_record_spend', 'ledger_payout_revoke'] as ['ledger_record_spend', 'ledger_payout_revoke'];

@Controller('api')
export class MoneyStubsController {
  // ---- assistance events (Task 8)
  @Post('assistance-events/:id/resolve')
  @Permission('approve_overrides', 'country')
  @ApiBody({ schema: resolveBody })
  resolveFlag(@Param('id', uuidParam) _id: string, @Body(new ZodPipe(ResolveFlagSchema)) _body: ResolveFlagInput): never {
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
