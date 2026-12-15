import { Module } from '@nestjs/common';
import { DistributionsController } from './distributions.controller';
import { DistributionsService } from './distributions.service';
import { DistributionsStubsController } from './distributions.stubs.controller';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';
import { TokensController } from './tokens.controller';
import { TokensService } from './tokens.service';
import { RecipientsService } from './recipients.service';

/** Phase 3b distributions. */
@Module({
  controllers: [LocationsController, PartnersController, DistributionsController, TokensController, DistributionsStubsController],
  providers: [LocationsService, PartnersService, DistributionsService, RecipientsService, TokensService],
})
export class DistributionsModule {}
