import { Module } from '@nestjs/common';
import { PermissionsService } from '../identity/permissions.service';
import { RatesModule } from '../rates/rates.module';
import { ZakatModule } from '../zakat/zakat.module';
import { AssistanceController } from './assistance.controller';
import { AssistanceService } from './assistance.service';
import { FlagsController } from './flags.controller';
import { FlagsService } from './flags.service';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';
import { MoneyStubsController } from './money.stubs.controller';
import { PayoutService } from './payout.service';
import { ReversalController } from './reversal.controller';
import { ReversalService } from './reversal.service';

/** Phase 3a money. MoneyStubsController is TEMPORARY (Task 1): each task moves its routes out; Task 9 deletes it. */
@Module({
  imports: [RatesModule, ZakatModule],
  controllers: [LedgerController, AssistanceController, ReversalController, FlagsController, MoneyStubsController],
  providers: [LedgerService, AssistanceService, ReversalService, PayoutService, FlagsService, PermissionsService],
  exports: [LedgerService],
})
export class MoneyModule {}
