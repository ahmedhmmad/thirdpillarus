import { Module } from '@nestjs/common';
import { RatesController } from './rates.controller';
import { RATE_ALERTS, RatesService, type RateAlerts } from './rates.service';

/** Placeholder until Task 11 wires Finance email alerts. */
const noopAlerts: RateAlerts = { staleRate: () => undefined };

@Module({
  controllers: [RatesController],
  providers: [RatesService, { provide: RATE_ALERTS, useValue: noopAlerts }],
  exports: [RatesService],
})
export class RatesModule {}
