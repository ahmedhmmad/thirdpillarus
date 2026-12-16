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
import { MoneyReadService } from './money-read.service';
import { PayoutService } from './payout.service';
import { ReversalController } from './reversal.controller';
import { ReversalService } from './reversal.service';

/** Phase 3a money. */
@Module({
  imports: [RatesModule, ZakatModule],
  controllers: [LedgerController, AssistanceController, ReversalController, FlagsController],
  providers: [LedgerService, AssistanceService, ReversalService, PayoutService, FlagsService, MoneyReadService, PermissionsService],
  exports: [LedgerService, AssistanceService, ReversalService, MoneyReadService],
})
export class MoneyModule {}
