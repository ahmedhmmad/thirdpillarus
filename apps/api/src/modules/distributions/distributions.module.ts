import { Module } from '@nestjs/common';
import { DistributionsStubsController } from './distributions.stubs.controller';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';

/** Phase 3b distributions. */
@Module({
  controllers: [LocationsController, PartnersController, DistributionsStubsController],
  providers: [LocationsService, PartnersService],
})
export class DistributionsModule {}
