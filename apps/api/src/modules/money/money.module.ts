import { Module } from '@nestjs/common';
import { RatesModule } from '../rates/rates.module';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';
import { MoneyStubsController } from './money.stubs.controller';

/** Phase 3a money. MoneyStubsController is TEMPORARY (Task 1): each task moves its routes out; Task 9 deletes it. */
@Module({
  imports: [RatesModule],
  controllers: [LedgerController, MoneyStubsController],
  providers: [LedgerService],
  exports: [LedgerService],
})
export class MoneyModule {}
