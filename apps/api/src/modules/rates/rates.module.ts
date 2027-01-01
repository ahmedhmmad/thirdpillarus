import { Module } from '@nestjs/common';
import { FinanceRateAlerts } from '../notify/notify.adapters';
import { RatesController } from './rates.controller';
import { RATE_ALERTS, RATES_FEED, RatesService, type RateAlerts, type RatesFeedConfig } from './rates.service';

/** Fallback when NotifyModule is not registered (isolated module tests). */
const noopAlerts: RateAlerts = { staleRate: () => undefined };

@Module({
  controllers: [RatesController],
  providers: [
    RatesService,
    { provide: RATE_ALERTS, useFactory: (real?: FinanceRateAlerts) => real ?? noopAlerts, inject: [{ token: FinanceRateAlerts, optional: true }] },
    { provide: RATES_FEED, useFactory: (): RatesFeedConfig => ({ appId: process.env.OXR_APP_ID || undefined, fetch }) },
  ],
  exports: [RatesService],
})
export class RatesModule {}
