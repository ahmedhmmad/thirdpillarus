/* eslint-disable @typescript-eslint/no-unused-vars -- stub handlers only declare params so pipes and OpenAPI see them */
import { Controller, Get, NotImplementedException, Param, Query } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { uuidSchema } from '@bms/shared';
import { AnyPermission, Permission } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';

/**
 * TEMPORARY (Task 1, deleted in Task 9): publishes every Phase 3a route (Tasks 4 to 9) in OpenAPI with its real
 * permission and request schema so web work can start. Each handler answers 501 until its task lands; each task moves
 * its routes out (Task 4: the ledger receipt, opening-balance and conversion writes are in LedgerController; Task 5:
 * logging and checking assistance events are in AssistanceController; Task 6: reversals are in ReversalController; Task 7:
 * revoke-payout and payout-due are in LedgerController; Task 8: the flagged list and flag resolution are in FlagsController).
 */
const todo = (): never => {
  throw new NotImplementedException('not implemented yet');
};
const uuidParam = new ZodPipe(uuidSchema);

const LEDGER_ANY = ['ledger_record_spend', 'ledger_payout_revoke'] as ['ledger_record_spend', 'ledger_payout_revoke'];

@Controller('api')
export class MoneyStubsController {
  // ---- reads (Task 9)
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
