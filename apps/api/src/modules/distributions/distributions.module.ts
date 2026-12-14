import { Module } from '@nestjs/common';
import { DistributionsStubsController } from './distributions.stubs.controller';

/** Phase 3b distributions. */
@Module({
  controllers: [DistributionsStubsController],
})
export class DistributionsModule {}
