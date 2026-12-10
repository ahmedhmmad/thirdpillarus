import { Module } from '@nestjs/common';
import { FinanceRateAlerts } from '../notify/notify.adapters';
import { RatesController } from './rates.controller';
import { RATE_ALERTS, RatesService, type RateAlerts } from './rates.service';

/** Fallback when NotifyModule is not registered (isolated module tests). */
const noopAlerts: RateAlerts = { staleRate: () => undefined };

@Module({
  controllers: [RatesController],
  providers: [
    RatesService,
    { provide: RATE_ALERTS, useFactory: (real?: FinanceRateAlerts) => real ?? noopAlerts, inject: [{ token: FinanceRateAlerts, optional: true }] },
  ],
  exports: [RatesService],
})
export class RatesModule {}
